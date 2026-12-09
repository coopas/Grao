use super::*;

const DATA: &str = r"C:\Users\Maria\AppData\Roaming\grao";

#[test]
fn cada_caminho_e_reduzido_e_o_resto_fica() {
    let cases: &[(&str, &str)] = &[
        // Dentro da pasta dos dados: `<dados>` e o resto.
        (
            r"abertura: o banco não abriu: C:\Users\Maria\AppData\Roaming\grao\grao.db",
            r"abertura: o banco não abriu: <dados>\grao.db",
        ),
        (
            "cópia: c:/users/maria/appdata/roaming/GRAO/backups/x.db",
            "cópia: <dados>/backups/x.db",
        ),
        (
            r"troca: \\?\C:\Users\Maria\AppData\Roaming\grao\.grao-temp-ab12",
            r"troca: <dados>\.grao-temp-ab12",
        ),
        // Fora dela: só o nome do arquivo.
        (
            r"destino numa pasta com ponto ou espaço no fim do nome: C:\Users\Maria\Documentos\a.\x.csv",
            r"destino numa pasta com ponto ou espaço no fim do nome: …\x.csv",
        ),
        (
            r"unable to open database file: D:\Backups\maria\x.grao",
            r"unable to open database file: …\x.grao",
        ),
        (
            r"C:\Users\Mariana\AppData\Roaming\grao\y.db: acesso negado (os error 5)",
            r"…\y.db: acesso negado (os error 5)",
        ),
        (
            r"O sistema não pode encontrar o caminho especificado. (os error 3): C:\Users\MARIA~1\a b\c d.db",
            r"O sistema não pode encontrar o caminho especificado. (os error 3): …\c d.db",
        ),
        (
            r"de C:\Program Files\Grão\grao.exe para \\servidor\pasta\copia.grao",
            r"de …\grao.exe para …\copia.grao",
        ),
        (
            r"\\?\UNC\servidor\pasta\x\b.grao não abriu",
            r"…\b.grao não abriu",
        ),
        (
            "arquivo: file:///C:/Users/Jo%C3%A3o/Documentos/b.grao",
            "arquivo: …/b.grao",
        ),
        ("FILE://localhost/home/joao/b.grao", "…/b.grao"),
        (
            "leitura: /home/joao/.config/grao/grao.db (os error 13)",
            "leitura: …/grao.db (os error 13)",
        ),
        (
            "posix: \"/Users/maria/Library/a.grao\"",
            "posix: \"…/a.grao\"",
        ),
        (r"pasta: C:\Users\Maria\", r"pasta: …\Maria"),
        (r"disco: D:\", "disco: …"),
        (r"fim de frase: C:\x\y.db.", r"fim de frase: …\y.db."),
        (
            r"lista: C:\a\b.db, C:\c\d.db; fim",
            r"lista: …\b.db, …\d.db; fim",
        ),
        // Não são caminhos: ficam.
        (
            "data 08/12/2026 e fração 1/2",
            "data 08/12/2026 e fração 1/2",
        ),
        (
            "ipc: falha inesperada em grao:accounts.list",
            "ipc: falha inesperada em grao:accounts.list",
        ),
        (
            "UNIQUE constraint failed: tags.name",
            "UNIQUE constraint failed: tags.name",
        ),
        (
            "janela: navegação recusada para https://exemplo.com",
            "janela: navegação recusada para https://exemplo.com",
        ),
        (
            "pânico: algo (crates/grao-data/src/x.rs:12)",
            "pânico: algo (crates/grao-data/src/x.rs:12)",
        ),
        (
            "abertura: valores que os leitores recusam em transactions (linhas [2, 3])",
            "abertura: valores que os leitores recusam em transactions (linhas [2, 3])",
        ),
        ("a / b e /x sozinho", "a / b e /x sozinho"),
    ];
    let mut wrong = Vec::new();
    for (input, want) in cases {
        let got = sanitize(input, DATA);
        if got != *want {
            wrong.push(format!("{input}\n  esperado: {want}\n  obtido:   {got}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    // Nenhum resto do nome do usuário em nenhuma saída de caminho.
    for (input, _) in cases {
        let got = sanitize(input, DATA).to_lowercase();
        assert!(
            !got.contains("maria\\") && !got.contains("jo%c3") && !got.contains("joao/"),
            "{got}"
        );
    }
}

#[test]
fn grava_com_hora_e_troca_o_arquivo_cheio() {
    let dir = std::env::temp_dir().join(format!("grao-log-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join(LOG_FILE);
    append(&file, "a\n");
    append(&file, "b\n");
    assert_eq!(fs::read_to_string(&file).unwrap(), "a\nb\n");
    fs::write(&file, vec![b'x'; CAP as usize]).unwrap();
    append(&file, "c\n");
    assert_eq!(fs::read_to_string(&file).unwrap(), "c\n");
    assert_eq!(fs::metadata(dir.join("grao.log.1")).unwrap().len(), CAP);
    // Pasta que não existe: nada acontece, nada falha.
    append(&dir.join("nao-existe").join(LOG_FILE), "d\n");
    let _ = fs::remove_dir_all(&dir);
}

/// Troca que não dá (o `.1` é uma pasta que não sai): o arquivo para em duas vezes o limite.
#[test]
fn sem_troca_o_arquivo_para_em_duas_vezes_o_limite() {
    let dir = std::env::temp_dir().join(format!("grao-log-cheio-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("grao.log.1").join("preso")).unwrap();
    let file = dir.join(LOG_FILE);
    fs::write(&file, vec![b'x'; (2 * CAP) as usize]).unwrap();
    append(&file, "mais\n");
    assert_eq!(fs::metadata(&file).unwrap().len(), 2 * CAP);
    let _ = fs::remove_dir_all(&dir);
}
