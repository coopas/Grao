fn main() {
    // Os comandos do app exigem permissão (capabilities/main.json): `allow-grao-call`, `allow-smoke-done`.
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(&["grao_call", "smoke_done"]));
    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("tauri-build: {error:#}");
    }
}
