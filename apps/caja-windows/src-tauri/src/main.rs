// El Timonel · Caja para Windows.
// Ventana que abre la Caja web (se actualiza sola desde GitHub Pages) y le agrega lo que el navegador no puede:
// imprimir directo en la térmica (ESC/POS en bruto, sin ventana de imprimir), abrir el cajón, pantalla completa,
// iniciar con Windows y una sola ventana abierta.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod enlaces;

mod impresora;

use base64::Engine;
use serde::Serialize;
use tauri::Manager;

#[derive(Serialize)]
struct Impresoras {
    lista: Vec<String>,
    defecto: Option<String>,
}

#[tauri::command]
fn impresoras() -> Result<Impresoras, String> {
    let (lista, defecto) = impresora::impresoras()?;
    Ok(Impresoras { lista, defecto })
}

/// `datos`: bytes ESC/POS en base64 (ticket como imagen, corte y/o apertura del cajón).
#[tauri::command]
async fn imprimir(impresora: String, datos: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(datos.as_bytes())
        .map_err(|_| "Datos de impresión no válidos.".to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("El ticket es demasiado grande.".into());
    }
    tauri::async_runtime::spawn_blocking(move || impresora::imprimir(&impresora, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn pantalla_completa(window: tauri::WebviewWindow, si: bool) -> Result<(), String> {
    window.set_fullscreen(si).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        // Si ya está abierta, se muestra la misma ventana (no se abre otra Caja)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--al-iniciar"]),
        ))
        // La ventana se crea aquí (no en tauri.conf.json: "create": false) para abrir los enlaces de afuera en el navegador
        .setup(|app| {
            let conf = app.config().app.windows.iter().find(|w| w.label == "main").cloned().expect("falta la ventana main");
            enlaces::con_enlaces(tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?).build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![impresoras, imprimir, pantalla_completa])
        .run(tauri::generate_context!())
        .expect("no se pudo abrir la Caja");
}
