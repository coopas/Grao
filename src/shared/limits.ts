// Limites e textos comuns ao processo principal (guardas da ponte) e às telas (campos).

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
