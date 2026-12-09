//! Porta da regra de `src/main/day-watch.ts`: avisar uma vez por mudança da data local, também se o relógio pular
//! dias ou voltar. O fio que confere (e quando) é da casca; aqui ficam a data corrente e a espera.

/// A data corrente, para saber quando ela muda.
#[derive(Debug, Clone)]
pub struct DayWatch {
    current: String,
}

/// A espera máxima entre duas conferências: o Tauri não tem o `powerMonitor` do Electron, e o tique curto cobre o
/// computador que acordou (diferença de propósito: o TS esperava até uma hora).
pub const MAX_WAIT_MS: u64 = 60_000;

impl DayWatch {
    pub fn new(today: String) -> DayWatch {
        DayWatch { current: today }
    }

    /// A data corrente.
    pub fn today(&self) -> &str {
        &self.current
    }

    /// Confere a data: `Some(nova)` uma vez por mudança, para a frente ou para trás; `None` se é a mesma.
    pub fn check(&mut self, today: &str) -> Option<String> {
        if today == self.current {
            return None;
        }
        self.current = today.to_string();
        Some(self.current.clone())
    }
}

/// Quanto esperar até a próxima conferência: um segundo depois da meia-noite (um relógio que dispara um pouco antes
/// não perde a virada), no mínimo um segundo e no máximo [`MAX_WAIT_MS`].
pub fn next_wait_ms(ms_to_midnight: u64) -> u64 {
    ms_to_midnight.saturating_add(1000).clamp(1000, MAX_WAIT_MS)
}

#[cfg(test)]
mod tests;
