use super::*;

#[test]
fn cores_da_barra_iguais_as_do_0_2() {
    let light = WindowTheme::Light;
    assert_eq!(
        caption_colors(TitleBarState::Normal, light),
        (0x00c2bebd, 0x00262323)
    );
    assert_eq!(caption_colors(TitleBarState::Scrim, light).0, 0x00989493);
    assert_eq!(
        caption_colors(TitleBarState::ScrimReduced, light).0,
        0x00848080
    );
    assert_eq!(caption_colors(TitleBarState::Scrim, light).1, 0x00221f1f);
    assert_eq!(
        caption_colors(TitleBarState::ScrimReduced, light).1,
        0x00221f1f
    );
}

/// No escuro, a barra é o `--bg-top` escuro (`#1b1c1f`) e escurece sob os véus.
#[test]
fn cores_da_barra_no_escuro() {
    let dark = WindowTheme::Dark;
    assert_eq!(
        caption_colors(TitleBarState::Normal, dark),
        (0x001f1c1b, 0x00efecec)
    );
    assert_eq!(caption_colors(TitleBarState::Scrim, dark).0, 0x00110f0f);
    assert_eq!(
        caption_colors(TitleBarState::ScrimReduced, dark).0,
        0x000d0c0b
    );
}

/// O fundo da janela é o `--bg-top` de cada tema, o mesmo da barra no estado normal.
#[test]
fn fundo_da_janela_igual_a_barra() {
    for theme in [WindowTheme::Light, WindowTheme::Dark] {
        assert_eq!(
            colorref(background_rgb(theme)),
            caption_colors(TitleBarState::Normal, theme).0
        );
    }
}

/// `tokens.css` declara os mesmos `--bg-top` (claro e escuro).
#[test]
fn fundo_igual_ao_dos_tokens() {
    let tokens = include_str!("../../../../src/renderer/styles/tokens.css");
    assert!(tokens.contains("--bg-top: #bdbec2;"));
    assert!(tokens.contains("--bg-top: #1b1c1f;"));
    assert_eq!(background_rgb(WindowTheme::Light), 0xbdbec2);
    assert_eq!(background_rgb(WindowTheme::Dark), 0x1b1c1f);
}
