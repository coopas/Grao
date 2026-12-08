//! Testes de `files.rs` (e da cópia automática) que precisam dos pontos de falha: eles só existem no teste da
//! própria biblioteca (`#[cfg(test)]`), por fio.

use super::*;
use crate::backup::auto::{list_auto_backups, run_auto_backup};
use crate::backup::export::export_backup;
use crate::db::connection::Db;
use crate::db::migrate::{migrate, migrations};
use std::sync::atomic::{AtomicU64, Ordering};

/// Pasta nova no temporário do sistema, apagada ao cair (e os pontos de falha do fio limpos).
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Scratch {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-unit-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        failpoint::clear();
        Scratch(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
    fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(&self.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        failpoint::clear();
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn at(s: &str) -> LocalNow {
    LocalNow::parse(s).unwrap()
}

/// Banco em memória com uma conta: tem o que copiar.
fn db_with_data() -> Db {
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    db.exec("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente')")
        .unwrap();
    db
}

#[test]
fn escreve_no_temporario_ao_lado_e_so_no_fim_ganha_o_nome() {
    let dir = Scratch::new("via");
    let dest = dir.path().join("saida.grao");
    let mut seen = None;
    write_via(&dest, &at("2026-12-07T14:30:05"), |temp| {
        assert!(!dest.exists(), "o destino só aparece depois de escrito");
        seen = Some(temp.to_path_buf());
        fs::write(temp, "dados")?;
        Ok(())
    })
    .unwrap();
    let temp = seen.unwrap();
    assert_eq!(temp.parent(), Some(dir.path()), "na mesma pasta do destino");
    let name = temp.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        name.starts_with(".grao-temp-20261207-143005-") && name.ends_with(".db"),
        "{name}"
    );
    assert_eq!(name.len(), ".grao-temp-20261207-143005-".len() + 6 + 3);
    assert_eq!(fs::read_to_string(&dest).unwrap(), "dados");
    assert_eq!(dir.names(), ["saida.grao"]);

    // Falha de quem escreve: o erro volta como está, o temporário (e os anexos dele) sai, o destino não aparece.
    let dest = dir.path().join("outra.grao");
    let e = write_via(&dest, &at("2026-12-07T14:30:05"), |temp| {
        fs::write(temp, "metade")?;
        let mut wal = temp.as_os_str().to_owned();
        wal.push("-wal");
        fs::write(wal, "anexo")?;
        Err(AppError::Expected {
            message: "falhou".into(),
            codes: vec![],
        })
    })
    .unwrap_err();
    assert_eq!(e.to_string(), "falhou");
    assert_eq!(dir.names(), ["saida.grao"]);
}

#[test]
fn o_temporario_vai_para_o_disco_antes_de_ganhar_o_nome_final() {
    let dir = Scratch::new("sync");
    let dest = dir.path().join("saida.grao");
    failpoint::fail("sync", 0);
    let e = write_via(&dest, &at("2026-12-07T14:30:05"), |temp| {
        Ok(fs::write(temp, "dados")?)
    })
    .unwrap_err();
    assert_eq!(e.to_string(), "falha simulada: sync");
    assert_eq!(failpoint::calls("sync"), 1);
    assert!(!dest.exists(), "sem fsync, sem nome final");
    assert!(
        dir.names().is_empty(),
        "o temporário foi apagado: {:?}",
        dir.names()
    );
}

#[test]
fn destino_que_aparece_antes_de_renomear_nao_e_sobrescrito() {
    let dir = Scratch::new("check");
    let dest = dir.path().join("saida.grao");
    failpoint::fail("check", 0);
    let e = write_via(&dest, &at("2026-12-07T14:30:05"), |temp| {
        Ok(fs::write(temp, "dados")?)
    })
    .unwrap_err();
    assert_eq!(e.to_string(), "O destino já existe: saida.grao");
    assert!(!dest.exists());
    assert!(dir.names().is_empty());
    // De verdade: alguém cria o destino enquanto o temporário é escrito.
    failpoint::clear();
    let e = write_via(&dest, &at("2026-12-07T14:30:05"), |temp| {
        fs::write(&dest, "de outro")?;
        Ok(fs::write(temp, "dados")?)
    })
    .unwrap_err();
    assert_eq!(e.to_string(), "O destino já existe: saida.grao");
    assert_eq!(fs::read_to_string(&dest).unwrap(), "de outro");
    assert_eq!(dir.names(), ["saida.grao"]);
}

#[test]
fn renomear_tenta_de_novo_ate_cinco_vezes() {
    let dir = Scratch::new("rename");
    let (from, to) = (dir.path().join("a"), dir.path().join("b"));
    fs::write(&from, "x").unwrap();

    // Ocupado o tempo todo: 5 tentativas, 4 esperas de 100 ms (a do TS) entre elas, e o erro da última. Conta as
    // tentativas e as esperas pedidas, não o relógio (que numa máquina carregada mede só a máquina).
    failpoint::fail("rename", 0);
    let e = rename_retrying(&from, &to).unwrap_err();
    assert_eq!(failpoint::calls("rename"), 5);
    assert!(retriable(&e));
    assert_eq!(RENAME_DELAY, Duration::from_millis(100));
    assert_eq!(failpoint::pauses(), [RENAME_DELAY; 4]);
    assert!(from.exists() && !to.exists());

    // Solto na quinta: renomeia.
    failpoint::fail_times("rename", 0, 4);
    rename_retrying(&from, &to).unwrap();
    assert_eq!(failpoint::calls("rename"), 5);
    assert!(!from.exists() && to.exists());

    // Erro que não é de arquivo ocupado (a origem não existe): uma tentativa só, sem esperar.
    failpoint::fail("rename", usize::MAX); // só conta
    let e = rename_retrying(&from, &dir.path().join("c")).unwrap_err();
    assert_eq!(e.kind(), io::ErrorKind::NotFound);
    assert_eq!(failpoint::calls("rename"), 1);
    assert_eq!(failpoint::pauses(), []);
}

/// No Windows, outro processo (antivírus, indexador) segurando o arquivo sem deixar apagar: o sistema diz
/// "arquivo em uso" (32, o `EBUSY` do libuv) e a renomeação tenta de novo até ele soltar.
#[cfg(windows)]
#[test]
fn renomear_espera_o_arquivo_ser_solto() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Scratch::new("trava");
    let (from, to) = (dir.path().join("a"), dir.path().join("b"));
    fs::write(&from, "x").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&from)
        .unwrap();
    let e = fs::rename(&from, &to).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(32), "{e}");
    assert!(retriable(&e));
    // Solto durante a segunda espera (depois da segunda tentativa): a terceira renomeia. Sem relógio: o arquivo é
    // solto num ponto exato do laço, então o teste não depende da carga da máquina.
    failpoint::fail("rename", usize::MAX); // só conta as tentativas
    let mut held = Some(held);
    failpoint::on_pause(move |n| {
        if n == 1 {
            drop(held.take());
        }
    });
    rename_retrying(&from, &to).unwrap();
    assert_eq!(failpoint::calls("rename"), 3);
    assert_eq!(failpoint::pauses(), [RENAME_DELAY; 2]);
    assert!(to.exists() && !from.exists());
    failpoint::clear();

    // Segurado por mais que as cinco tentativas: falha com o erro do sistema, depois das quatro esperas.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&to)
        .unwrap();
    failpoint::fail("rename", usize::MAX);
    let e = rename_retrying(&to, &from).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(32));
    assert_eq!(failpoint::calls("rename"), RENAME_ATTEMPTS);
    assert_eq!(failpoint::pauses(), [RENAME_DELAY; 4]);
    drop(held);
}

