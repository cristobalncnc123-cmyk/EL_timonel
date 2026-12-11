//! Impresión directa (RAW) a una impresora de Windows: los bytes ESC/POS van tal cual a la impresora
//! térmica (ticket como imagen, corte de papel y apertura del cajón), sin la ventana de imprimir.

#[cfg(windows)]
mod win {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW,
        StartDocPrinterW, StartPagePrinter, WritePrinter, DOC_INFO_1W, PRINTER_ENUM_CONNECTIONS,
        PRINTER_ENUM_LOCAL, PRINTER_HANDLE, PRINTER_INFO_4W,
    };

    fn ancho(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn texto(p: PWSTR) -> String {
        if p.is_null() { String::new() } else { p.to_string().unwrap_or_default() }
    }

    pub fn impresoras() -> Result<(Vec<String>, Option<String>), String> {
        unsafe {
            let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
            let (mut necesita, mut cuantas) = (0u32, 0u32);
            let _ = EnumPrintersW(flags, PCWSTR::null(), 4, None, &mut necesita, &mut cuantas);
            let mut nombres = Vec::new();
            if necesita > 0 {
                let mut buf = vec![0u8; necesita as usize];
                EnumPrintersW(flags, PCWSTR::null(), 4, Some(&mut buf), &mut necesita, &mut cuantas)
                    .map_err(|e| format!("No se pudo leer la lista de impresoras: {e}"))?;
                let info = std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_4W, cuantas as usize);
                for i in info {
                    let n = texto(i.pPrinterName);
                    if !n.is_empty() { nombres.push(n); }
                }
            }
            let mut largo = 0u32;
            let _ = GetDefaultPrinterW(None, &mut largo);
            let mut defecto = None;
            if largo > 0 {
                let mut b = vec![0u16; largo as usize];
                if GetDefaultPrinterW(Some(PWSTR(b.as_mut_ptr())), &mut largo).as_bool() {
                    defecto = Some(texto(PWSTR(b.as_mut_ptr())));
                }
            }
            Ok((nombres, defecto))
        }
    }

    pub fn imprimir(nombre: &str, datos: &[u8]) -> Result<(), String> {
        unsafe {
            let n = ancho(nombre);
            let mut h = PRINTER_HANDLE::default();
            OpenPrinterW(PCWSTR(n.as_ptr()), &mut h, None)
                .map_err(|e| format!("No se pudo abrir la impresora \"{nombre}\": {e}"))?;
            let doc = ancho("El Timonel · Caja");
            let tipo = ancho("RAW");
            let info = DOC_INFO_1W {
                pDocName: PWSTR(doc.as_ptr() as *mut u16),
                pOutputFile: PWSTR::null(),
                pDatatype: PWSTR(tipo.as_ptr() as *mut u16),
            };
            let r = (|| {
                if StartDocPrinterW(h, 1, &info as *const DOC_INFO_1W as *const _) == 0 {
                    return Err("La impresora no aceptó el trabajo.".to_string());
                }
                let mut ok = StartPagePrinter(h).as_bool();
                let mut enviados = 0usize;
                while ok && enviados < datos.len() {
                    let parte = &datos[enviados..];
                    let mut escritos = 0u32;
                    ok = WritePrinter(h, parte.as_ptr() as *const _, parte.len() as u32, &mut escritos).as_bool() && escritos > 0;
                    enviados += escritos as usize;
                }
                let _ = EndPagePrinter(h);
                let _ = EndDocPrinter(h);
                if ok { Ok(()) } else { Err("No se pudo enviar todo a la impresora (¿está apagada o sin papel?).".to_string()) }
            })();
            let _ = ClosePrinter(h);
            r
        }
    }
}

/// Lista de impresoras instaladas y la predeterminada.
pub fn impresoras() -> Result<(Vec<String>, Option<String>), String> {
    #[cfg(windows)]
    { win::impresoras() }
    #[cfg(not(windows))]
    { Err("La impresión directa solo funciona en Windows.".into()) }
}

/// Envía bytes en bruto (ESC/POS) a la impresora indicada.
pub fn imprimir(nombre: &str, datos: &[u8]) -> Result<(), String> {
    if nombre.trim().is_empty() { return Err("Elige una impresora.".into()); }
    if datos.is_empty() { return Err("No hay nada que imprimir.".into()); }
    #[cfg(windows)]
    { win::imprimir(nombre, datos) }
    #[cfg(not(windows))]
    { let _ = (nombre, datos); Err("La impresión directa solo funciona en Windows.".into()) }
}
