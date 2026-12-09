// Limites e textos comuns às guardas da ponte (o Rust os repete em `grao-data/src/shared/limits.rs`) e às telas.

/** Tamanho máximo de uma etiqueta. */
export const TAG_MAX = 40
/** Etiquetas num lançamento. */
export const TAGS_PER_TX_MAX = 20
/** Observação de um lançamento. */
export const NOTES_MAX = 2000
/** Texto da busca de lançamentos. */
export const SEARCH_MAX = 100

/** Falha sem diagnóstico: a gravação não aconteceu. */
export const GENERIC_ERROR = 'Algo deu errado. Nada foi alterado.'

/** Parcelas de uma compra no cartão. */
export const INSTALLMENTS_MAX = 24

/** Maior valor de "a cada N" numa recorrência. */
export const RECURRENCE_EVERY_MAX = 99
/** Quanto a data de início pode ficar no passado (evita criar centenas de lançamentos de uma vez). */
export const RECURRENCE_BACKFILL_DAYS = 366

/** Maior faixa (em dias, contando as duas pontas) que o calendário pede de uma vez: a grade 7×6 com folga. */
export const CALENDAR_SPAN_MAX = 62
/** Linhas e ligações que uma exclusão de recorrência devolve para desfazer. */
export const RESTORE_ROWS_MAX = 5000
