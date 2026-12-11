//! O replay dos roteiros de canais (`conformance/transcripts/*.json`, README "Replay conforme").
//!
//! Todo `call` de um canal de dados passa pelo `ipc::handlers::call_data` de verdade (guardas, geração,
//! repositório ou visão, envelope) e é comparado com o gravado: `result` pela regra de comparação do retrato
//! (`json_eq`: chave ausente ≠ `null`), `threw` pela mensagem exata da rejeição. Nenhum `call` de dados é pulado.
//! Os únicos passos não executados são os dos canais de backup e da casca (Tarefas 11 a 13), que não aparecem nos
//! roteiros de dados ([`NOT_DATA_FILES`] são os arquivos que ficam de fora). O passo `csv` compara a planilha
//! byte a byte com o arquivo gravado.
//!
//! Além do `dump` gravado depois de cada mudança, o banco é conferido com o último estado gravado logo depois de
//! cada `call` executado que não tem `dump` em seguida (o gravador só escreve `dump` quando o banco mudou), no fim
//! de cada roteiro e antes de um `call` não executado: uma gravação a mais de um `call` aparece aí.

use crate::comum;

use comum::json_eq;
use comum::replay::{dump_difference, fresh_db, SqlClock, TempDir};
use grao_data::backup::csv::transactions_csv;
use grao_data::clock::FixedClock;
use grao_data::db::connection::{error_message, Db};
use grao_data::db::dump::{dump, load};
use grao_data::ipc::handlers::{call_data, DATA_CHANNELS};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Como um `call` terminou (pelo que o Rust devolveu).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Tally {
    pub calls: usize,
    /// Resolveu um valor: `{ ok: true }` ou o valor de um canal simples.
    pub ok: usize,
    /// Resolveu `{ ok: false, … }`.
    pub refused: usize,
    /// Rejeitou (canal simples).
    pub threw: usize,
}

/// O que um replay viu.
#[derive(Debug, Default)]
pub struct ReplayReport {
    /// Passos `call`.
    pub calls: usize,
    /// `call` executados e comparados.
    pub checked: usize,
    /// `call` não executados: (passo, canal). Só canais que não são de dados.
    pub skipped: Vec<(usize, String)>,
    /// `dump` comparados.
    pub dumps: usize,
    /// `dump` carregados no lugar de comparados (logo depois de um `call` não executado).
    pub resynced: usize,
    /// Conferências do banco com o último estado gravado (fim do roteiro, antes de um não executado).
    pub verified: usize,
    /// Passos `sql`.
    pub sql: usize,
    /// Passos `csv` (planilha comparada byte a byte).
    pub csv: usize,
    /// Uma linha por divergência: passo, canal, argumentos, esperado e obtido (ou a tabela e a linha).
    pub divergences: Vec<String>,
    /// Por canal, na ordem da primeira chamada.
    pub by_channel: Vec<(String, Tally)>,
}

impl ReplayReport {
    fn tally(&mut self, channel: &str, got: &Result<Value, String>) {
        let i = match self.by_channel.iter().position(|(c, _)| c == channel) {
            Some(i) => i,
            None => {
                self.by_channel
                    .push((channel.to_string(), Tally::default()));
                self.by_channel.len() - 1
            }
        };
        let t = &mut self.by_channel[i].1;
        t.calls += 1;
        match got {
            Err(_) => t.threw += 1,
            Ok(v) if v.get("ok") == Some(&Value::Bool(false)) => t.refused += 1,
            Ok(_) => t.ok += 1,
        }
    }

    /// Soma outro relatório neste (os totais e a tabela por canal).
    fn add(&mut self, name: &str, r: ReplayReport) {
        self.calls += r.calls;
        self.checked += r.checked;
        self.skipped.extend(
            r.skipped
                .into_iter()
                .map(|(i, c)| (i, format!("{name}: {c}"))),
        );
        self.dumps += r.dumps;
        self.resynced += r.resynced;
        self.verified += r.verified;
        self.sql += r.sql;
        self.csv += r.csv;
        self.divergences
            .extend(r.divergences.into_iter().map(|d| format!("{name}: {d}")));
        for (c, t) in r.by_channel {
            match self.by_channel.iter_mut().find(|(x, _)| *x == c) {
                Some((_, e)) => {
                    e.calls += t.calls;
                    e.ok += t.ok;
                    e.refused += t.refused;
                    e.threw += t.threw;
                }
                None => self.by_channel.push((c, t)),
            }
        }
    }
}

