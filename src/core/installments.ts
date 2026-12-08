import { addMonths, monthKey, type ISODate } from '@shared/dates'
import type { MonthKey } from '@shared/types'
import { addMonthsToKey } from './cycle'

/** Divide em `count` partes; os centavos que sobram ficam todos na primeira. `null` se alguma parte ficaria abaixo de 1 centavo. */
export function splitInstallments(totalCents: number, count: number): number[] | null {
  if (!Number.isInteger(totalCents) || !Number.isInteger(count) || count < 1 || totalCents < count) return null
  const base = Math.floor(totalCents / count)
  const parts = new Array<number>(count).fill(base)
  parts[0] += totalCents - base * count
  return parts
}

export interface PlannedInstallment { number: number; date: ISODate; amountCents: number; closeMonth: MonthKey }

/** Parcela k: data da compra + (k−1) meses (presa ao fim do mês, sempre a partir da data original) e fatura consecutiva. */
export function planInstallments(p: { date: ISODate; totalCents: number; count: number; firstMonth: MonthKey }): PlannedInstallment[] {
  const parts = splitInstallments(p.totalCents, p.count)
  if (!parts) throw new RangeError('Valor menor que o número de parcelas')
  return parts.map((amountCents, i) => ({
    number: i + 1,
    date: addMonths(p.date, i),
    amountCents,
    closeMonth: addMonthsToKey(p.firstMonth, i)
  }))
}