/// Os casos em que o `std::fs::rename` do Rust e o `renameSync` do Node divergiam (o Rust tenta de novo com a
/// semântica POSIX depois de um acesso negado). Desfechos do Node 24 (`renameSync`, conferidos à parte): destino
/// aberto com `FILE_SHARE_DELETE` → EPERM; destino somente leitura → EPERM; destino que é pasta → EPERM. Aqui, o
/// código 5 (EPERM do libuv) nos três, e o destino como estava.
#[cfg(windows)]
#[test]
fn renomear_por_cima_recusa_como_o_node() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Scratch::new("como-node");
    let p = |n: &str| dir.path().join(n);
    failpoint::fail("rename", usize::MAX); // só conta as tentativas

    // Aberto por outro programa que deixa apagar (o padrão do Rust e do libuv): o Rust puro trocaria.
    fs::write(p("novo"), "novo").unwrap();
    fs::write(p("vivo"), "vivo").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1 | 2 | 4)
        .open(p("vivo"))
        .unwrap();
    let e = rename_retrying(&p("novo"), &p("vivo")).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(5), "{e}");
    assert_eq!(failpoint::calls("rename"), RENAME_ATTEMPTS);
    drop(held);
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "vivo");
    assert!(p("novo").exists());

    // Somente leitura.
    let mut perm = fs::metadata(p("vivo")).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(p("vivo"), perm.clone()).unwrap();
    let e = rename_retrying(&p("novo"), &p("vivo")).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(5), "{e}");
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "vivo");
    #[allow(clippy::permissions_set_readonly_false)]
    perm.set_readonly(false);
    fs::set_permissions(p("vivo"), perm).unwrap();

    // Uma pasta no lugar.
    fs::create_dir(p("pasta")).unwrap();
    let e = rename_retrying(&p("novo"), &p("pasta")).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(5), "{e}");
    assert!(p("pasta").is_dir() && p("novo").exists());

    // Livre: substitui.
    rename_retrying(&p("novo"), &p("vivo")).unwrap();
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "novo");
}

