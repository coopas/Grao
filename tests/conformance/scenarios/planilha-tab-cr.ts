import { tx, type Scenario } from '../scenario'

/**
 * Células que começam com TAB ou CR sem fórmula depois: a planilha neutraliza só por esse primeiro caractere (as
 * de `textos-e-planilha` têm `=` depois e seriam neutralizadas pela outra regra). A descrição é aparada pelo app;
 * a observação não.
 */
export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  const mercado = s.cat('Mercado')
  const cells = ['\tabc', '\rabc', '\t', '\r\n', 'a\tb', ' \tabc', ' \rabc', '\t1', '\r-']
  for (const [k, text] of cells.entries()) {
    s.ok('transactions.create', tx(conta.id, mercado, { date: `2026-12-${String(k + 1).padStart(2, '0')}`, amountCents: 100 + k, description: `Célula ${k}`, notes: text }))
  }
  s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-20', amountCents: 200, description: '\tabc', notes: '' }))
  s.csv('tab-cr.csv')
}