/// O banco em memória do replay, com o relógio do SQLite e o do app.
pub struct Replay {
    db: Db,
    sql_clock: SqlClock,
    clock: FixedClock,
}

impl Replay {
    fn new() -> Replay {
        let (db, sql_clock) = fresh_db();
        let clock = FixedClock::at("2026-12-08T12:00:00").expect("hora inicial");
        Replay {
            db,
            sql_clock,
            clock,
        }
    }

    /// Refaz o roteiro do arquivo. `Err` só para roteiro ilegível ou que não é de dados (fluxo de backup, casca).
    pub fn run(path: &Path) -> Result<ReplayReport, String> {
        let t = read(path)?;
        let source = t["source"].as_str().unwrap_or("");
        if source == "fluxo de backup" || source == "casca" {
            return Err(format!(
                "{}: roteiro de {source}, não de dados",
                path.display()
            ));
        }
        let steps = t["steps"]
            .as_array()
            .ok_or_else(|| format!("{}: sem steps", path.display()))?;
        Replay::new().replay(steps)
    }

    /// Confere o banco com o último estado gravado (`expected`); na diferença, anota e volta a ele.
    fn verify_unchanged(
        &self,
        r: &mut ReplayReport,
        expected: &Value,
        context: String,
    ) -> Result<(), String> {
        let got = dump(self.db.conn(), false).map_err(|e| format!("{context}: dump: {e}"))?;
        r.verified += 1;
        if let Some(d) = dump_difference(&got, expected) {
            r.divergences.push(format!(
                "{context}: o banco mudou sem `dump` gravado depois das chamadas: {d}"
            ));
            self.reload(expected)
                .map_err(|e| format!("{context}: recarregar: {e}"))?;
        }
        Ok(())
    }