/// O que o TS chama de "tentar de novo": `EPERM`, `EBUSY` e `EACCES` do libuv. Em arquivos de verdade, pelo
#[test]
fn caminho_com_prefixo_como_o_to_namespaced_path_do_node() {
    use js_path::{units, win32_resolve, win32_to_namespaced_path};
    let cwd = units(r"C:\Users\x\AppData\Local\Temp\t11");
    let none = |_: &[u16]| None;
    let ns = |p: &str| {
        let u = units(p);
        String::from_utf16(&win32_to_namespaced_path(
            &u,
            &win32_resolve(&u, &cwd, &none),
        ))
        .unwrap()
    };
    // Gravado do `path.win32.toNamespacedPath` do Node 24.22.1 com esse cwd.
    for (input, want) in [
        ("", ""),
        ("a.csv", r"\\?\C:\Users\x\AppData\Local\Temp\t11\a.csv"),
        (r"C:\x\b.csv.", r"\\?\C:\x\b.csv."),
        ("C:/x//y/../z.grao", r"\\?\C:\x\z.grao"),
        (r"\\servidor\pasta\b.grao", r"\\?\UNC\servidor\pasta\b.grao"),
        ("//servidor/pasta/b.grao", r"\\?\UNC\servidor\pasta\b.grao"),
        (r"\\?\C:\x\y.grao", r"\\?\C:\x\y.grao"),
        (r"\\.\pipe\x", r"\\.\pipe\x"),
        (r"\\?\UNC\s\p\y", r"\\?\UNC\s\p\y"),
        ("D:", r"\\?\D:\"),
        (r"C:\x\dir\ ", r"\\?\C:\x\dir\ "),
        (r"\sem-drive\a", r"\\?\C:\sem-drive\a"),
        (r"c:\x", r"\\?\c:\x"),
        (r"\\?", r"\\?\C:\?"),
        (r"\\.", r"\\?\C:\"),
    ] {
        assert_eq!(ns(input), want, "{input:?}");
    }
}

/// Caminho de 260 unidades ou mais e nome terminado em ponto ou espaço: o `renameSync` do Node (que passa pelo
/// `toNamespacedPath`) renomeia e guarda o nome como foi dado (conferido no Node 24.22.1 nos mesmos nomes).
#[cfg(windows)]
#[test]
fn renomear_caminho_longo_e_nome_com_ponto_como_o_node() {
    let dir = Scratch::new("longo");
    let mut deep = dir.path().to_path_buf();
    while deep.as_os_str().len() < 300 {
        let n = deep.as_os_str().len();
        deep = deep.join(format!("pasta-bem-comprida-{n}"));
    }
    fs::create_dir_all(&deep).unwrap();
    let short = dir.path().join("a");
    fs::write(&short, "A").unwrap();
    // Curto → longo, longo → longo, longo → curto.
    rename_retrying(&short, &deep.join("b")).unwrap();
    rename_retrying(&deep.join("b"), &deep.join("c")).unwrap();
    assert_eq!(fs::read_to_string(deep.join("c")).unwrap(), "A");
    rename_retrying(&deep.join("c"), &short).unwrap();
    // Nome terminado em ponto e em espaço: ficam.
    rename_retrying(&short, &dir.path().join("b.csv.")).unwrap();
    fs::write(dir.path().join("e"), "E").unwrap();
    rename_retrying(&dir.path().join("e"), &dir.path().join("c.csv ")).unwrap();
    let names: Vec<String> = dir
        .names()
        .into_iter()
        .filter(|n| !n.starts_with("pasta"))
        .collect();
    assert_eq!(names, ["b.csv.", "c.csv "]);
    // O `remove_dir_all` do Rust apaga o que tem ponto no fim (ele usa os caminhos que lê da pasta).
}

/// `MoveFileExW`: destino somente leitura → 5 (acesso negado, o `EPERM`); destino aberto sem `FILE_SHARE_DELETE`
/// → 5 também (o sistema não deixa substituir); origem aberta sem compartilhar → 32 (`EBUSY`). Nos três, cinco
/// tentativas com as esperas entre elas, o erro da última (permissão negada ou arquivo em uso) e o destino intacto.
/// Uma origem que não existe (2, `ENOENT`) não é tentada de novo.
#[cfg(windows)]
#[test]
fn renomear_tenta_cinco_vezes_com_acesso_negado_e_arquivo_em_uso() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Scratch::new("tentativas");
    let p = |n: &str| dir.path().join(n);
    let attempts = |from: &str, to: &str, code: i32, kind: Option<io::ErrorKind>| {
        failpoint::fail("rename", usize::MAX); // só conta as tentativas
        let e = rename_retrying(&p(from), &p(to)).unwrap_err();
        assert_eq!(e.raw_os_error(), Some(code), "{from} → {to}: {e}");
        if let Some(kind) = kind {
            assert_eq!(e.kind(), kind, "{from} → {to}");
        }
        assert!(retriable(&e));
        assert_eq!(failpoint::calls("rename"), RENAME_ATTEMPTS, "{from} → {to}");
        assert_eq!(failpoint::pauses(), [RENAME_DELAY; 4], "{from} → {to}");
    };
    fs::write(p("novo"), "novo").unwrap();
    fs::write(p("vivo"), "vivo").unwrap();

    // Destino somente leitura.
    let mut perm = fs::metadata(p("vivo")).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(p("vivo"), perm.clone()).unwrap();
    attempts("novo", "vivo", 5, Some(io::ErrorKind::PermissionDenied));
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "vivo");
    #[allow(clippy::permissions_set_readonly_false)]
    perm.set_readonly(false);
    fs::set_permissions(p("vivo"), perm).unwrap();

    // Destino aberto por outro programa que lê e escreve, mas não deixa apagar.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1 | 2)
        .open(p("vivo"))
        .unwrap();
    attempts("novo", "vivo", 5, Some(io::ErrorKind::PermissionDenied));
    drop(held);
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "vivo");

    // Origem presa sem compartilhar nada.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(p("novo"))
        .unwrap();
    attempts("novo", "vivo", 32, None);
    drop(held);
    assert_eq!(fs::read_to_string(p("vivo")).unwrap(), "vivo");

    // Origem que não existe: uma tentativa só.
    failpoint::fail("rename", usize::MAX);
    let e = rename_retrying(&p("nada"), &p("vivo")).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(2));
    assert!(!retriable(&e));
    assert_eq!(failpoint::calls("rename"), 1);

    // Os códigos do sistema que contam como `EPERM`/`EBUSY`/`EACCES` (os três do TS); os outros, não.
    for code in [5, 1314, 32, 170, 231, 998, 10013, 740, 1920] {
        assert!(retriable(&io::Error::from_raw_os_error(code)), "{code}");
    }
    for code in [2, 3, 17, 80, 112, 183, 206] {
        assert!(!retriable(&io::Error::from_raw_os_error(code)), "{code}");
    }
}

