//! Porta de `src/shared/limits.ts` (limites e textos comuns às guardas da ponte e às telas), mais `NAME_MAX` e
//! `DESCRIPTION_MAX`, que no TS ficam em `validate.ts`. Tamanhos de texto contam unidades UTF-16 (`js_len`).

/// Tamanho máximo de uma etiqueta.
pub const TAG_MAX: usize = 40;
/// Etiquetas num lançamento.
pub const TAGS_PER_TX_MAX: usize = 20;
/// Observação de um lançamento.
pub const NOTES_MAX: usize = 2000;
/// Texto da busca de lançamentos.
pub const SEARCH_MAX: usize = 100;

/// Falha sem diagnóstico: a gravação não aconteceu.
pub const GENERIC_ERROR: &str = "Algo deu errado. Nada foi alterado.";

/// Parcelas de uma compra no cartão.
pub const INSTALLMENTS_MAX: i64 = 24;

/// Maior valor de "a cada N" numa recorrência.
pub const RECURRENCE_EVERY_MAX: i64 = 99;
/// Quanto a data de início pode ficar no passado (evita criar centenas de lançamentos de uma vez).
pub const RECURRENCE_BACKFILL_DAYS: i64 = 366;

/// Maior faixa (em dias, contando as duas pontas) que o calendário pede de uma vez: a grade 7×6 com folga.
pub const CALENDAR_SPAN_MAX: i64 = 62;
/// Linhas e ligações que uma exclusão de recorrência devolve para desfazer.
pub const RESTORE_ROWS_MAX: usize = 5000;

/// Nome de conta, categoria, cartão ou recorrência (depois de aparado).
pub const NAME_MAX: usize = 60;
/// Descrição de um lançamento (depois de aparada).
pub const DESCRIPTION_MAX: usize = 140;