    fn replay(&mut self, steps: &[Value]) -> Result<ReplayReport, String> {
        let mut r = ReplayReport::default();
        let mut after_skipped_call = false;
        // O último estado gravado (o banco novo, um `load` ou um `dump`); `None` depois de um `sql` até o próximo
        // retrato. `unverified`: houve `call` executado desde então.
        let mut expected: Option<Value> =
            Some(dump(self.db.conn(), false).map_err(|e| format!("banco novo: dump: {e}"))?);
        let mut unverified = false;
        for (i, s) in steps.iter().enumerate() {
            let op = s["op"].as_str().unwrap_or("");
            match op {
                "load" => {
                    load(&self.db, &s["tables"]).map_err(|e| format!("passo {i}: load: {e}"))?;
                    expected = Some(s["tables"].clone());
                    unverified = false;
                }
                "sql" => {
                    let (sql, now) = (text(s, "sql", i)?, text(s, "now", i)?);
                    self.sql_clock
                        .during(now, || self.db.exec(sql))
                        .map_err(|e| format!("passo {i}: sql: {}", error_message(&e)))?;
                    r.sql += 1;
                    expected = None;
                    unverified = false;
                }
                "dump" if after_skipped_call => {
                    self.reload(&s["tables"])
                        .map_err(|e| format!("passo {i}: ressincronizar: {e}"))?;
                    r.resynced += 1;
                    expected = Some(s["tables"].clone());
                    unverified = false;
                }
                "dump" => {
                    let got =
                        dump(self.db.conn(), false).map_err(|e| format!("passo {i}: dump: {e}"))?;
                    if let Some(d) = dump_difference(&got, &s["tables"]) {
                        r.divergences.push(format!("passo {i} (dump): {d}"));
                        // Segue do estado gravado, para as próximas comparações não herdarem esta.
                        self.reload(&s["tables"])
                            .map_err(|e| format!("passo {i}: recarregar: {e}"))?;
                    }
                    r.dumps += 1;
                    expected = Some(s["tables"].clone());
                    unverified = false;
                }
                "call" => {
                    r.calls += 1;
                    let channel = text(s, "channel", i)?;
                    let now = text(s, "now", i)?;
                    let none = Vec::new();
                    let args = s["args"].as_array().unwrap_or(&none);
                    if !DATA_CHANNELS.contains(&channel) {
                        // Canal de backup ou da casca (Tarefas 11 a 13): não executado. O banco ainda tem de ser o do
                        // último retrato, porque o `dump` seguinte é carregado e esconderia uma gravação a mais.
                        if unverified {
                            if let Some(exp) = &expected {
                                self.verify_unchanged(
                                    &mut r,
                                    exp,
                                    format!("passo {i} (antes de {channel}, não executado)"),
                                )?;
                            }
                            unverified = false;
                        }
                        r.skipped.push((i, channel.to_string()));
                        after_skipped_call = true;
                        continue;
                    }
                    self.clock.set(now)?;
                    let got = self.sql_clock.during(now, || {
                        call_data(Some(&self.db), &self.clock, channel, args)
                    });
                    r.tally(channel, &got);
                    r.checked += 1;
                    unverified = true;
                    after_skipped_call = false; // o `dump` seguinte é desta chamada: comparado
                    let same = match (s.get("threw"), &got) {
                        (Some(t), Err(m)) => t.as_str() == Some(m.as_str()),
                        (None, Ok(v)) => json_eq(v, &s["result"]),
                        _ => false,
                    };
                    if !same {
                        let wanted = s
                            .get("threw")
                            .map_or_else(|| s["result"].clone(), |t| json!({ "threw": t }));
                        let got = match got {
                            Ok(v) => v,
                            Err(m) => json!({ "threw": m }),
                        };
                        r.divergences.push(format!(
                            "passo {i} {channel} {}:\n    esperado {wanted}\n    obtido   {got}",
                            Value::Array(args.clone())
                        ));
                    }
                    // O gravador só escreve `dump` quando o banco mudou: sem `dump` logo depois, o banco tem de ser o
                    // do último retrato (pega, por exemplo, geração ligada a um canal que não gera).
                    if steps.get(i + 1).and_then(|n| n["op"].as_str()) != Some("dump") {
                        if let Some(exp) = &expected {
                            self.verify_unchanged(
                                &mut r,
                                exp,
                                format!("passo {i} ({channel}, sem `dump` depois)"),
                            )?;
                            unverified = false;
                        }
                    }
                }
                "csv" => {
                    // A planilha tem de dar os bytes de `files/csv/<file>` (BOM, `;`, CRLF).
                    r.csv += 1;
                    let file = text(s, "file", i)?;
                    let path = comum::conformance_dir().join("files/csv").join(file);
                    let want =
                        std::fs::read(&path).map_err(|e| format!("passo {i}: {file}: {e}"))?;
                    match transactions_csv(&self.db)
                        .map(|got| comum::replay::csv_as_recorded(&got, &want))
                    {
                        Ok(got) if got.as_bytes() == want.as_slice() => {}
                        Ok(got) => r.divergences.push(format!(
                            "passo {i} (csv {file}): {}",
                            first_difference(got.as_bytes(), &want)
                        )),
                        Err(e) => r
                            .divergences
                            .push(format!("passo {i} (csv {file}): falhou: {e}")),
                    }
                }
                other => {
                    return Err(format!(
                        "passo {i}: op {other:?} fora dos roteiros de dados"
                    ))
                }
            }
            if op != "call" {
                after_skipped_call = false;
            }
        }
        // Os roteiros gravados terminam com um `dump`; um escrito à mão pode acabar numa chamada.
        if unverified {
            if let Some(exp) = &expected {
                self.verify_unchanged(&mut r, exp, "fim do roteiro".to_string())?;
            }
        }
        Ok(r)
    }