#[test]
fn copia_automatica_que_falha_nao_apaga_as_antigas() {
    let dir = Scratch::new("auto-falha");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let db = db_with_data();
    // Oito cópias boas de dias anteriores: a rotação, se rodasse, tiraria a mais antiga.
    for d in 1..=8 {
        export_backup(
            &db,
            &backups.join(format!("auto-2026-11-{d:02}.db")),
            &at("2026-12-07T10:00:00"),
        )
        .unwrap();
    }
    let before: Vec<String> = fs::read_dir(&backups)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    for op in ["sync", "rename", "check"] {
        failpoint::clear();
        failpoint::fail(op, 0);
        assert!(
            run_auto_backup(&db, &backups, &at("2026-12-07T10:00:00")).is_err(),
            "{op}"
        );
        let now: Vec<String> = fs::read_dir(&backups)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            now, before,
            "{op}: nenhuma cópia saiu, nenhum temporário ficou"
        );
    }
    // Sem falha: a nova entra e só então a rotação deixa 7.
    failpoint::clear();
    let made = run_auto_backup(&db, &backups, &at("2026-12-07T10:00:00")).unwrap();
    assert_eq!(made, Some(backups.join("auto-2026-12-07.db")));
    let list = list_auto_backups(&backups, "2026-12-07").unwrap();
    assert_eq!(list.len(), 7);
    assert_eq!(list[0].date, "2026-12-07");
    assert_eq!(list[6].date, "2026-11-03");
}

