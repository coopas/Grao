import { bill, buy, type Scenario } from '../scenario'

/**
 * A geração das cobranças só roda nas oito leituras (`accounts.list`, `transactions.list`, `transactions.daySums`,
 * `cards.list`, `cards.invoices`, `recurrences.list`, `calendar.get` e `dashboard.get`), e só depois da guarda
 * (`cards.invoices(null)` e `transactions.list([])` recusam antes de gerar).
 * Cada dia tem uma cobrança automática a gerar. Um canal que NÃO gera é chamado primeiro (às 09:00), depois outro
 * que não gera (09:01) e só então uma leitura que gera (09:02): o retrato depois dela leva as linhas com a hora
 * 09:02. Um canal que gerasse por engano deixaria um retrato logo depois dele (o gravador só grava retrato quando o
 * banco muda) e linhas com 09:00. As três leituras que geram e vêm primeiro num dia (`daySums`, `cards.list` e
 * `cards.invoices`) gravam as linhas na hora delas.
 */
export default function run(s: Scenario): void {
  s.at('2026-12-08T08:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-05', amountCents: 4_000, description: 'Compra' }))
  s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Diária', unit: 'dia', startDate: '2026-12-08', amountCents: 100 }))

  const naoGeram: [string, ...unknown[]][] = [
    ['cards.invoices', null],
    ['accounts.create', { name: 'Nova', type: 'carteira', initialBalanceCents: 0 }],
    ['transactions.list', []],
    ['categories.list'],
    ['cards.choices', card.id, '2026-12-20'],
    ['cards.previewPayment', card.id, 1_000, '2026-12-08'],
    ['settings.get', 'ultimaConta'],
    ['tags.listWithUsage']
  ]
  let day = 9
  for (const [channel, ...args] of naoGeram) {
    const d = `2026-12-${String(day++).padStart(2, '0')}`
    s.at(`${d}T09:00:00`)
    s.call(channel, ...args)
    s.at(`${d}T09:01:00`)
    s.read('tags.list')
    s.at(`${d}T09:02:00`)
    s.read('recurrences.list')
  }

  // As leituras que geram, cada uma a primeira do dia.
  for (const [channel, ...args] of [
    ['transactions.daySums', '2026-12-01', '2026-12-31'], ['cards.list'], ['cards.invoices', card.id]
  ] as [string, ...unknown[]][]) {
    const d = `2026-12-${String(day++).padStart(2, '0')}`
    s.at(`${d}T10:00:00`)
    s.call(channel, ...args)
    s.at(`${d}T10:01:00`)
    s.read('tags.list')
  }

  // Escolhas e prévia num dia de cobrança, seguidas de uma escrita e do retrato: nenhuma das duas gera.
  s.at('2026-12-28T11:00:00')
  s.ok('cards.choices', card.id, '2026-12-28')
  s.ok('cards.previewPayment', card.id, 500, '2026-12-28')
  s.at('2026-12-28T11:01:00')
  s.ok('categories.create', { name: 'Depois da prévia', kind: 'despesa', parentId: null, artKey: null })

  // Desarquivar que falha não cobra nada; o que dá certo cobra o dia.
  s.at('2026-12-29T12:00:00')
  const arquivada = s.ok('accounts.create', { name: 'Arquivada', type: 'corrente', initialBalanceCents: 0 })
  s.ok('recurrences.create', bill(arquivada.id, mercado, { description: 'Na arquivada', unit: 'dia', startDate: '2026-12-29', amountCents: 70 }))
  s.ok('accounts.update', arquivada.id, { archived: true })
  s.at('2026-12-31T12:00:00')
  s.call('accounts.update', arquivada.id, { archived: false, name: ' ' })
  s.at('2026-12-31T12:01:00')
  s.read('tags.list')
  s.at('2026-12-31T12:02:00')
  s.ok('accounts.update', arquivada.id, { archived: false })
  s.at('2026-12-31T12:03:00')
  s.read('transactions.list', { accountId: arquivada.id })
}
