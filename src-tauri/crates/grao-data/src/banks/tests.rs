use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

/// Pasta de dados nova no temporário do sistema, apagada ao cair.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Scratch {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-unit-banks-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(LOGOS_DIR)).unwrap();
        Scratch(dir)
    }
    fn put(&self, id: &str, text: &[u8]) {
        fs::write(self.0.join(LOGOS_DIR).join(format!("{id}.svg")), text).unwrap();
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const GOOD: &str = r##"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z" fill="#820ad1"/></svg>"##;

#[test]
fn a_lista_e_a_mesma_do_ts() {
    assert_eq!(banks().len(), 85);
    assert!(is_bank_id("nubank"));
    assert!(is_bank_id("itau"));
    assert!(!is_bank_id("nao-existe"));
    assert!(!is_bank_id(""));
}

#[test]
fn svg_bom_passa() {
    assert_eq!(check_svg(GOOD.as_bytes()), Ok(()));
    assert_eq!(check_svg(b"  \n<svg><g/></svg>"), Ok(()));
    assert_eq!(check_svg("\u{feff}<!-- logo --><svg/>".as_bytes()), Ok(()));
    // Imagem embutida e estilo não rodam nada num <img>.
    assert_eq!(
        check_svg(
            b"<svg><style>.a{fill:red}</style><image href=\"data:image/png;base64,AA\"/></svg>"
        ),
        Ok(())
    );
}

#[test]
fn svg_perigoso_ou_quebrado_e_recusado() {
    let bad: [&[u8]; 10] = [
        b"",
        b"\xff\xfe<svg/>",
        b"<html><svg/></html>",
        b"<svg><script>alert(1)</script></svg>",
        b"<svg><SCRIPT>x</SCRIPT></svg>",
        b"<svg onload=\"x()\"/>",
        b"<svg><g  onclick = 'x'/></svg>",
        b"<svg><foreignObject/></svg>",
        b"<svg><a href=\"javascript:x\"/></svg>",
        b"<svg><a xlink:href=\"JavaScript:x\"/></svg>",
    ];
    for b in bad {
        assert!(check_svg(b).is_err(), "{:?}", String::from_utf8_lossy(b));
    }
    let mut big = b"<svg>".to_vec();
    big.resize(MAX_SVG + 1, b' ');
    assert!(check_svg(&big).is_err());
}

#[test]
fn le_so_os_logos_da_lista_que_passam() {
    let s = Scratch::new();
    s.put("nubank", GOOD.as_bytes());
    s.put("inter", b"<svg><script/></svg>");
    s.put("nao-existe", GOOD.as_bytes());
    assert_eq!(logo(&s.0, "nubank").as_deref(), Some(GOOD));
    assert_eq!(logo(&s.0, "inter"), None);
    assert_eq!(logo(&s.0, "nao-existe"), None);
    assert_eq!(logo(&s.0, "itau"), None);
    assert_eq!(logo(&s.0, "../grao"), None);
    assert_eq!(logo(&s.0, "nubank/../../x"), None);
}

#[test]
fn disponiveis_na_ordem_da_lista() {
    let s = Scratch::new();
    s.put("nubank", GOOD.as_bytes());
    s.put("bradesco", GOOD.as_bytes());
    s.put("nao-existe", GOOD.as_bytes());
    let order: Vec<&str> = banks().iter().map(|b| b.id.as_str()).collect();
    let got = available(&s.0);
    assert_eq!(got.len(), 2);
    let pos = |id: &str| order.iter().position(|x| *x == id).unwrap();
    assert_eq!(
        got,
        if pos("bradesco") < pos("nubank") {
            ["bradesco", "nubank"]
        } else {
            ["nubank", "bradesco"]
        }
    );
    // Sem a pasta: nenhum.
    assert!(available(&s.0.join("sumiu")).is_empty());
}