#[test]
fn apagar_com_anexos_e_temporarios() {
    let dir = Scratch::new("apagar");
    let p = dir.path().join("x.db");
    remove_with_side_files(&p).unwrap(); // nada existe: não é erro
    for f in ["x.db", "x.db-wal", "x.db-shm", "x.db-journal", "y.db"] {
        fs::write(dir.path().join(f), "1").unwrap();
    }
    // Somente leitura também sai, como no `rmSync` do Node.
    let mut perm = fs::metadata(&p).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(&p, perm).unwrap();
    remove_with_side_files(&p).unwrap();
    assert_eq!(dir.names(), ["y.db"]);

    // Temporários de tentativas interrompidas: arquivos e pastas; o resto fica.
    fs::write(dir.path().join(".grao-temp-20261207-143005-abcdef.db"), "1").unwrap();
    fs::write(
        dir.path().join(".grao-temp-20261207-143005-abcdef.db-wal"),
        "1",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join(".grao-temp-pasta").join("dentro")).unwrap();
    fs::write(dir.path().join("grao-temp-sem-ponto.db"), "1").unwrap();
    // Parecidos com o prefixo, mas não temporários: ficam (um prefixo encurtado para `.grao-temp` ou `.grao`
    // apagaria um backup da pessoa).
    let kept = [
        ".grao-tempo.db",
        ".grao-tempo.db-wal",
        ".grao-tempo.db-shm",
        ".grao.db",
        ".grao.db-wal",
        ".grao.db-journal",
        ".grao-temp.db",
        ".grao-tem-x.db",
    ];
    for f in kept {
        fs::write(dir.path().join(f), "1").unwrap();
    }
    clean_temp(dir.path()).unwrap();
    let mut want: Vec<&str> = kept.to_vec();
    want.extend(["grao-temp-sem-ponto.db", "y.db"]);
    want.sort();
    assert_eq!(dir.names(), want);
    clean_temp(&dir.path().join("nao-existe")).unwrap();
    assert!(
        clean_temp(&dir.path().join("y.db")).is_err(),
        "um arquivo no lugar da pasta"
    );
    sync_dir(&dir.path().join("nao-existe"));
    sync_dir(dir.path());
}

#[test]
fn os_lados_do_sqlite() {
    let [wal, shm, journal] = side_files(Path::new("pasta/grao.db"));
    assert_eq!(wal, Path::new("pasta/grao.db-wal"));
    assert_eq!(shm, Path::new("pasta/grao.db-shm"));
    assert_eq!(journal, Path::new("pasta/grao.db-journal"));
    let t = temp_beside(Path::new("grao.db"), &at("2026-01-02T03:04:05"));
    assert_eq!(t.parent(), Some(Path::new("")));
    assert!(t
        .to_string_lossy()
        .starts_with(".grao-temp-20260102-030405-"));
    // Dois temporários seguidos não repetem o nome.
    let a = temp_beside(Path::new("x/grao.db"), &at("2026-01-02T03:04:05"));
    let b = temp_beside(Path::new("x/grao.db"), &at("2026-01-02T03:04:05"));
    assert_ne!(a, b);
}

