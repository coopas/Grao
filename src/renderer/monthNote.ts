import { formatBRL } from '@shared/money'

/**
 * A parte de um número do mês que é de antes dele (a API manda à parte: `overdueBeforeMonthCents`,
 * `receiveOverdueBeforeMonthCents`): "inclui R$ 99,90 vencido antes de dezembro" no a pagar, "inclui
 * R$ 300,00 de antes de dezembro" no a receber. `null` sem nada de antes. A mesma frase do Calendário.
 */
export function beforeMonthNote(cents: number, monthWords: string, side: 'pagar' | 'receber'): string | null {
  if (cents <= 0) return null
  return `inclui ${formatBRL(cents)} ${side === 'pagar' ? 'vencido antes de' : 'de antes de'} ${monthWords}`
}

/** A mesma nota curta, para onde não cabe a inteira: "inclui R$ 99,90 vencido", "inclui R$ 300,00 de antes". */
export function beforeMonthNoteShort(cents: number, side: 'pagar' | 'receber'): string | null {
  if (cents <= 0) return null
  return `inclui ${formatBRL(cents)} ${side === 'pagar' ? 'vencido' : 'de antes'}`
}
