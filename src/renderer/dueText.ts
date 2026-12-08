import type { ISODate } from '@shared/dates'

// Uma só forma de dizer quando algo vence, no app inteiro (Início, cartões, faturas):
// "vence hoje", "vence amanhã", "vence em N dias", "venceu ontem", "venceu há N dias".

/** Dias de `from` até `to` (negativo se `to` vem antes). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const utc = (d: ISODate) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((utc(to) - utc(from)) / 86_400_000)
}

export function dueText(date: ISODate, today: ISODate): { text: string; overdue: boolean } {
  const days = daysBetween(today, date)
  if (days === 0) return { text: 'vence hoje', overdue: false }
  if (days === 1) return { text: 'vence amanhã', overdue: false }
  if (days > 1) return { text: `vence em ${days} dias`, overdue: false }
  if (days === -1) return { text: 'venceu ontem', overdue: true }
  return { text: `venceu há ${-days} dias`, overdue: true }
}
