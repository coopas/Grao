//! Porta de `src/shared/backup.ts`: tipos das cópias e dos backups, as regras puras (`hasData`, `bestCopy`,
//! `copiesToPrune`) e as frases fixas.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// Resumo de um arquivo de backup, mostrado antes de importar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub schema_version: i64,
    pub transactions: i64,
    pub accounts: i64,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
}

/// Por que um arquivo não serve como backup. `Incompleto`: cópia crua de um banco que estava aberto (há um
/// `-wal` com dados ao lado); as últimas mudanças podem não estar no arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InspectReason {
    NaoEGrao,
    VersaoMaisNova,
    Corrompido,
    Ilegivel,
    Incompleto,
}

/// Além dos motivos do arquivo em si: o arquivo escolhido é o próprio banco em uso (`banco-atual`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RefusalReason {
    NaoEGrao,
    VersaoMaisNova,
    Corrompido,
    Ilegivel,
    Incompleto,
    BancoAtual,
}

impl RefusalReason {
    pub const ALL: [RefusalReason; 6] = [
        Self::NaoEGrao,
        Self::VersaoMaisNova,
        Self::Corrompido,
        Self::Ilegivel,
        Self::Incompleto,
        Self::BancoAtual,
    ];
}

impl From<InspectReason> for RefusalReason {
    fn from(r: InspectReason) -> Self {
        match r {
            InspectReason::NaoEGrao => Self::NaoEGrao,
            InspectReason::VersaoMaisNova => Self::VersaoMaisNova,
            InspectReason::Corrompido => Self::Corrompido,
            InspectReason::Ilegivel => Self::Ilegivel,
            InspectReason::Incompleto => Self::Incompleto,
        }
    }
}

/// `{ ok: true; info } | { ok: false; reason }`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InspectResult {
    Ok(BackupInfo),
    Refused(InspectReason),
}

/// `{ ok: true; info } | { ok: false; reason }`, com os motivos da escolha do arquivo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PickResult {
    Ok(BackupInfo),
    Refused(RefusalReason),
}

/// A forma JSON das duas (o `ok` booleano não serve de etiqueta para o serde).
#[derive(Serialize, Deserialize)]
struct Checked<R> {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    info: Option<BackupInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<R>,
}

impl<R> Checked<R> {
    fn of(result: Result<&BackupInfo, R>) -> Self {
        match result {
            Ok(info) => Checked {
                ok: true,
                info: Some(info.clone()),
                reason: None,
            },
            Err(reason) => Checked {
                ok: false,
                info: None,
                reason: Some(reason),
            },
        }
    }
    fn into_result<E: serde::de::Error>(self) -> Result<Result<BackupInfo, R>, E> {
        match (self.ok, self.info, self.reason) {
            (true, Some(info), _) => Ok(Ok(info)),
            (false, _, Some(reason)) => Ok(Err(reason)),
            (true, None, _) => Err(E::missing_field("info")),
            (false, _, None) => Err(E::missing_field("reason")),
        }
    }
}

impl Serialize for InspectResult {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Ok(info) => Checked::<InspectReason>::of(Ok(info)),
            Self::Refused(r) => Checked::of(Err(*r)),
        }
        .serialize(s)
    }
}

impl<'de> Deserialize<'de> for InspectResult {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(
            match Checked::<InspectReason>::deserialize(d)?.into_result()? {
                Ok(info) => Self::Ok(info),
                Err(r) => Self::Refused(r),
            },
        )
    }
}

impl Serialize for PickResult {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Ok(info) => Checked::<RefusalReason>::of(Ok(info)),
            Self::Refused(r) => Checked::of(Err(*r)),
        }
        .serialize(s)
    }
}

impl<'de> Deserialize<'de> for PickResult {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(
            match Checked::<RefusalReason>::deserialize(d)?.into_result()? {
                Ok(info) => Self::Ok(info),
                Err(r) => Self::Refused(r),
            },
        )
    }
}

