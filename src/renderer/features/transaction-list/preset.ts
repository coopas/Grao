import type { ISODate } from '@shared/dates'
import type { TxFilter } from '@shared/types'
import { go } from '../../nav'

/** Mês e filtros com que a tela Lançamentos abre quando outra tela leva até ela. */
export interface ListPreset {
  /** Qualquer dia do mês a mostrar. */
  month: ISODate
  /** Só um pedaço do mês (barra do Início em Dia ou Semana): vira a pílula "Período". */
  range?: { from: ISODate; to: ISODate }
  filters: Pick<TxFilter, 'accountId' | 'categoryId' | 'kind' | 'status' | 'tag'>
}

let pending: ListPreset | null = null

/** Abre Lançamentos já no mês e com os filtros dados (ex.: clique numa barra do Início). */
export function openLancamentosWith(preset: ListPreset): void {
  pending = preset
  go('lancamentos')
}

/** Lido pelo estado inicial de Lançamentos; vale até `clearListPreset`. */
export function listPreset(): ListPreset | null {
  return pending
}

export function clearListPreset(): void {
  pending = null
}
