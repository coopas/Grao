use super::*;

use std::sync::atomic::{AtomicUsize, Ordering};

/// Uma pasta descartável (nunca a de verdade).
struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-atualizacao-{name}-{}-{}",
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

/// Um `Updater` com os avisos guardados numa lista.
fn updater(kind: Kind, dir: &Temp) -> (Arc<Updater>, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let up = Updater::new(
        kind,
        "0.5.0",
        dir.0.clone(),
        Box::new(move |status| sink.lock().unwrap().push(status)),
    );
    (up, seen)
}

// ---- Quem se atualiza ----

#[test]
fn depuracao_nunca_procura() {
    for os in ["windows", "linux", "macos"] {
        for bundle in [None, Some(BundleType::Nsis), Some(BundleType::AppImage)] {
            assert_eq!(
                kind(true, os, bundle.clone(), true, true),
                Kind::Off,
                "{os} {bundle:?}"
            );
        }
    }
}

#[test]
fn no_windows_so_o_instalado_se_atualiza_e_o_portatil_so_avisa() {
    // O instalado: o tipo gravado pelo empacotador e o desinstalador ao lado.
    assert_eq!(
        kind(false, "windows", Some(BundleType::Nsis), true, false),
        Kind::Install
    );
    // O portátil: sem a marca (o dist.mjs a desfaz) e sem desinstalador.
    assert_eq!(kind(false, "windows", None, false, false), Kind::Notify);
    // O portátil de uma versão em que a marca ficou: sem desinstalador ao lado, continua portátil.
    assert_eq!(
        kind(false, "windows", Some(BundleType::Nsis), false, false),
        Kind::Notify
    );
    // Um executável sem a marca numa pasta com um desinstalador qualquer: não é o instalado.
    assert_eq!(kind(false, "windows", None, true, false), Kind::Notify);
    assert_eq!(
        kind(false, "windows", Some(BundleType::Msi), true, false),
        Kind::Notify
    );
}

#[test]
fn no_linux_so_o_appimage_se_atualiza() {
    assert_eq!(
        kind(false, "linux", Some(BundleType::AppImage), false, true),
        Kind::Install
    );
    // Sem a variável APPIMAGE (o AppImage extraído, por exemplo) o atualizador não acha o arquivo a trocar.
    assert_eq!(
        kind(false, "linux", Some(BundleType::AppImage), false, false),
        Kind::Notify
    );
    assert_eq!(
        kind(false, "linux", Some(BundleType::Deb), false, false),
        Kind::Notify
    );
    assert_eq!(kind(false, "linux", None, false, true), Kind::Notify);
    assert_eq!(
        kind(false, "macos", Some(BundleType::App), false, false),
        Kind::Notify
    );
}

/// Os testes rodam em depuração: o processo deles também nunca procuraria.
#[test]
fn este_processo_de_teste_esta_desligado() {
    assert_eq!(detect(), Kind::Off);
}

// ---- A configuração ----

/// O endereço do `latest.json` e a chave pública estão no `tauri.conf.json`, e o instalador gera os arquivos do
/// atualizador.
#[test]
fn a_configuracao_aponta_para_o_github_do_grao() {
    let conf: Value = serde_json::from_str(include_str!("../../../tauri.conf.json")).unwrap();
    let updater = &conf["plugins"]["updater"];
    assert_eq!(updater["endpoints"], json!([ENDPOINT]));
    assert_eq!(updater["windows"]["installMode"], json!("passive"));
    assert!(updater["pubkey"].as_str().is_some_and(|k| k.len() > 40));
    assert_eq!(conf["bundle"]["createUpdaterArtifacts"], json!(true));
    // A versão anunciada pelo latest.json (que não é assinado) tem de ser a que está dentro da assinatura: um
    // latest.json mexido não junta um número de versão novo com um instalador antigo.
    assert_eq!(updater["requireSignedVersion"], json!(true));
    // Nada de baixar por http nem de aceitar certificado inválido.
    for key in [
        "dangerousInsecureTransportProtocol",
        "dangerousAcceptInvalidCerts",
        "dangerousAcceptInvalidHostnames",
    ] {
        assert!(updater.get(key).is_none(), "{key}");
    }
}