    /// Volta ao estado de um `dump` gravado. Diferente do passo `load`, aceita linha fora das CHECKs: um passo
    /// `sql` pode ter gravado uma com `PRAGMA ignore_check_constraints` (cursor estragado), e o `dump` seguinte a
    /// traz.
    fn reload(&self, tables: &Value) -> Result<(), String> {
        self.db
            .exec("PRAGMA ignore_check_constraints = ON")
            .map_err(|e| error_message(&e))?;
        let r = load(&self.db, tables);
        let off = self.db.exec("PRAGMA ignore_check_constraints = OFF");
        r?;
        off.map_err(|e| error_message(&e))
    }
}

fn read(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Onde dois textos de planilha começam a diferir, com um trecho de cada lado.
fn first_difference(got: &[u8], want: &[u8]) -> String {
    let at = got
        .iter()
        .zip(want)
        .position(|(a, b)| a != b)
        .unwrap_or(got.len().min(want.len()));
    let piece = |b: &[u8]| {
        String::from_utf8_lossy(&b[at.saturating_sub(40)..(at + 40).min(b.len())]).into_owned()
    };
    format!(
        "byte {at} ({} e {} bytes):\n    esperado {:?}\n    obtido   {:?}",
        want.len(),
        got.len(),
        piece(want),
        piece(got)
    )
}

fn text<'a>(s: &'a Value, key: &str, i: usize) -> Result<&'a str, String> {
    s[key]
        .as_str()
        .ok_or_else(|| format!("passo {i}: sem {key}"))
}

/// Os roteiros que não são de dados: os fluxos de backup e a casca.
const NOT_DATA_FILES: [&str; 7] = [
    "backup-arquivo-alheio-e-forma-errada",
    "backup-caminho-longo",
    "backup-comecar-do-zero",
    "backup-exportar-e-importar",
    "backup-migracao-e-pasta-0.2",
    "backup-recuperacao",
    "casca-titlebar",
];

fn all_transcripts() -> Vec<PathBuf> {
    let dir = comum::conformance_dir().join("transcripts");
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    paths
}

fn stem(p: &Path) -> String {
    p.file_stem().unwrap().to_string_lossy().to_string()
}

/// Os roteiros de dados: tudo em `conformance/transcripts` menos [`NOT_DATA_FILES`].
fn data_transcripts() -> Vec<PathBuf> {
    all_transcripts()
        .into_iter()
        .filter(|p| !NOT_DATA_FILES.contains(&stem(p).as_str()))
        .collect()
}

