use super::*;

#[test]
fn cores_da_barra_iguais_as_do_electron() {
    assert_eq!(
        caption_colors(TitleBarState::Normal),
        (0x00c2bebd, 0x00262323)
    );
    assert_eq!(caption_colors(TitleBarState::Scrim).0, 0x00989493);
    assert_eq!(caption_colors(TitleBarState::ScrimReduced).0, 0x00848080);
    assert_eq!(caption_colors(TitleBarState::Scrim).1, 0x00221f1f);
    assert_eq!(caption_colors(TitleBarState::ScrimReduced).1, 0x00221f1f);
}
