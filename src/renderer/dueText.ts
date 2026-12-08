import type { ISODate } from '@shared/dates'

// Uma só forma de dizer quando algo acontece, no app inteiro (Início, cartões, faturas, contas fixas):
// "vence hoje", "vence amanhã", "vence em N dias", "venceu ontem", "venceu há N dias"; e, sem o verbo,
// "hoje", "amanhã", "em N dias", "ontem", "há N dias" (a próxima cobrança de uma conta fixa).

/** Dias de `from` até `to` (negativo se `to` vem antes). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const utc = (d: ISODate) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((utc(to) - utc(from)) / 86_400_000)
}

/** "hoje", "amanhã", "em 5 dias", "ontem", "há 3 dias". */
export function relativeDay(date: ISODate, today: ISODate): string {
  const days = daysBetween(today, date)
  if (days === 0) return 'hoje'
  if (days === 1) return 'amanhã'
  if (days > 1) return `em ${days} dias`
  if (days === -1) return 'ontem'
  return `há ${-days} dias`
}

export function dueText(date: ISODate, today: ISODate): { text: string; overdue: boolean } {
  const overdue = daysBetween(today, date) < 0
  return { text: `${overdue ? 'venceu' : 'vence'} ${relativeDay(date, today)}`, overdue }
}