/// A janela não ganha permissão nenhuma do atualizador: só o Rust o chama.
#[test]
fn a_janela_nao_tem_permissao_do_atualizador() {
    let capability = include_str!("../../../capabilities/main.json");
    assert!(!capability.contains("updater"));
    assert!(!capability.contains("process"));
}

// ---- A preferência ----

#[test]
fn atualizar_sozinho_comeca_ligado_e_a_escolha_fica_guardada() {
    let dir = Temp::new("preferencia");
    assert!(load_auto(&dir.0), "sem arquivo: ligado");
    save_auto(&dir.0, false).unwrap();
    assert!(!load_auto(&dir.0));
    save_auto(&dir.0, true).unwrap();
    assert!(load_auto(&dir.0));
    std::fs::write(dir.0.join(FILE), "não é json").unwrap();
    assert!(load_auto(&dir.0), "ilegível: ligado");
    std::fs::write(dir.0.join(FILE), r#"{"auto":"não"}"#).unwrap();
    assert!(load_auto(&dir.0), "valor estranho: ligado");
}

#[test]
fn o_interruptor_grava_e_avisa_a_janela() {
    let dir = Temp::new("interruptor");
    let (up, seen) = updater(Kind::Install, &dir);
    assert_eq!(up.status()["auto"], json!(true));
    up.set_auto(false);
    assert_eq!(up.status()["auto"], json!(false));
    assert!(!load_auto(&dir.0));
    assert_eq!(seen.lock().unwrap().last().unwrap()["auto"], json!(false));
    // A próxima abertura lê a escolha.
    let (again, _) = updater(Kind::Install, &dir);
    assert_eq!(again.status()["auto"], json!(false));
}

// ---- O estado ----

#[test]
fn o_estado_comeca_parado_com_a_versao_atual() {
    let dir = Temp::new("estado");
    let (up, _) = updater(Kind::Notify, &dir);
    assert_eq!(
        up.status(),
        json!({
            "current": "0.5.0",
            "mode": "notify",
            "auto": true,
            "state": "idle",
            "version": null,
            "checkedAt": null,
        })
    );
}

#[test]
fn desligado_nao_comeca_procura() {
    let dir = Temp::new("desligado");
    let (up, seen) = updater(Kind::Off, &dir);
    assert!(!up.begin_check());
    assert_eq!(up.status()["state"], json!("idle"));
    assert_eq!(up.status()["mode"], json!("off"));
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn uma_procura_de_cada_vez() {
    let dir = Temp::new("uma");
    let (up, _) = updater(Kind::Install, &dir);
    assert!(up.begin_check());
    assert_eq!(up.status()["state"], json!("checking"));
    assert!(!up.begin_check(), "já procurando");
    assert!(up.checked(Some("0.6.0")), "achou: baixa");
    assert_eq!(up.status()["state"], json!("downloading"));
    assert_eq!(up.status()["version"], json!("0.6.0"));
    assert!(!up.begin_check(), "baixando");
    up.failed("baixar", "sem internet");
    assert_eq!(up.status()["state"], json!("error"));
    assert!(up.status()["checkedAt"].is_u64());
    assert!(up.begin_check(), "depois da falha, pode procurar de novo");
}

#[test]
fn o_que_fazer_depois_de_procurar() {
    assert_eq!(
        after_check(Kind::Install, None, None),
        (Phase::UpToDate, false)
    );
    assert_eq!(
        after_check(Kind::Install, Some("0.6.0"), None),
        (Phase::Downloading, true)
    );
    assert_eq!(
        after_check(Kind::Install, Some("0.6.0"), Some("0.6.0")),
        (Phase::Ready, false),
        "a mesma versão já baixada não baixa de novo"
    );
    assert_eq!(
        after_check(Kind::Install, Some("0.7.0"), Some("0.6.0")),
        (Phase::Downloading, true),
        "uma mais nova troca a baixada"
    );
    assert_eq!(
        after_check(Kind::Notify, Some("0.6.0"), None),
        (Phase::Available, false),
        "o portátil só avisa"
    );
    assert_eq!(
        after_check(Kind::Notify, None, None),
        (Phase::UpToDate, false)
    );
}

#[test]
fn o_portatil_avisa_sem_baixar() {
    let dir = Temp::new("portatil");
    let (up, seen) = updater(Kind::Notify, &dir);
    assert!(up.begin_check());
    assert!(!up.checked(Some("0.6.0")));
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last["state"], json!("available"));
    assert_eq!(last["version"], json!("0.6.0"));
    assert_eq!(up.page(), format!("{RELEASES}/tag/v0.6.0"));
    assert!(up.take_pending().is_none());
}

#[test]
fn sem_versao_nova_fica_em_dia() {
    let dir = Temp::new("emdia");
    let (up, _) = updater(Kind::Install, &dir);
    assert!(up.begin_check());
    assert!(!up.checked(None));
    assert_eq!(up.status()["state"], json!("up-to-date"));
    assert_eq!(up.status()["version"], Value::Null);
    assert!(up.take_pending().is_none());
}

/// Uma versão baixada só vale enquanto o `latest.json` a anuncia (sem rede: o `Pending` de verdade precisa de um
/// `Update` do atualizador, que só sai de uma procura; aqui fica a regra de `after_check`).
#[test]
fn a_versao_baixada_que_saiu_do_ar_nao_e_instalada() {
    // Anunciada ainda: pronta, sem baixar de novo.
    assert_eq!(
        after_check(Kind::Install, Some("0.6.0"), Some("0.6.0")),
        (Phase::Ready, false)
    );
    // Tirada do ar (o latest.json voltou à versão de agora): em dia, nada a instalar.
    assert_eq!(
        after_check(Kind::Install, None, Some("0.6.0")),
        (Phase::UpToDate, false)
    );
}

// ---- A página da versão ----

#[test]
fn a_pagina_da_versao_so_aceita_uma_versao() {
    assert_eq!(
        release_page(Some("0.6.0")),
        "https://github.com/coopas/Grao/releases/tag/v0.6.0"
    );
    assert_eq!(
        release_page(Some("1.0.0-beta.1+abc")),
        "https://github.com/coopas/Grao/releases/tag/v1.0.0-beta.1+abc"
    );
    for strange in ["", "0.6.0/../../x", "0.6.0 --x", "0.6.0\"", "a?b=c"] {
        assert_eq!(
            release_page(Some(strange)),
            "https://github.com/coopas/Grao/releases/latest",
            "{strange}"
        );
    }
    assert_eq!(
        release_page(None),
        "https://github.com/coopas/Grao/releases/latest"
    );
}

// ---- A ordem da instalação ----

#[test]
fn fecha_antes_de_instalar_e_conta_a_falha() {
    let order = Mutex::new(Vec::new());
    let result = install_after_closing(
        || order.lock().unwrap().push("fechar"),
        || {
            order.lock().unwrap().push("instalar");
            Err("falhou".to_string())
        },
    );
    assert_eq!(result, Err("falhou".to_string()));
    assert_eq!(*order.lock().unwrap(), ["fechar", "instalar"]);
}

#[test]
fn os_canais_sao_os_da_casca() {
    for channel in CHANNELS {
        assert!(channel.starts_with("grao:update."), "{channel}");
        assert!(crate::shell::SHELL_CHANNELS.contains(&channel), "{channel}");
    }
}
