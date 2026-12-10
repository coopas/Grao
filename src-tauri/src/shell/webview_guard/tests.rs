use super::*;

#[test]
fn renderizacao_morta_ou_travada_recarrega() {
    assert_eq!(action_for(RENDER_PROCESS_EXITED), Action::Reload);
    assert_eq!(action_for(RENDER_PROCESS_UNRESPONSIVE), Action::Reload);
}

#[test]
fn navegador_morto_reinicia() {
    assert_eq!(action_for(BROWSER_PROCESS_EXITED), Action::Restart);
}

#[test]
fn gpu_quadro_e_desconhecidos_so_registram() {
    for kind in [
        FRAME_RENDER_PROCESS_EXITED,
        GPU_PROCESS_EXITED,
        4,
        5,
        7,
        8,
        9,
        42,
        -1,
    ] {
        assert_eq!(action_for(kind), Action::Log, "tipo {kind}");
    }
}

#[test]
fn todo_tipo_tem_nome() {
    for kind in -1..12 {
        assert!(!kind_name(kind).is_empty());
    }
}

/// Os números batem com os do `webview2-com` (só no Windows, onde o crate existe).
#[cfg(windows)]
#[test]
fn numeros_batem_com_o_webview2() {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    assert_eq!(
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED.0,
        BROWSER_PROCESS_EXITED
    );
    assert_eq!(
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED.0,
        RENDER_PROCESS_EXITED
    );
    assert_eq!(
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE.0,
        RENDER_PROCESS_UNRESPONSIVE
    );
    assert_eq!(
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED.0,
        FRAME_RENDER_PROCESS_EXITED
    );
    assert_eq!(
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED.0,
        GPU_PROCESS_EXITED
    );
}
