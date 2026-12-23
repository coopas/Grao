//! O que o celular pode chamar e o que conta como gravação.
//!
//! Pela rede só passam os canais de dados (`grao_data::ipc::handlers::DATA_CHANNELS`) e a leitura dos logos dos bancos
//! (`grao_data::banks::BANK_CHANNELS`; baixar e apagar são da casca, só do PC). Backup, recuperação e os
//! canais da casca ficam de fora: abrem diálogos e janelas no PC, trocam o arquivo de dados inteiro ou mexem na
//! janela.

use grao_data::banks::BANK_CHANNELS;
use grao_data::ipc::handlers::DATA_CHANNELS;

/// Os canais que só leem. Qualquer outro canal que rodou pode ter mudado os dados: depois dele, o servidor confere
/// os digests.
pub const READ_ONLY: [&str; 40] = [
    "grao:accounts.list",
    "grao:categories.list",
    "grao:categories.usage",
    "grao:transactions.list",
    "grao:transactions.daySums",
    "grao:tags.list",
    "grao:tags.listWithUsage",
    "grao:cards.list",
    "grao:cards.invoices",
    "grao:cards.choices",
    "grao:cards.previewPayment",
    "grao:recurrences.list",
    "grao:calendar.get",
    "grao:dashboard.get",
    "grao:settings.get",
    "grao:recovery.status",
    "grao:backup.listAuto",
    "grao:people.list",
    "grao:people.summary",
    "grao:people.usage",
    "grao:budgets.list",
    "grao:goals.list",
    "grao:goals.yields",
    "grao:planning.months",
    "grao:cards.installments",
    "grao:repair.check",
    "grao:banks.available",
    "grao:banks.logo",
    "grao:investments.overview",
    "grao:investments.detail",
    "grao:investments.curve",
    "grao:investments.previewLink",
    "grao:investments.simulate",
    "grao:investments.simulateGoal",
    "grao:investments.alerts",
    "grao:contributions.list",
    "grao:month.summary",
    "grao:month.simulatePurchase",
    "grao:rates.status",
    "grao:rates.list",
];

/// O celular pode chamar este canal.
pub fn remote_allowed(channel: &str) -> bool {
    DATA_CHANNELS.contains(&channel) || BANK_CHANNELS.contains(&channel)
}

/// O canal só lê (não precisa conferir os digests depois).
pub fn read_only(channel: &str) -> bool {
    READ_ONLY.contains(&channel)
        || matches!(
            channel,
            "grao:backup.otherCopies"
                | "grao:backup.folder"
                | "grao:backup.openFolder"
                | "grao:backup.pick"
                | "grao:recovery.pick"
                | "grao:recovery.openFolder"
                | "grao:window.titleBar"
                | "grao:log.report"
                | "grao:lan.status"
                | "grao:lan.setEnabled"
                | "grao:lan.rotateToken"
                | "grao:update.status"
                | "grao:update.check"
                | "grao:update.install"
                | "grao:update.setAuto"
                | "grao:update.openPage"
                | "grao:background.status"
                | "grao:background.setKeep"
                | "grao:background.setAutostart"
                | "grao:background.hide"
                | "grao:background.quit"
                | "grao:ai.status"
                | "grao:ai.setEnabled"
                | "grao:ai.setWrite"
                | "grao:ai.rotateKey"
                | "grao:rates.refresh"
        )
}
