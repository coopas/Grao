import type { ISODate } from '@shared/dates'
import type { InvoiceView } from '@shared/types'
import { closingDate, dueDate } from '@core/cycle'
import { localDate } from '@shared/dates'
import { dayOf } from '../invoice/invoiceText'

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
/** "20 de janeiro": o vencimento pode cair noutro mês, então vai com o mês. */
const dayMonth = (d: ISODate): string => `${dayOf(d)} de ${MONTH_LONG.format(localDate(d))}`

// Textos do formulário do cartão que explicam, na hora, o que os dias escolhidos fazem. Saem das
// mesmas regras de `core/cycle` que o processo principal usa (fatura pelo fechamento; vencimento
// sempre depois do fechamento; dia que o mês não tem vira o último dia do mês).

const MONTHS_AFTER = ['', ' do mês seguinte', ' dois meses depois']

/**
 * "Compras até o dia 9 entram na fatura que vence no dia 20; a partir do dia 10, na seguinte."
 * Fechamento no dia 1: toda compra do mês cai na fatura que fecha no dia 1 do mês seguinte.
 */
export function cycleText(closingDay: number, dueDay: number): string {
  // Meses entre a compra e o vencimento: a fatura fecha no mesmo mês da compra (ou no seguinte, com
  // fechamento no dia 1) e vence no mesmo mês do fechamento se o dia vier depois dele; senão no seguinte.
  const closeOffset = closingDay === 1 ? 1 : 0
  const offset = closeOffset + (dueDay > closingDay ? 0 : 1)
  const due = `vence no dia ${dueDay}${MONTHS_AFTER[offset]}`
  if (closingDay === 1) return `A fatura fecha todo dia 1: as compras de cada mês entram na fatura que ${due}.`
  return `Compras até o dia ${closingDay - 1} entram na fatura que ${due}; a partir do dia ${closingDay}, na seguinte.`
}

/** Aviso dos meses curtos, quando um dos dias é 29, 30 ou 31. */
export function shortMonthText(closingDay: number, dueDay: number): string | null {
  const closing = closingDay >= 29
  const due = dueDay >= 29
  if (closing && due) return 'Em meses mais curtos, o fechamento e o vencimento passam para o último dia do mês.'
  if (closing) return 'Em meses mais curtos, o fechamento passa para o último dia do mês.'
  if (due) return 'Em meses mais curtos, o vencimento passa para o último dia do mês.'
  return null
}

export interface CycleChange {
  /** O que vai acontecer, mostrado no formulário antes de salvar. */
  note: string
  /** A confirmação depois de salvar. */
  toast: string
}

const KEPT = 'As faturas já fechadas não mudam.'

/**
 * O que muda ao trocar fechamento ou vencimento de um cartão, pela regra do repositório: fatura fechada
 * nunca muda; a aberta ganha o fechamento novo só se ele ainda não chegou (senão o novo dia vale a partir
 * da próxima) e o vencimento é refeito depois do fechamento que ficou. `null` se nenhum dos dois mudou.
 */
export function cycleChange(
  stored: { closingDay: number; dueDay: number },
  open: Pick<InvoiceView, 'closeMonth' | 'closingDate' | 'dueDate' | 'state'> | null,
  closingDay: number,
  dueDay: number,
  today: ISODate
): CycleChange | null {
  const closingChanged = closingDay !== stored.closingDay
  if (!closingChanged && dueDay === stored.dueDay) return null
  if (!open || open.state !== 'aberta') {
    return { note: `${KEPT} Os dias novos valem a partir da próxima fatura.`, toast: 'Cartão atualizado' }
  }

  const ruled = closingDate(open.closeMonth, closingDay)
  const applies = closingChanged && ruled > today
  const closing = applies ? ruled : open.closingDate
  const due = dueDate(open.closeMonth, { closingDay: dayOf(closing), dueDay })
  const dueMoves = due !== open.dueDate

  if (applies) {
    const tail = dueMoves ? ` e a vencer no dia ${dayMonth(due)}` : ''
    return {
      note: `${KEPT} A fatura aberta passa a fechar no dia ${dayMonth(closing)}${tail}.`,
      toast: `Cartão atualizado. A fatura aberta agora fecha no dia ${dayMonth(closing)}.`
    }
  }
  if (closingChanged) {
    const when = ruled === today ? 'já chegou' : 'já passou'
    const tail = dueMoves ? ` A fatura aberta passa a vencer no dia ${dayMonth(due)}.` : ''
    return {
      note: `${KEPT} O novo dia vale a partir da próxima fatura, porque o dia ${closingDay} deste mês ${when}.${tail}`,
      toast: 'Cartão atualizado. O novo fechamento vale a partir da próxima fatura.'
    }
  }
  return dueMoves
    ? {
        note: `${KEPT} A fatura aberta passa a vencer no dia ${dayMonth(due)}.`,
        toast: `Cartão atualizado. A fatura aberta agora vence no dia ${dayMonth(due)}.`
      }
    : { note: `${KEPT} A fatura aberta continua com as mesmas datas.`, toast: 'Cartão atualizado' }
}
