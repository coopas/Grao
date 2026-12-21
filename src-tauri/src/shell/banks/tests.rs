use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

const GOOD: &[u8] = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0h1v1z\"/></svg>";

/// Pasta de dados nova no temporário do sistema, apagada ao cair.
struct Temp(PathBuf);

impl Temp {
    fn new() -> Temp {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-shell-banks-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
    fn logo(&self, id: &str) -> Option<Vec<u8>> {
        std::fs::read(self.0.join(LOGOS_DIR).join(format!("{id}.svg"))).ok()
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn url_fixa_no_commit_com_cada_pedaco_codificado() {
    assert_eq!(
        url("Nu Pagamentos S.A/nubank-logo-fundo-roxo2021.svg").unwrap(),
        "https://raw.githubusercontent.com/Tgentil/Bancos-em-SVG/fe1d43f0cf379135bd01c987bc147a04fdf48c6d/Nu%20Pagamentos%20S.A/nubank-logo-fundo-roxo2021.svg"
    );
    assert_eq!(
        url("Itaú Unibanco S.A/itau.svg").unwrap(),
        "https://raw.githubusercontent.com/Tgentil/Bancos-em-SVG/fe1d43f0cf379135bd01c987bc147a04fdf48c6d/Ita%C3%BA%20Unibanco%20S.A/itau.svg"
    );
    // Um caminho que sairia do commit não vira URL.
    assert!(url("../x.svg").is_none());
    assert!(url("a/../../x.svg").is_none());
}

#[test]
fn resumo_separa_o_que_grava_do_que_falhou_na_ordem() {
    let mut big = b"<svg>".to_vec();
    big.resize(grao_data::banks::MAX_SVG + 1, b' ');
    let results = vec![
        ("nubank".to_string(), Ok(GOOD.to_vec())),
        ("inter".to_string(), Err("sem rede".to_string())),
        (
            "itau".to_string(),
            Ok(b"<svg><script>x</script></svg>".to_vec()),
        ),
        ("bradesco".to_string(), Ok(big)),
        ("caixa".to_string(), Ok(GOOD.to_vec())),
    ];
    let (good, failed) = summarize(results);
    let ids: Vec<&str> = good.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["nubank", "caixa"]);
    assert_eq!(failed, ["inter", "itau", "bradesco"]);
}

#[test]
fn gravar_substitui_os_bons_e_nao_apaga_os_que_falharam() {
    let t = Temp::new();
    // Já havia inter e nubank de uma vez anterior.
    save(
        &t.0,
        &[
            ("inter".to_string(), GOOD.to_vec()),
            ("nubank".to_string(), b"<svg/>".to_vec()),
        ],
    )
    .unwrap();
    // Agora o nubank veio de novo e o inter falhou: o inter antigo fica.
    let saved = save(&t.0, &[("nubank".to_string(), GOOD.to_vec())]).unwrap();
    assert_eq!(saved, 1);
    assert_eq!(t.logo("nubank").unwrap(), GOOD);
    assert_eq!(t.logo("inter").unwrap(), GOOD);
    // Nenhum temporário sobra.
    let names: Vec<String> = std::fs::read_dir(t.0.join(LOGOS_DIR))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.iter().all(|n| n.ends_with(".svg")), "{names:?}");
}

#[test]
fn apagar_tira_a_pasta_e_sem_pasta_nao_e_erro() {
    let t = Temp::new();
    save(&t.0, &[("nubank".to_string(), GOOD.to_vec())]).unwrap();
    remove(&t.0).unwrap();
    assert!(!t.0.join(LOGOS_DIR).exists());
    remove(&t.0).unwrap();
}

#[test]
fn canais_da_casca() {
    assert_eq!(CHANNELS, ["grao:banks.download", "grao:banks.remove"]);
    let t = Temp::new();
    assert_eq!(serve(&t.0, "grao:banks.remove", &[]), Some(Ok(Value::Null)));
    assert_eq!(serve(&t.0, "grao:outro", &[]), None);
}
