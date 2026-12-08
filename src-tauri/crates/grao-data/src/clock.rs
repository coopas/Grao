//! O relógio: a única porta da hora local. Nenhuma regra lê a hora do sistema; "hoje" entra por um [`Clock`]
//! ([`SystemClock`] no app, [`FixedClock`] nos testes e na fumaça).

use crate::shared::dates::is_iso_date;
use chrono::{Datelike, Timelike};
use std::sync::Mutex;

/// Data e hora locais, sem fuso: `date` é `AAAA-MM-DD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalNow {
    pub date: String,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl LocalNow {
    /// Lê `AAAA-MM-DDTHH:MM:SS` (o formato de `stampOf` das fixtures). De propósito mais estrito que o
    /// `parseLocal` do JavaScript: data que não existe ou hora fora de 00:00:00–23:59:59 → `None`, onde o
    /// `new Date(...)` do JS normalizaria (`2026-02-30` viraria 2 de março). Um relógio de teste errado é erro.
    pub fn parse(s: &str) -> Option<LocalNow> {
        let b = s.as_bytes();
        if b.len() != 19 || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
            return None;
        }
        let date = s.get(..10)?;
        if !is_iso_date(date) {
            return None;
        }
        let two = |at: usize| -> Option<u8> {
            let (h, l) = (b[at], b[at + 1]);
            (h.is_ascii_digit() && l.is_ascii_digit()).then(|| (h - b'0') * 10 + (l - b'0'))
        };
        let (hour, minute, second) = (two(11)?, two(14)?, two(17)?);
        if hour > 23 || minute > 59 || second > 59 {
            return None;
        }
        Some(LocalNow {
            date: date.to_string(),
            hour,
            minute,
            second,
        })
    }

    /// `AAAAMMDD-HHMMSS` (o `stamp` dos nomes de arquivo em `src/main/backup/files.ts`).
    pub fn stamp(&self) -> String {
        format!(
            "{}-{:02}{:02}{:02}",
            self.date.replace('-', ""),
            self.hour,
            self.minute,
            self.second
        )
    }
}

pub trait Clock: Send + Sync {
    fn now(&self) -> LocalNow;
    fn today(&self) -> String {
        self.now().date
    }
}

/// A hora local do sistema (`chrono::Local`).
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> LocalNow {
        let n = chrono::Local::now();
        LocalNow {
            date: format!("{:04}-{:02}-{:02}", n.year(), n.month(), n.day()),
            hour: n.hour() as u8,
            minute: n.minute() as u8,
            second: n.second().min(59) as u8,
        }
    }
}

/// Relógio parado, que só anda com [`FixedClock::set`] (testes e fumaça).
pub struct FixedClock(pub Mutex<LocalNow>);

impl FixedClock {
    /// Parado em `AAAA-MM-DDTHH:MM:SS`; `None` se o texto não é uma hora local válida.
    pub fn at(s: &str) -> Option<FixedClock> {
        LocalNow::parse(s).map(|n| FixedClock(Mutex::new(n)))
    }

    /// Muda a hora para `AAAA-MM-DDTHH:MM:SS`; texto inválido não muda nada e volta como erro.
    pub fn set(&self, s: &str) -> Result<(), String> {
        let n = LocalNow::parse(s).ok_or_else(|| format!("hora local inválida: {s}"))?;
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = n;
        Ok(())
    }
}

impl Clock for FixedClock {
    fn now(&self) -> LocalNow {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamp_e_parse() {
        let n = LocalNow::parse("2026-12-07T10:20:30").unwrap();
        assert_eq!(n.stamp(), "20261207-102030");
        assert_eq!(n.date, "2026-12-07");
    }

    #[test]
    fn parse_recusa_o_que_nao_e_hora_local() {
        for s in [
            "2026-12-07 10:20:30",
            "2026-02-30T10:20:30",
            "2026-12-07T24:00:00",
            "2026-12-07T10:60:00",
            "2026-12-07T10:20",
            "2026-12-07T10:20:30Z",
            "２026-12-07T10:20:30",
        ] {
            assert_eq!(LocalNow::parse(s), None, "{s}");
        }
    }

    #[test]
    fn relogio_parado_anda_com_set() {
        let c = FixedClock::at("2026-12-07T23:59:59").unwrap();
        assert_eq!(c.today(), "2026-12-07");
        c.set("2026-12-08T00:00:00").unwrap();
        assert_eq!(c.today(), "2026-12-08");
        assert!(c.set("lixo").is_err());
        assert_eq!(c.now().stamp(), "20261208-000000");
    }

    #[test]
    fn relogio_do_sistema_da_uma_data_valida() {
        let n = SystemClock.now();
        assert!(is_iso_date(&n.date), "{}", n.date);
        assert!(n.hour < 24 && n.minute < 60 && n.second < 60);
    }
}
