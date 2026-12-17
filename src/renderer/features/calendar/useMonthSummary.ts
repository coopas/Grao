import { calendarMonthTotals } from '@core/summary'
import type { CalendarEntry, CalendarItem } from '@shared/api'
import type { ISODate } from '@shared/dates'
import type { MonthKey } from '@shared/types'
import { useDashboard } from '../../queries'
import { monthWords } from '../agenda/monthWords'
import { monthOf } from './grid'
import { inMonth, isToPay, nextToPay, nextToPayText } from './items'


/** Um número do resumo: o valor (`null` enquanto carrega), a parte de antes do mês e a falha com o "tentar de novo". */
export interface SummaryFigure {
  cents: number | null
  /** Parte do valor com data antes do dia 1 (só no mês de hoje, da API). */
  beforeCents: number
  failed: boolean
}

export interface MonthSummary {
  toPay: SummaryFigure
  toReceive: SummaryFigure
  /** O que sobra no mês: a receber menos a pagar (negativo quando falta); `null` até os dois chegarem. */
  left: SummaryFigure
  /** O próximo a pagar em palavras (ou "nada a pagar…"); espaço guardado enquanto carrega. */
  next: string
  retry(): void
}

/**
 * O resumo do mês mostrado. No mês de hoje, os números da API (`monthToPayCents`, `monthToReceiveCents` e a
 * parte de antes do mês, os mesmos do Início) e o próximo da agenda; nos outros, `calendarMonthTotals` dos
 * itens do mês (a tela não soma nada à mão) e o primeiro a pagar dele.
 */
export function useMonthSummary(
  month: MonthKey, today: ISODate, entries: CalendarEntry[] | undefined, archivedAccounts: ReadonlySet<number>
): MonthSummary {
  const isCurrent = month === monthOf(today)
  const dashboard = useDashboard('mes', today, isCurrent)
  const words = monthWords(month, today)
  const items = (entries ?? []).filter((e): e is CalendarItem => e.type !== 'dia')

  let toPay: SummaryFigure
  let toReceive: SummaryFigure
  let nextItem: CalendarItem | null
  let loaded: boolean
  if (isCurrent) {
    const d = dashboard.data
    const failed = dashboard.isError && !d
    toPay = { cents: d?.monthToPayCents ?? null, beforeCents: d?.overdueBeforeMonthCents ?? 0, failed }
    toReceive = { cents: d?.monthToReceiveCents ?? null, beforeCents: d?.receiveOverdueBeforeMonthCents ?? 0, failed }
    nextItem = d?.agenda.find((i) => isToPay(i, archivedAccounts)) ?? null
    loaded = d !== undefined
  } else {
    const totals = entries ? calendarMonthTotals(entries, month) : null
    toPay = { cents: totals?.toPayCents ?? null, beforeCents: 0, failed: false }
    toReceive = { cents: totals?.toReceiveCents ?? null, beforeCents: 0, failed: false }
    nextItem = nextToPay(items.filter((i) => inMonth(i, month) && isToPay(i, archivedAccounts)), today)
    loaded = entries !== undefined
  }

  // A diferença dos dois números de cima (os mesmos, nada novo somado): só aparece quando os dois chegaram.
  const left: SummaryFigure = {
    cents: toPay.cents === null || toReceive.cents === null ? null : toReceive.cents - toPay.cents,
    beforeCents: 0,
    failed: toPay.failed || toReceive.failed
  }

  const next = nextItem
    ? nextToPayText(nextItem, today, month)
    : loaded
      ? month < monthOf(today) ? `Nada ficou a pagar em ${words}` : `Nada a pagar pela frente em ${words}`
      : ' '

  return { toPay, toReceive, left, next, retry: () => void dashboard.refetch() }
}
