use super::*;

#[test]
fn data_dir_e_a_do_electron() {
    // Um caminho com letra de unidade e `\` só é um caminho do Windows no Windows.
    if cfg!(windows) {
        assert_eq!(
            data_dir(Path::new(r"C:\Users\x\AppData\Roaming"), None, false),
            PathBuf::from(r"C:\Users\x\AppData\Roaming\grao")
        );
    }
    assert_eq!(
        data_dir(Path::new("/home/x/.config"), None, false),
        PathBuf::from("/home/x/.config/grao")
    );
    assert_eq!(
        data_dir(
            Path::new("/Users/x/Library/Application Support"),
            None,
            false
        ),
        PathBuf::from("/Users/x/Library/Application Support/grao")
    );
    // Em depuração, sem a variável, também é a pasta de verdade (como `npm run dev` no Electron).
    assert_eq!(
        data_dir(Path::new("/home/x/.config"), None, true),
        PathBuf::from("/home/x/.config/grao")
    );
}

#[test]
fn grao_user_data_so_vale_em_depuracao() {
    assert_eq!(
        data_dir(Path::new("/c"), Some("/tmp/t"), true),
        PathBuf::from("/tmp/t")
    );
    assert_eq!(
        data_dir(Path::new("/c"), Some("/tmp/t"), false),
        PathBuf::from("/c/grao")
    );
    assert_eq!(
        data_dir(Path::new("/c"), Some(""), true),
        PathBuf::from("/c/grao")
    );
}
