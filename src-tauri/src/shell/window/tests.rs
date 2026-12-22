use super::*;

fn url(s: &str) -> Url {
    Url::parse(s).unwrap()
}

#[test]
fn so_a_pagina_do_app_e_confiavel() {
    let common_bad = [
        "https://exemplo.com",
        "http://tauri.localhost.evil.com/",
        "http://evil.com/tauri.localhost",
        "http://tauri.localhost:8080/",
        "http://x@tauri.localhost/",
        "tauri://localhost.evil.com",
        "tauri://evil",
        "tauri://localhost:1/",
        "file:///x",
        "file:///C:/x/index.html",
        "about:blank",
        "data:text/html,oi",
        "http://localhost/",
        "http://evil.localhost/",
        "https://evil.localhost/",
        "http://localhost:5173/",
        "ipc://localhost/grao_call",
        "https://tauri.localhost/index.html",
    ];
    let windows_ok = [
        "http://tauri.localhost/index.html",
        "http://tauri.localhost/",
    ];
    let unix_ok = ["tauri://localhost", "tauri://localhost/index.html"];
    for (platform, ok, other) in [
        (Platform::Windows, windows_ok, unix_ok),
        (Platform::MacOs, unix_ok, windows_ok),
        (Platform::Linux, unix_ok, windows_ok),
    ] {
        for u in ok {
            assert!(is_app_url_on(platform, &url(u), None), "{platform:?} {u}");
        }
        // A origem do outro sistema é só um endereço de rede local aqui.
        for u in other.iter().chain(common_bad.iter()) {
            assert!(!is_app_url_on(platform, &url(u), None), "{platform:?} {u}");
        }
    }
    let w = Platform::Windows;
    let dev = Some("http://localhost:5173");
    assert!(is_app_url_on(w, &url("http://localhost:5173/"), dev));
    assert!(is_app_url_on(
        w,
        &url("http://localhost:5173/src/main.tsx"),
        dev
    ));
    assert!(!is_app_url_on(w, &url("http://localhost:5174/"), dev));
    assert!(!is_app_url_on(w, &url("https://localhost:5173/"), dev));
    assert!(!is_app_url_on(w, &url("http://127.0.0.1:5173/"), dev));
    assert!(!is_app_url_on(w, &url("http://localhost/"), dev));
    assert!(is_app_url_on(w, &url("http://tauri.localhost/"), dev));
    // Um devUrl estranho nunca abre portas para tudo.
    assert!(!is_app_url_on(w, &url("file:///x"), Some("file:///x")));
    assert!(!is_app_url_on(
        w,
        &url("http://localhost:5173/"),
        Some("lixo")
    ));
    assert_eq!(
        is_app_url(&url("http://tauri.localhost/"), None),
        is_app_url_on(Platform::current(), &url("http://tauri.localhost/"), None)
    );
}

#[test]
fn servidor_de_desenvolvimento_so_em_depuracao_rodando_dele() {
    let vite = Some("http://localhost:5173/");
    assert_eq!(dev_origin(true, true, vite).as_deref(), vite);
    // Release (com ou sem o protocolo embutido) nunca aceita a origem do servidor.
    assert_eq!(dev_origin(false, true, vite), None);
    assert_eq!(dev_origin(false, false, vite), None);
    // `tauri build --debug` (a fumaça): a página vem de dentro do executável.
    assert_eq!(dev_origin(true, false, vite), None);
    assert_eq!(dev_origin(true, true, None), None);
}

#[test]
fn sem_webview2_avisa_em_portugues() {
    assert!(startup_blocker(Err("x".into()))
        .unwrap()
        .contains("WebView2"));
    assert_eq!(startup_blocker(Err("x".into())), Some(NO_WEBVIEW2));
    assert!(startup_blocker(Ok("157.0".into())).is_none());
}

/// A janela só aparece na primeira carga; aberta só no ícone (ou na fumaça), nem nela.
#[test]
fn so_a_primeira_carga_mostra_a_janela() {
    let pending = AtomicBool::new(true);
    assert!(shows_on_load(Presentation::Normal, &pending));
    assert!(!shows_on_load(Presentation::Normal, &pending));
    let hidden_start = AtomicBool::new(false);
    assert!(!shows_on_load(Presentation::Normal, &hidden_start));
    assert!(!shows_on_load(Presentation::Hidden, &AtomicBool::new(true)));
}
