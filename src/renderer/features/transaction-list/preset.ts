import type { ISODate } from '@shared/dates'
import type { TxFilter } from '@shared/types'
import { go } from '../../nav'

/** Mês e filtros com que a tela Lançamentos abre quando outra tela leva até ela. */
export interface ListPreset {
  /** Qualquer dia do mês a mostrar. */
  month: ISODate
  /** Só um pedaço do mês (barra do Início em Dia ou Semana): vira a pílula "Período". */
  range?: { from: ISODate; to: ISODate }
  filters: Pick<TxFilter, 'accountId' | 'cardId' | 'categoryId' | 'kind' | 'status' | 'tag' | 'personId'>
}

let pending: ListPreset | null = null
const listeners = new Set<(preset: ListPreset) => void>()

/**
 * Abre Lançamentos já no mês e com os filtros dados (ex.: clique numa barra do Início ou numa
 * conta do menu). Com Lançamentos já na tela, ela recebe o preset por `onListPreset`.
 */
export function openLancamentosWith(preset: ListPreset): void {
  pending = preset
  listeners.forEach((l) => l(preset))
  go('lancamentos')
}

/** Lançamentos montada escuta presets novos (o menu continua clicável com ela aberta). */
export function onListPreset(listener: (preset: ListPreset) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Lido pelo estado inicial de Lançamentos; vale até `clearListPreset`. */
export function listPreset(): ListPreset | null {
  return pending
}

export function clearListPreset(): void {
  pending = null
}
