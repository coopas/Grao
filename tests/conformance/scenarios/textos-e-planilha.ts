import { expect } from 'vitest'
import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Textos que o JavaScript conta e apara do jeito dele (NBSP, U+FEFF, U+3000, U+2028, emoji de 2 unidades) em nomes,
 * descrições, etiquetas, observações e busca; e as células da planilha que começam com espaço, tabulação ou
 * sinal de largura total antes de uma fórmula. Surrogates sozinhos não entram: a ponte (JSON) não os leva com
 * segurança e o renderizador nunca os produz (conformance/README.md).
 */
export default function run(s: Scenario): void {
  const emoji = '😀'
  const conta = s.ok('accounts.create', { name: 'Conta\u00a0azul', type: 'corrente', initialBalanceCents: 100_000 })
  s.ok('accounts.create', { name: '\ufeffCarteira 💰', type: 'carteira', initialBalanceCents: 0 })
  s.ok('accounts.create', { name: emoji.repeat(30), type: 'dinheiro', initialBalanceCents: 0 }) // 60 unidades: cabe
  s.refused(['nome'], 'accounts.create', { name: `${emoji.repeat(30)}x`, type: 'dinheiro', initialBalanceCents: 0 }) // 61
  s.refused(['nome'], 'accounts.create', { name: '\u00a0\ufeff\u3000\u2028', type: 'dinheiro', initialBalanceCents: 0 }) // só espaços do JS
  const mercado = s.cat('Mercado')
  const cat = s.ok('categories.create', { name: '\u3000Feira\u00a0livre 🥕\u2028', kind: 'despesa', parentId: mercado, artKey: null })
  const card = s.ok('cards.create', { name: ' \u3000＝SOMA(1)😀', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  s.ok('recurrences.create', bill(conta.id, cat.id, { description: '＠conta\u00a0fixa', notes: '\u2028=1', startDate: '2026-12-08' }))
  s.ok('recurrences.create', bill(null, mercado, { cardId: card.id, description: '－menos', startDate: '2026-12-08' }))

  // Etiquetas: 20 emoji (40 unidades) cabem; uma unidade a mais é recusada pela guarda.
  const tag40 = emoji.repeat(20)
  s.ok('transactions.create', tx(conta.id, mercado, { description: 'Vinte emoji', tags: [tag40, 'casa\u00a0nova', '\ufeffcasa'] }))
  const over = s.call('transactions.create', tx(conta.id, mercado, { description: 'Etiqueta longa', tags: [`${tag40}x`] }))
  expect(over).toEqual({ ok: false, error: 'Dados inválidos: etiqueta.' })
  s.read('tags.listWithUsage')

  // Planilha: célula que começa com espaço do JS, tabulação ou sinal de largura total antes de uma fórmula, na
  // descrição (aparada pelo app), na observação (não aparada) e nas colunas novas (cartão e conta fixa).
  const starts = ['\ufeff=1+1', '\u00a0+2', '\u3000-3', '\u2028@4', '\t=5', '＝6', '＋7', '－8', '＠9', '\r=10', ' \t\u00a0=11']
  for (const [k, text] of starts.entries()) {
    s.ok('transactions.create', tx(conta.id, cat.id, { date: `2026-12-${String(k + 1).padStart(2, '0')}`, amountCents: 100 + k, description: text, notes: text }))
  }
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-05', amountCents: 4_200, description: '\u00a0=compra', notes: '\ufeff@cartão' }))

  // Busca e filtro por etiqueta com os mesmos caracteres.
  s.read('transactions.list', { search: emoji })
  s.read('transactions.list', { search: '\u00a0+2' })
  s.read('transactions.list', { search: 'feira\u00a0livre' })
  s.read('transactions.list', { search: '＝' })
  s.read('transactions.list', { tag: tag40 })
  s.read('transactions.list', { tag: 'CASA\u00a0NOVA' })
  s.rejects('transactions.list', { search: 'x'.repeat(99) + emoji }) // 101 unidades: além do limite da busca
  s.read('accounts.list')
  s.read('recurrences.list')
  s.csv('textos.csv')
}
