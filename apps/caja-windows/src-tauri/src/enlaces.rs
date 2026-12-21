// Enlaces de afuera (pedido del usuario, 2026-12-21: "Instrucciones" y "WhatsApp" no hacían nada en el programa).
// La ventana del programa no abre ventanas nuevas: WhatsApp (wa.me), las instrucciones, el correo (mailto:) y cualquier
// enlace con target=_blank o window.open se abren en el navegador / la app que el equipo tenga para eso.
// Mismo archivo en apps/caja-windows y apps/guias-windows: si cambias uno, cambia el otro.
use tauri::webview::NewWindowResponse;
use tauri::{Runtime, Url, WebviewWindowBuilder};

/// Avisa a la página que el programa ya abre los enlaces solo (sin esto la página muestra los datos para copiar).
pub const AVISO: &str = "window.__ET_ENLACES = 1;";

fn abrir_fuera(url: &Url) {
    // Solo direcciones web y correo: nunca archivos ni programas del equipo.
    if matches!(url.scheme(), "https" | "http" | "mailto" | "whatsapp") {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

/// Al navegar dentro de la ventana: el correo y WhatsApp van afuera; lo demás sigue igual que antes.
fn va_afuera(url: &Url) -> bool {
    matches!(url.scheme(), "mailto" | "whatsapp" | "tel")
        || matches!(url.host_str(), Some("wa.me" | "api.whatsapp.com" | "web.whatsapp.com"))
}

pub fn con_enlaces<'a, R: Runtime, M: tauri::Manager<R>>(b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    b.initialization_script(AVISO)
        .on_new_window(|url, _| {
            abrir_fuera(&url);
            NewWindowResponse::Deny
        })
        .on_navigation(|url| {
            if va_afuera(url) {
                abrir_fuera(url);
                false
            } else {
                true
            }
        })
}

#[cfg(test)]
mod pruebas {
    use super::*;
    #[test]
    fn que_va_afuera() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(va_afuera(&u("https://wa.me/56932973931?text=hola")));
        assert!(va_afuera(&u("mailto:eltimonel.app@gmail.com")));
        assert!(!va_afuera(&u("https://cristobalncnc123-cmyk.github.io/EL_timonel/pos/")));
        assert!(!va_afuera(&u("tauri://localhost/index.html")));
    }
}