/// Refaz os roteiros de dados cujo `source` passa em `pick`; falha listando todas as divergências.
fn replay_all(pick: impl Fn(&str) -> bool) -> (usize, ReplayReport) {
    let mut total = ReplayReport::default();
    let mut files = 0;
    for path in data_transcripts() {
        let t = read(&path).unwrap();
        if !pick(t["source"].as_str().unwrap_or("")) {
            continue;
        }
        let name = stem(&path);
        let r = Replay::run(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
        files += 1;
        total.add(&name, r);
    }
    eprintln!(
        "roteiros: {files} arquivos, {} chamadas, {} divergências",
        total.calls,
        total.divergences.len()
    );
    assert!(
        total.divergences.is_empty(),
        "{}",
        total.divergences.join("\n")
    );
    // Todo `call` de dados foi executado; nenhum roteiro de dados chama um canal de backup ou da casca.
    assert!(total.skipped.is_empty(), "{:?}", total.skipped);
    assert_eq!(total.checked, total.calls);
    assert_eq!(total.resynced, 0);
    (files, total)
}

#[test]
fn roteiros_escritos_a_mao() {
    let (files, r) = replay_all(|s| s == "roteiro");
    assert!(files >= 10, "{files}");
    assert!(r.calls >= 500, "{}", r.calls);
    assert!(r.sql > 0);
}

#[test]
fn roteiros_gravados_de_ipc_test() {
    let (files, r) = replay_all(|s| s.starts_with("tests/main/ipc.test.ts"));
    assert!(files >= 30, "{files}");
    assert!(r.calls > 0);
}

#[test]
fn roteiros_gravados_de_ipc_cards_test() {
    let (files, r) = replay_all(|s| s.starts_with("tests/main/ipc-cards.test.ts"));
    assert!(files >= 70, "{files}");
    assert!(r.calls > 0);
}

/// Todos os roteiros de dados, com a tabela por canal; a união dos canais vistos é `DATA_CHANNELS`.
#[test]
fn todo_canal_de_dados_foi_exercitado() {
    let (files, mut r) = replay_all(|_| true);
    r.by_channel.sort_by(|a, b| a.0.cmp(&b.0));
    eprintln!(
        "roteiros: {files} arquivos, {} chamadas, 0 divergências; {} retratos conferidos, {} conferências do banco sem retrato, {} sql, {} csv",
        r.calls, r.dumps, r.verified, r.sql, r.csv
    );
    eprintln!("| canal | chamadas | ok | recusadas | rejeitadas |");
    for (c, t) in &r.by_channel {
        eprintln!(
            "| {c} | {} | {} | {} | {} |",
            t.calls, t.ok, t.refused, t.threw
        );
    }
    let mut seen: Vec<&str> = r.by_channel.iter().map(|(c, _)| c.as_str()).collect();
    // Os do TS: os que vieram depois (pessoas, orçamento, metas) têm os testes deles no `grao-data`.
    let mut all = DATA_CHANNELS[..grao_data::ipc::handlers::TS_DATA_CHANNELS].to_vec();
    seen.sort();
    all.sort();
    assert_eq!(seen, all);
    // Todo canal deu certo ao menos uma vez.
    for (c, t) in &r.by_channel {
        assert!(t.ok > 0, "{c}: {t:?}");
    }
    assert_eq!(r.calls, 2482);
    // Os arquivos que ficam de fora são exatamente os fluxos de backup e a casca, e eles não são de dados.
    let left: Vec<String> = all_transcripts()
        .iter()
        .filter(|p| NOT_DATA_FILES.contains(&stem(p).as_str()))
        .map(|p| stem(p))
        .collect();
    assert_eq!(left, NOT_DATA_FILES.to_vec());
    for name in NOT_DATA_FILES {
        let path = comum::conformance_dir().join(format!("transcripts/{name}.json"));
        assert!(Replay::run(&path).is_err(), "{name}");
    }
}

/// Cada passo `csv`: `transactions_csv(db)` dá os bytes de `conformance/files/csv/<file>` (BOM, `;`, vírgula
/// decimal, CRLF também no fim, fórmulas neutralizadas). Os `csv-*` são achados listando a pasta.
#[test]
fn csv_byte_a_byte() {
    let (files, r) = replay_all(|_| true);
    eprintln!(
        "planilhas: {} passos csv em {files} roteiros, 0 divergências",
        r.csv
    );
    // Um passo por `csv-*` (gravados das suítes de backup) e os dos roteiros `rico-v2`, `textos-e-planilha` e o da
    // planilha com TAB e CR no começo da célula.
    let listed = all_transcripts()
        .iter()
        .filter(|p| stem(p).starts_with("csv-"))
        .count();
    assert!(listed > 0);
    assert_eq!(r.csv, listed + 3);
}

// --- O próprio executor -----------------------------------------------------------------------------------

/// Um roteiro escrito à mão numa pasta temporária.
fn write_transcript(dir: &TempDir, steps: Value) -> PathBuf {
    let path = dir.path().join("roteiro.json");
    let t = json!({ "name": "teste", "source": "roteiro", "steps": steps });
    std::fs::write(&path, t.to_string()).unwrap();
    path
}

fn fresh_dump() -> Value {
    let (db, _) = fresh_db();
    dump(db.conn(), false).unwrap()
}

/// O retrato com uma linha a mais em `settings`.
fn with_setting(base: &Value, key: &str, value: &str) -> Value {
    let mut d = base.clone();
    d["tables"]["settings"]["rows"]
        .as_array_mut()
        .unwrap()
        .push(json!([1, key, value]));
    d
}

#[test]
fn sql_usa_o_relogio_do_passo_e_o_retrato_e_conferido() {
    let dir = TempDir::new("t6-sql");
    let base = fresh_dump();
    let path = write_transcript(
        &dir,
        json!([
            { "op": "load", "tables": base },
            { "op": "sql", "now": "2026-12-09T10:11:12", "sql": "INSERT INTO settings (key, value) VALUES ('k', current_timestamp)" },
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:12") }
        ]),
    );
    let r = Replay::run(&path).unwrap();
    assert_eq!((r.sql, r.dumps, r.resynced), (1, 1, 0));
    assert!(r.divergences.is_empty(), "{:?}", r.divergences);
}

#[test]
fn retrato_diferente_vira_divergencia_com_a_tabela_e_a_linha() {
    let dir = TempDir::new("t6-div");
    let base = fresh_dump();
    let path = write_transcript(
        &dir,
        json!([
            { "op": "sql", "now": "2026-12-09T10:11:12", "sql": "INSERT INTO settings (key, value) VALUES ('k', current_timestamp)" },
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:13") },
            // Depois da divergência, segue do estado gravado: esta comparação passa.
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:13") }
        ]),
    );
    let r = Replay::run(&path).unwrap();
    assert_eq!(r.divergences.len(), 1, "{:?}", r.divergences);
    assert!(
        r.divergences[0].contains("settings linha 0"),
        "{}",
        r.divergences[0]
    );
    assert_eq!(r.dumps, 2);
}

#[test]
fn chamada_comparada_pelo_resultado_ou_pela_rejeicao() {
    let dir = TempDir::new("t10-call");
    let path = write_transcript(
        &dir,
        json!([
            // Certo: a rejeição do canal simples e o envelope da guarda.
            { "op": "call", "channel": "grao:settings.get", "args": ["interno.x"], "now": "2026-12-09T10:00:00", "threw": "Dados inválidos: chave de configuração." },
            { "op": "call", "channel": "grao:cards.choices", "args": ["x", "2026-12-01"], "now": "2026-12-09T10:00:00", "result": { "ok": false, "error": "Dados inválidos: cartão." } },
            { "op": "call", "channel": "grao:settings.get", "args": ["ultimaConta"], "now": "2026-12-09T10:00:00", "result": null },
            // Errado: frase diferente, `threw` onde resolveu, `null` no lugar de chave ausente.
            { "op": "call", "channel": "grao:settings.get", "args": ["qualquer"], "now": "2026-12-09T10:00:00", "threw": "Dados inválidos: chave." },
            { "op": "call", "channel": "grao:settings.get", "args": ["ultimaConta"], "now": "2026-12-09T10:00:00", "threw": "x" },
            { "op": "call", "channel": "grao:categories.usage", "args": ["1"], "now": "2026-12-09T10:00:00", "result": { "ok": false, "error": "Dados inválidos: identificador.", "codes": null } }
        ]),
    );
    let r = Replay::run(&path).unwrap();
    assert_eq!((r.calls, r.checked), (6, 6));
    assert_eq!(r.divergences.len(), 3, "{:?}", r.divergences);
    assert!(r.divergences[0].starts_with("passo 3 grao:settings.get"));
    assert!(r.divergences[1].starts_with("passo 4"));
    assert!(r.divergences[2].starts_with("passo 5 grao:categories.usage"));
}

#[test]
fn canal_que_nao_e_de_dados_carrega_o_retrato_seguinte() {
    let dir = TempDir::new("t6-skip");
    let base = fresh_dump();
    let changed = with_setting(&base, "k", "v");
    let path = write_transcript(
        &dir,
        json!([
            { "op": "call", "channel": "grao:backup.folder", "args": [], "now": "2026-12-09T10:00:00", "result": "{{DATA}}" },
            { "op": "dump", "tables": changed }
        ]),
    );
    let r = Replay::run(&path).unwrap();
    assert_eq!((r.calls, r.checked, r.resynced, r.dumps), (1, 0, 1, 0));
    assert_eq!(r.skipped, vec![(0, "grao:backup.folder".to_string())]);
    assert!(r.divergences.is_empty());
}

#[test]
fn roteiro_que_nao_e_de_dados_e_recusado() {
    let path = comum::conformance_dir().join("transcripts/casca-titlebar.json");
    assert!(Replay::run(&path).is_err());
}

#[test]
fn gravacao_a_mais_sem_retrato_e_divergencia() {
    // `settings.set` grava, mas o roteiro diz que o banco não mudou (nenhum `dump` depois dela): o banco é
    // conferido logo depois da chamada, seja qual for o passo seguinte.
    let dir = TempDir::new("t9-espuria");
    let base = fresh_dump();
    let changed = with_setting(&base, "k", "v");
    let spurious = |next: Value| {
        let mut steps = vec![
            json!({ "op": "load", "tables": base }),
            json!({ "op": "call", "channel": "grao:settings.set", "args": ["ultimaConta", "1"], "now": "2026-12-09T10:00:00", "result": null }),
        ];
        steps.extend(next.as_array().unwrap().iter().cloned());
        Replay::run(&write_transcript(&dir, Value::Array(steps))).unwrap()
    };
    // Antes de um canal que não é de dados, de outra chamada de dados e no fim do roteiro.
    for next in [
        json!([{ "op": "call", "channel": "grao:backup.folder", "args": [], "now": "2026-12-09T10:00:00", "result": null },
            { "op": "dump", "tables": changed }]),
        json!([{ "op": "call", "channel": "grao:settings.get", "args": ["ultimaConta"], "now": "2026-12-09T10:00:00", "result": null }]),
        json!([]),
    ] {
        let r = spurious(next);
        assert_eq!(r.divergences.len(), 1, "{:?}", r.divergences);
        assert!(
            r.divergences[0].starts_with("passo 1 (grao:settings.set, sem `dump` depois)")
                && r.divergences[0].contains("settings"),
            "{}",
            r.divergences[0]
        );
    }
    // Com o `dump` gravado logo depois, ele é comparado (e confere).
    let r = spurious(json!([{ "op": "dump", "tables": with_setting(&base, "ultimaConta", "1") }]));
    assert!(r.divergences.is_empty(), "{:?}", r.divergences);
    assert_eq!((r.dumps, r.verified), (1, 0));
}

/// O teste diferencial (`tools/diferencial`, `npm run diferencial`): refaz pelo `call_data` todos os roteiros da pasta
/// `GRAO_FUZZ_DIR`, gravados do TypeScript antigo (commit `8475eb0`) com sequências aleatórias, e lista as
/// divergências. Sem a variável não faz nada (e diz isso). Nunca lê nem grava em `conformance/`.
#[test]
fn diferencial_da_pasta_grao_fuzz_dir() {
    let Some(dir) = std::env::var_os("GRAO_FUZZ_DIR") else {
        eprintln!(
            "diferencial: GRAO_FUZZ_DIR não definida; nada a refazer (use `npm run diferencial`)"
        );
        return;
    };
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("GRAO_FUZZ_DIR: {e}"))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    assert!(!paths.is_empty(), "GRAO_FUZZ_DIR sem roteiros");
    let mut total = ReplayReport::default();
    for p in &paths {
        let r = Replay::run(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
        total.add(&stem(p), r);
    }
    eprintln!(
        "diferencial: {} roteiros, {} chamadas, {} conferidas, {} retratos, {} conferências sem retrato, {} puladas, {} divergências",
        paths.len(),
        total.calls,
        total.checked,
        total.dumps,
        total.verified,
        total.skipped.len(),
        total.divergences.len()
    );
    for (channel, t) in &total.by_channel {
        eprintln!(
            "diferencial: {channel}: {} chamadas, {} ok, {} recusadas, {} rejeitadas",
            t.calls, t.ok, t.refused, t.threw
        );
    }
    for d in total.divergences.iter().take(30) {
        eprintln!("diferencial: DIVERGÊNCIA {d}");
    }
    assert!(
        total.divergences.is_empty(),
        "{} divergências",
        total.divergences.len()
    );
}
