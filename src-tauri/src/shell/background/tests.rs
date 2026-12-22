use super::*;

use std::sync::atomic::AtomicUsize;
use std::sync::Arc;

/// Uma pasta descartável (nunca a de verdade).
struct Temp(PathBuf);

impl Temp {
    fn new() -> Temp {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-segundo-plano-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A inicialização de mentira: nenhum teste toca o registro.
#[derive(Clone, Default)]
struct Fake {
    command: Arc<Mutex<Option<String>>>,
    blocked: Arc<AtomicBool>,
    fails: bool,
}

impl Startup for Fake {
    fn command(&self) -> Option<String> {
        self.command.lock().unwrap().clone()
    }
    fn blocked(&self) -> bool {
        self.blocked.load(Ordering::SeqCst)
    }
    fn write(&self, command: &str) -> Result<(), String> {
        if self.fails {
            return Err("acesso negado".into());
        }
        *self.command.lock().unwrap() = Some(command.to_string());
        Ok(())
    }
    fn remove(&self) -> Result<(), String> {
        *self.command.lock().unwrap() = None;
        Ok(())
    }
}

fn background(dir: &Temp, fake: &Fake) -> Background {
    let exe = PathBuf::from(r"C:\Grão novo\grao.exe");
    let b = Background::new(dir.0.clone(), exe, Some(Box::new(fake.clone())));
    b.tray_ready();
    b
}

fn ask(b: &Background, channel: &str, args: Value) -> Result<Value, String> {
    b.serve(channel, args.as_array().unwrap()).unwrap().0
}

const HERE: &str = "\"C:\\Grão novo\\grao.exe\" --segundo-plano";

// ---- Fechar ----

#[test]
fn a_regra_de_fechar() {
    let base = Close {
        keep: true,
        tray: true,
        noticed: true,
        ready: true,
        asked: false,
    };
    assert_eq!(close_action(base), CloseAction::Hide);
    assert_eq!(
        close_action(Close {
            keep: false,
            ..base
        }),
        CloseAction::Exit
    );
    assert_eq!(
        close_action(Close {
            tray: false,
            ..base
        }),
        CloseAction::Exit,
        "sem ícone não há como voltar"
    );
    let first = Close {
        noticed: false,
        ..base
    };
    assert_eq!(close_action(first), CloseAction::Notice);
    assert_eq!(
        close_action(Close {
            ready: false,
            ..first
        }),
        CloseAction::Exit,
        "sem página para explicar, encerra"
    );
    assert_eq!(
        close_action(Close {
            asked: true,
            ..first
        }),
        CloseAction::Hide
    );
}

#[test]
fn o_aviso_e_so_na_primeira_vez() {
    let (dir, fake) = (Temp::new(), Fake::default());
    let b = background(&dir, &fake);
    assert_eq!(b.close_requested(), CloseAction::Exit, "página não pronta");
    ask(&b, STATUS, json!([])).unwrap();
    assert_eq!(b.close_requested(), CloseAction::Notice);
    assert_eq!(b.serve(HIDE, &[]).unwrap().1, Effect::Hide);
    assert_eq!(b.close_requested(), CloseAction::Hide);
    // Na abertura seguinte também.
    assert_eq!(background(&dir, &fake).close_requested(), CloseAction::Hide);
}

#[test]
fn a_pagina_recarregada_volta_a_nao_estar_pronta() {
    let (dir, fake) = (Temp::new(), Fake::default());
    let b = background(&dir, &fake);
    ask(&b, STATUS, json!([])).unwrap();
    b.page_loading();
    assert_eq!(b.close_requested(), CloseAction::Exit);
}

#[test]
fn sem_icone_nada_esconde() {
    let dir = Temp::new();
    let b = Background::new(dir.0.clone(), PathBuf::from("grao.exe"), None);
    assert_eq!(b.serve(HIDE, &[]).unwrap().1, Effect::None);
    assert!(!b.start_hidden(&[FLAG], true));
    let status = ask(&b, STATUS, json!([])).unwrap();
    assert_eq!(
        status,
        json!({ "supported": false, "keep": true, "autostart": "unavailable" })
    );
}

// ---- Preferências ----

#[test]
fn preferencias_padrao_ilegivel_e_ida_e_volta() {
    let dir = Temp::new();
    assert_eq!(Prefs::load(&dir.0), Prefs::default());
    assert!(Prefs::default().keep, "ligado por padrão");
    std::fs::write(dir.0.join(FILE), "{ estragado").unwrap();
    assert_eq!(Prefs::load(&dir.0), Prefs::default());
    let prefs = Prefs {
        keep: false,
        noticed: true,
        show_next: true,
    };
    prefs.save(&dir.0).unwrap();
    assert_eq!(Prefs::load(&dir.0), prefs);
}

#[test]
fn desligar_continuar_encerra_ao_fechar_e_fica_guardado() {
    let (dir, fake) = (Temp::new(), Fake::default());
    let b = background(&dir, &fake);
    assert_eq!(ask(&b, SET_KEEP, json!([false])).unwrap()["keep"], false);
    assert_eq!(b.close_requested(), CloseAction::Exit);
    assert!(!Prefs::load(&dir.0).keep);
    assert!(ask(&b, SET_KEEP, json!(["sim"])).is_err());
    assert!(ask(&b, SET_AUTOSTART, json!([])).is_err());
}

// ---- Abrir escondido ----

#[test]
fn abre_escondido_so_com_o_argumento_e_o_banco_aberto() {
    let (dir, fake) = (Temp::new(), Fake::default());
    let b = background(&dir, &fake);
    assert!(b.start_hidden(&["grao.exe", FLAG], true));
    assert!(!b.start_hidden(&["grao.exe"], true));
    assert!(!b.start_hidden(&["grao.exe", FLAG], false), "recuperação");
}

#[test]
fn reiniciar_para_atualizar_mostra_a_janela_uma_vez() {
    let (dir, fake) = (Temp::new(), Fake::default());
    background(&dir, &fake).show_next_open();
    assert!(!background(&dir, &fake).start_hidden(&[FLAG], true));
    assert!(background(&dir, &fake).start_hidden(&[FLAG], true));
}

// ---- Abrir com o Windows ----

#[test]
fn abrir_com_o_windows_liga_desliga_e_mostra_o_estado_real() {
    let (dir, fake) = (Temp::new(), Fake::default());
    let b = background(&dir, &fake);
    assert_eq!(ask(&b, STATUS, json!([])).unwrap()["autostart"], "off");
    let on = ask(&b, SET_AUTOSTART, json!([true])).unwrap();
    assert_eq!(on["autostart"], "on");
    assert_eq!(fake.command().as_deref(), Some(HERE));
    fake.blocked.store(true, Ordering::SeqCst);
    assert_eq!(ask(&b, STATUS, json!([])).unwrap()["autostart"], "blocked");
    let off = ask(&b, SET_AUTOSTART, json!([false])).unwrap();
    assert_eq!(off["autostart"], "off");
    assert_eq!(fake.command(), None);
}

#[test]
fn a_falha_ao_registrar_volta_como_erro() {
    let dir = Temp::new();
    let fake = Fake {
        fails: true,
        ..Fake::default()
    };
    let b = background(&dir, &fake);
    assert_eq!(
        ask(&b, SET_AUTOSTART, json!([true])),
        Err(grao_data::ipc::envelope::GENERIC.to_string())
    );
}

#[test]
fn so_corrige_a_entrada_de_um_executavel_que_sumiu() {
    let (dir, fake) = (Temp::new(), Fake::default());
    // Desligado continua desligado.
    background(&dir, &fake);
    assert_eq!(fake.command(), None);
    // O instalado existe: o portátil aberto agora não rouba a entrada.
    let installed = dir.0.join("grao.exe");
    std::fs::write(&installed, b"").unwrap();
    let valid = startup::command_for(&installed);
    fake.write(&valid).unwrap();
    background(&dir, &fake);
    assert_eq!(fake.command(), Some(valid));
    // Sumiu: passa a apontar para este.
    std::fs::remove_file(&installed).unwrap();
    background(&dir, &fake);
    assert_eq!(fake.command().as_deref(), Some(HERE));
}

#[test]
fn o_comando_e_o_valor_do_gerenciador_de_tarefas() {
    assert_eq!(
        startup::exe_of(HERE),
        Some(PathBuf::from(r"C:\Grão novo\grao.exe"))
    );
    assert_eq!(startup::exe_of("grao.exe"), None);
    assert!(startup::disabled(&[3, 0, 0, 0]));
    assert!(!startup::disabled(&[2, 0, 0, 0]));
    assert!(!startup::disabled(&[]));
}
