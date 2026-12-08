//! Porta da regra de `src/main/day-watch.ts`: avisar uma vez por mudança da data local, também se o relógio pular
//! dias ou voltar. O fio que confere (e quando) é da casca (Tarefa 13); aqui ficam a data corrente e a espera.

/// A data corrente, para saber quando ela muda.
#[derive(Debug, Clone)]
pub struct DayWatch {
    current: String,
}

/// A espera máxima entre duas conferências: o Tauri não tem o `powerMonitor` do Electron, e o tique curto cobre o
/// computador que acordou (desvio declarado (c) do plano: o TS esperava até uma hora).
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
mod tests {
    use super::*;

    #[test]
    fn avisa_uma_vez_por_mudanca_tambem_para_tras() {
        let mut w = DayWatch::new("2026-12-07".into());
        assert_eq!(w.check("2026-12-07"), None);
        assert_eq!(w.check("2026-12-08").as_deref(), Some("2026-12-08"));
        assert_eq!(w.check("2026-12-08"), None);
        // Pulou dias.
        assert_eq!(w.check("2026-12-11").as_deref(), Some("2026-12-11"));
        // Voltou.
        assert_eq!(w.check("2026-12-09").as_deref(), Some("2026-12-09"));
        assert_eq!(w.check("2026-12-09"), None);
        assert_eq!(w.today(), "2026-12-09");
    }

    #[test]
    fn espera_no_maximo_um_minuto_e_no_minimo_um_segundo() {
        assert_eq!(next_wait_ms(0), 1000);
        assert_eq!(next_wait_ms(5_000), 6_000);
        assert_eq!(next_wait_ms(3_600_000), 60_000);
        assert_eq!(next_wait_ms(59_000), 60_000);
        assert_eq!(next_wait_ms(u64::MAX), 60_000);
    }
}
