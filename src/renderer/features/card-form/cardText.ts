import type { ISODate } from '@shared/dates'
import type { InvoiceView } from '@shared/types'
import { closingDate, dueDate, type CardDays } from '@core/cycle'
import { localDate, monthKey } from '@shared/dates'
import { dayOf } from '../invoice/invoiceText'

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
/** "20 de janeiro": o vencimento pode cair noutro mês, então vai com o mês. */
const dayMonth = (d: ISODate): string => `${dayOf(d)} de ${MONTH_LONG.format(localDate(d))}`

// Textos do formulário do cartão que explicam, na hora, o que os dias escolhidos fazem. Saem das
// mesmas regras de `core/cycle` que o processo principal usa (fatura pelo fechamento; vencimento
// sempre depois do fechamento; dia que o mês não tem vira o último dia do mês).

const MONTHS_AFTER = ['', ' do mês seguinte', ' dois meses depois']
const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** Meses (0 a 11) em que a fatura que fecha no mês vence no mês seguinte, num ano dado. */
function dueNextMonth(year: number, days: CardDays): Set<number> {
  const out = new Set<number>()
  for (let i = 0; i < 12; i++) {
    const m = `${year}-${String(i + 1).padStart(2, '0')}`
    if (monthKey(dueDate(m, days)) !== m) out.add(i)
  }
  return out
}

/** "fevereiro", "abril e junho", "abril, junho e setembro". */
function listMonths(months: number[]): string {
  const names = months.map((i) => MONTH_NAMES[i])
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

/**
 * Como a regra trata os dias escolhidos, mês a mês (as mesmas `closingDate`/`dueDate` do processo principal,
 * com os dias presos ao fim de cada mês): `usual` é em quantos meses depois do fechamento a fatura vence na
 * maioria dos meses, `odd` os meses em que vence um mês depois disso (o fechamento e o vencimento cairiam no
 * mesmo dia) e `oddLeap` se fevereiro só é exceção fora dos anos bissextos.
 */
function cycleShape(closingDay: number, dueDay: number): { usual: 0 | 1; odd: number[]; oddLeap: boolean } {
  const days = { closingDay, dueDay }
  const plain = dueNextMonth(2027, days)
  const leap = dueNextMonth(2028, days)
  const usual = plain.size > 6 ? 1 : 0
  const odd = [...Array(12).keys()].filter((i) => plain.has(i) !== (usual === 1))
  const oddLeap = odd.includes(1) && leap.has(1) === (usual === 1)
  return { usual, odd, oddLeap }
}

/**
 * "Compras até o dia 9 entram na fatura que vence no dia 20; a partir do dia 10, na seguinte."
 * Fechamento no dia 1: toda compra do mês cai na fatura que fecha no dia 1 do mês seguinte.
 */
export function cycleText(closingDay: number, dueDay: number): string {
  // Meses entre a compra e o vencimento: a fatura fecha no mesmo mês da compra (ou no seguinte, com
  // fechamento no dia 1) e vence no mês do fechamento ou no seguinte, como na maioria dos meses.
  const offset = (closingDay === 1 ? 1 : 0) + cycleShape(closingDay, dueDay).usual
  const due = `vence no dia ${dueDay}${MONTHS_AFTER[offset]}`
  if (closingDay === 1) return `A fatura fecha todo dia 1: as compras de cada mês entram na fatura que ${due}.`
  return `Compras até o dia ${closingDay - 1} entram na fatura que ${due}; a partir do dia ${closingDay}, na seguinte.`
}

/**
 * Avisos dos meses curtos (dias 29 a 31): o dia que o mês não tem vira o último dia dele; e, quando isso
 * põe o vencimento no mesmo dia do fechamento (ou antes), a fatura daquele mês vence um mês depois.
 */
export function shortMonthText(closingDay: number, dueDay: number): string | null {
  const { odd, oddLeap } = cycleShape(closingDay, dueDay)
  const notes: string[] = []
  const closing = closingDay >= 29
  const due = dueDay >= 29
  if (closing && due) notes.push(`Em meses sem o dia ${closingDay} ou o ${dueDay}, a data que falta passa para o último dia do mês.`)
  else if (closing) notes.push(`Em meses sem o dia ${closingDay}, o fechamento passa para o último dia do mês.`)
  else if (due) notes.push(`Em meses sem o dia ${dueDay}, o vencimento passa para o último dia do mês.`)
  if (odd.length > 0) {
    const when = listMonths(odd) + (oddLeap ? ' (fora dos anos bissextos)' : '')
    const where = odd.length === 1 ? 'nele' : 'neles'
    notes.push(
      `Em ${when}, o vencimento cairia no dia do fechamento ou antes, então a fatura que fecha ${where} vence um mês mais tarde que nos outros.`
    )
  }
  return notes.length ? notes.join(' ') : null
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
  stored: { closingDay: number; dueDay: number; archived: boolean },
  open: Pick<InvoiceView, 'closeMonth' | 'closingDate' | 'dueDate' | 'state'> | null,
  closingDay: number,
  dueDay: number,
  today: ISODate
): CycleChange | null {
  const closingChanged = closingDay !== stored.closingDay
  if (!closingChanged && dueDay === stored.dueDay) return null
  if (stored.archived) {
    // Arquivado não informa a fatura aberta, mas o repositório refaz igual as que ainda não fecharam.
    return {
      note: `${KEPT} As que ainda não fecharam (inclusive as de parcelas futuras) passam para os dias novos; a deste mês, só se o novo fechamento ainda não chegou.`,
      toast: 'Cartão atualizado'
    }
  }
  if (!open || open.state !== 'aberta') {
    // Sem a linha da fatura aberta, as que ainda não fecharam são todas de meses seguintes: mudam por inteiro.
    return {
      note: `${KEPT} Ainda não há fatura aberta: a próxima e as de parcelas futuras já seguem os dias novos.`,
      toast: 'Cartão atualizado. As próximas faturas seguem os dias novos.'
    }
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
