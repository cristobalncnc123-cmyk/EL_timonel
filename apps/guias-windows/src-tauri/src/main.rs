// El Timonel · Guías para Windows.
// Ventana propia que abre la app de Guías web (se actualiza sola desde GitHub Pages), con su ícono en el
// escritorio y una sola ventana abierta. Imprimir y descargar el PDF funcionan como en el navegador.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod enlaces;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        // Si ya está abierta, se muestra la misma ventana (no se abre otra)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // La ventana se crea aquí (no en tauri.conf.json: "create": false) para abrir los enlaces de afuera en el navegador
        .setup(|app| {
            let conf = app.config().app.windows.iter().find(|w| w.label == "main").cloned().expect("falta la ventana main");
            enlaces::con_enlaces(tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?).build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("no se pudo abrir Guías");
}