#[test]
fn caminhos_do_node_resolvidos_e_relativos() {
    use js_path::{posix_resolve, units, win32_is_absolute, win32_relative, win32_resolve};
    let cwd = units(r"C:\Users\x\AppData\Local\Temp\t11");
    let none = |_: &[u16]| None;
    let r = |p: &str| String::from_utf16(&win32_resolve(&units(p), &cwd, &none)).unwrap();
    // Gravado do `path.win32.resolve` do Node 24 com esse cwd.
    for (input, want) in [
        (r"C:\a\b?c.grao", r"C:\a\b?c.grao"),
        ("C:/a//b/./c/../d.grao", r"C:\a\b\d.grao"),
        (r"C:\x\dir\ ", r"C:\x\dir\ "),
        (r"C:\x\dir\.", r"C:\x\dir"),
        (r"C:\x\dir\\", r"C:\x\dir"),
        ("//servidor/pasta/b.grao", r"\\servidor\pasta\b.grao"),
        (r"\\servidor\pasta\..\x.grao", r"\\servidor\pasta\x.grao"),
        (r"\\servidor\pasta\x\..", r"\\servidor\pasta\"),
        (r"\\servidor\..\..\x", r"\\servidor\..\x"),
        (r"\\?\C:\x\y.grao", r"\\?\C:\x\y.grao"),
        (r"\\.\C:\x\y.grao", r"\\.\C:\x\y.grao"),
        (r"\\\servidor\pasta\y.grao", r"C:\servidor\pasta\y.grao"),
        (
            r"relativo\a.grao",
            r"C:\Users\x\AppData\Local\Temp\t11\relativo\a.grao",
        ),
        (r"\sem-drive\a.grao", r"C:\sem-drive\a.grao"),
        ("D:", r"D:\"),
        (
            r"C:rel\a.grao",
            r"C:\Users\x\AppData\Local\Temp\t11\rel\a.grao",
        ),
        (r"\\?", r"C:\?"),
        (r"\\.", r"C:\"),
        (r"C:\abcdef\..\x", r"C:\x"),
        (r"C:\abc\..\..\x", r"C:\x"),
    ] {
        assert_eq!(r(input), want, "{input}");
    }
    // Diretório atual que não se lê (`current_dir` falhou: texto vazio). O Node, com `process.cwd()` vazio, segue
    // sem raiz e devolve o caminho relativo normalizado (conferido no Node 24 com `process.cwd = () => ''`); aqui o
    // mesmo, sem pânico.
    for (input, want) in [
        (r"relativo\a.grao", r"relativo\a.grao"),
        (r"..\x", r"..\x"),
        ("C:rel", "C:rel"),
        ("", "."),
        (".", "."),
    ] {
        let got = String::from_utf16(&win32_resolve(&units(input), &[], &none)).unwrap();
        assert_eq!(got, want, "cwd vazio: {input:?}");
    }
    // Unidade com diretório próprio guardado (`=D:`).
    let drives = |d: &[u16]| (d == units("D:")).then(|| units(r"D:\trabalho"));
    assert_eq!(
        String::from_utf16(&win32_resolve(&units("D:rel"), &cwd, &drives)).unwrap(),
        r"D:\trabalho\rel"
    );
    let rel = |a: &str, b: &str| String::from_utf16(&win32_relative(&units(a), &units(b))).unwrap();
    for (a, b, want) in [
        (r"c:\x", r"c:\x\y", "y"),
        (r"c:\x", r"c:\x", ""),
        (r"c:\x", r"c:\x\..y", "..y"),
        (r"c:\x", r"c:\xy", r"..\xy"),
        (r"c:\x", r"d:\x\y", r"d:\x\y"),
        (r"c:\", r"c:\x", "x"),
        (r"c:\x", r"C:\X\y", "y"),
        (r"c:\a\b", r"c:\a", ".."),
        (r"c:\a\b\c", r"c:\a\d", r"..\..\d"),
        (r"\\s\p\a", r"\\s\p\b", r"..\b"),
    ] {
        assert_eq!(rel(a, b), want, "relative({a}, {b})");
    }
    assert!(win32_is_absolute(&units(r"C:\x")) && win32_is_absolute(&units(r"\x")));
    assert!(!win32_is_absolute(&units("C:x")) && !win32_is_absolute(&units("..x")));
    let p = |s: &str, c: &str| String::from_utf16(&posix_resolve(&units(s), &units(c))).unwrap();
    assert_eq!(p("a/../b/./c", "/home/x"), "/home/x/b/c");
    assert_eq!(p("/a//b/", "/home"), "/a/b");
    assert_eq!(p("", "/home"), "/home");
}