/// Cópia automática, já conferida: o resumo diz se ela tem dados; `check` recusado, inutilizável.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBackup {
    pub path: String,
    pub date: String,
    pub check: InspectResult,
    /// Data no nome posterior a hoje (relógio do computador mudou?): listada, mas nunca "mais recente".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub future: Option<bool>,
}

impl AsRef<AutoBackup> for AutoBackup {
    fn as_ref(&self) -> &AutoBackup {
        self
    }
}

/// A cópia tem contas ou lançamentos.
pub fn has_data(b: &AutoBackup) -> bool {
    match &b.check {
        InspectResult::Ok(info) => info.accounts + info.transactions > 0,
        InspectResult::Refused(_) => false,
    }
}

/// A cópia que vale sugerir ("mais recente"): a primeira da lista que não tem data no futuro e tem dados.
/// Uma cópia vazia continua na lista e pode ser restaurada, mas não é sugerida.
pub fn best_copy<T: AsRef<AutoBackup>>(list: &[T]) -> Option<&T> {
    list.iter().find(|b| {
        let b = b.as_ref();
        !b.future.unwrap_or(false) && has_data(b)
    })
}

/// Cópia que a rotação pode apagar: se tem dados (contas ou lançamentos) e se a data no nome é futura.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PruneCandidate {
    pub path: String,
    pub has_data: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub future: Option<bool>,
}

/// Rotação das cópias guardadas pelo app: de `list` (da mais nova para a mais antiga) ficam as `keep` mais
/// novas. Uma cópia com dados nunca sai se todas as mais novas forem vazias ou inutilizáveis; as com data no
/// futuro não contam nem saem. Devolve os caminhos a apagar.
pub fn copies_to_prune(list: &[PruneCandidate], keep: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut newer_has_data = false;
    for (i, b) in list
        .iter()
        .filter(|b| !b.future.unwrap_or(false))
        .enumerate()
    {
        if i >= keep && (newer_has_data || !b.has_data) {
            out.push(b.path.clone());
        }
        if b.has_data {
            newer_has_data = true;
        }
    }
    out
}

/// Que tipo de cópia guardada é, pelo nome do arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CopyKind {
    Auto,
    PreImportacao,
    Anterior,
    PreMigracao,
}

impl CopyKind {
    pub const ALL: [CopyKind; 4] = [
        Self::Auto,
        Self::PreImportacao,
        Self::Anterior,
        Self::PreMigracao,
    ];
}

/// `COPY_KIND_TEXT`.
pub fn copy_kind_text(kind: CopyKind) -> &'static str {
    match kind {
        CopyKind::Auto => "Cópia automática",
        CopyKind::PreImportacao => "Antes de uma importação",
        CopyKind::Anterior => "Antes de uma restauração",
        CopyKind::PreMigracao => "Antes de uma atualização",
    }
}

/// Qualquer cópia guardada pelo Grão (`KeptCopy extends AutoBackup`). `at`: data e hora locais
/// (`AAAA-MM-DDTHH:MM:SS`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptCopy {
    #[serde(flatten)]
    pub backup: AutoBackup,
    pub kind: CopyKind,
    pub at: String,
}

impl AsRef<AutoBackup> for KeptCopy {
    fn as_ref(&self) -> &AutoBackup {
        &self.backup
    }
}

/// `REFUSAL_TEXT`: a mensagem de cada recusa, igual na escolha do arquivo e na importação.
pub fn refusal_text(reason: RefusalReason) -> &'static str {
    match reason {
        RefusalReason::Ilegivel => "Este arquivo não é um backup do Grão: não dá para lê-lo como banco de dados. Confira se escolheu o arquivo .grao certo.",
        RefusalReason::NaoEGrao => "Este arquivo é um banco de dados, mas não foi feito pelo Grão.",
        RefusalReason::VersaoMaisNova => "Este backup foi feito numa versão mais nova do Grão. Atualize o app para abrir.",
        RefusalReason::Corrompido => "Este backup está danificado e não pode ser usado. Tente outra cópia.",
        RefusalReason::Incompleto => "Este arquivo é uma cópia direta do banco de outro computador, feita com o Grão aberto, e pode estar sem as últimas mudanças. No outro computador, use Configurações › Backup › Exportar backup e importe o arquivo .grao.",
        RefusalReason::BancoAtual => "Este é o arquivo de dados que o Grão está usando agora. Escolha um backup exportado.",
    }
}

