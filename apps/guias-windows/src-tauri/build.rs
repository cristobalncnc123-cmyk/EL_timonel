fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["impresoras", "imprimir", "pantalla_completa"]),
        ),
    )
    .expect("no se pudo preparar la app");
}
