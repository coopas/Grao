import type { CardSummary } from '@shared/api'
import type { InvoiceView } from '@shared/types'

// O que um cartão deve hoje e o que foi pago a mais nele, em palavras: um só lugar para o Início, o menu e a
// tela Cartões. Pago a mais tem duas partes (da API, nunca recalculadas aqui): o "Adiantado", que a regra já
// pôs nas próximas faturas, e o "Crédito no cartão", que ainda não abateu nada. Um devido negativo nunca é
// chamado de crédito: só `unallocatedCents` é.

/** O devido de hoje como a tela mostra: nunca abaixo de zero (o que passou de zero vai para as notas). */
export const owedToday = (card: Pick<CardSummary, 'position'>): number => Math.max(0, card.position.owedCents)

/**
 * O que todos os cartões ativos devem hoje, somado: o devido de cada um (`position.owedCents`, a posição de
 * hoje de um cartão só), contando só os que devem. Cada posição é de um cartão e não depende das outras, então
 * somar as positivas é somar números que a API manda um por cartão; o adiantado de um cartão nunca paga a
 * fatura de outro, por isso não entra aqui (o líquido, com ele, é o `cardsOwedCents` do painel, usado no
 * saldo). Um só lugar: o menu e o bloco "Cartões" do Início.
 */
export const cardsOwedToday = (cards: Pick<CardSummary, 'archived' | 'position'>[]): number =>
  cards.filter((c) => !c.archived).reduce((n, c) => n + owedToday(c), 0)

/**
 * A fatura fechada a pagar agora (`due` com algo a pagar); uma que passou o resto para a seguinte nunca é
 * cobrada (o resto vence com a seguinte).
 */
export const payableDue = (card: Pick<CardSummary, 'due'>): InvoiceView | null =>
  card.due && !card.due.rolledOver && card.due.dueCents > 0 ? card.due : null

export interface BalanceNote {
  key: 'adiantado' | 'credito'
  /** Rótulo inteiro (tela Cartões) e curto (Início). */
  label: string
  short: string
  hint: string | null
  cents: number
}

/** "Adiantado" (quando a regra já pôs algo nas próximas faturas) e "Crédito no cartão" (quando sobrou). */
export function cardBalanceNotes(card: Pick<CardSummary, 'advanceCents' | 'unallocatedCents'>): BalanceNote[] {
  const notes: BalanceNote[] = []
  if (card.advanceCents > 0) {
    notes.push({ key: 'adiantado', label: 'Adiantado', short: 'Adiantado', hint: 'já abate as próximas faturas', cents: card.advanceCents })
  }
  if (card.unallocatedCents > 0) {
    notes.push({ key: 'credito', label: 'Crédito no cartão', short: 'Crédito', hint: null, cents: card.unallocatedCents })
  }
  return notes
}