/// Por que o Grão abriu na tela de recuperação (ver `src/shared/backup.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RecoveryReason {
    Corrompido,
    Ausente,
    Inacessivel,
    Migracao,
    Erro,
    /// O arquivo abre e tem a forma certa, mas guarda valores que o Grão não consegue ler (gravados por fora; ver
    /// `db::audit`). Novo no 0.3: o 0.2 abria esses arquivos.
    #[serde(rename = "dados-ilegiveis")]
    DadosIlegiveis,
}

/// Com `inacessivel`: não é "outro programa usando", e sim a pasta que não aceita gravação ou o disco cheio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecoveryAccess {
    SomenteLeitura,
    DiscoCheio,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatus {
    pub reason: RecoveryReason,
    /// O que aconteceu, numa frase.
    pub detail: String,
    /// O arquivo é de uma versão mais nova do Grão: os dados estão bem, o app é que está velho.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub newer_version: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<RecoveryAccess>,
    /// Todas as cópias guardadas (de qualquer tipo), da mais nova para a mais antiga.
    pub copies: Vec<KeptCopy>,
    /// Uma troca falhou no meio e deixou o arquivo de dados estragado: o caminho da cópia feita logo antes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_risk_copy: Option<String>,
    pub data_dir: String,
}

/// Motivos em que "Começar do zero" pode ser oferecido (se não houver cópia utilizável).
pub const FRESH_START_REASONS: [RecoveryReason; 2] =
    [RecoveryReason::Corrompido, RecoveryReason::Ausente];

/// Se "Começar do zero" vale: os motivos de [`FRESH_START_REASONS`] sem cópia utilizável, e sempre com
/// `dados-ilegiveis` (as cópias feitas depois que os valores entraram trazem os mesmos valores; o arquivo atual fica
/// guardado na pasta dos dados, nada é apagado). O mesmo que `canStartFresh` da tela de recuperação.
pub fn fresh_start_allowed(reason: RecoveryReason, copies: &[KeptCopy]) -> bool {
    reason == RecoveryReason::DadosIlegiveis
        || (FRESH_START_REASONS.contains(&reason) && best_copy(copies).is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resultado_da_conferencia_no_json_do_ts() {
        let refused = json!({"ok": false, "reason": "nao-e-grao"});
        let r: InspectResult = serde_json::from_value(refused.clone()).unwrap();
        assert_eq!(r, InspectResult::Refused(InspectReason::NaoEGrao));
        assert_eq!(serde_json::to_value(&r).unwrap(), refused);
        let fine = json!({"ok": true, "info": {"schemaVersion": 2, "transactions": 1, "accounts": 0,
            "firstDate": "2026-01-01", "lastDate": null}});
        let r: PickResult = serde_json::from_value(fine.clone()).unwrap();
        assert!(matches!(r, PickResult::Ok(_)));
        assert_eq!(serde_json::to_value(&r).unwrap(), fine);
        assert!(serde_json::from_value::<PickResult>(json!({"ok": true})).is_err());
        let current: PickResult =
            serde_json::from_value(json!({"ok": false, "reason": "banco-atual"})).unwrap();
        assert_eq!(current, PickResult::Refused(RefusalReason::BancoAtual));
    }

    #[test]
    fn copia_guardada_estende_a_automatica() {
        let v = json!({"path": "p", "date": "2026-12-08", "check": {"ok": false, "reason": "corrompido"},
            "kind": "pre-importacao", "at": "2026-12-08T10:20:30"});
        let k: KeptCopy = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(k.kind, CopyKind::PreImportacao);
        assert_eq!(serde_json::to_value(&k).unwrap(), v);
        assert!(best_copy(&[k]).is_none());
    }
}
