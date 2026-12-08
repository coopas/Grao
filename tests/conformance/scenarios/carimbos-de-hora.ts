import { expect } from 'vitest'
import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * `created_at` e `updated_at`: cada escrita roda num relógio novo (o mesmo dia, um minuto e uns segundos depois da
 * anterior), para o retrato mostrar quem grava a hora e quem não grava.
 * - Gravam `updated_at`: `transactions.update`, `updateGroup` (só da parcela pedida em diante), `move` (o grupo
 *   inteiro) e a troca de fechamento em `cards.update` (só as compras que mudam de fatura).
 * - Não gravam (como o TypeScript faz hoje): a categoria movida em `categories.remove`, a ligação de
 *   `recurrences.fromTransaction`, as etiquetas renomeadas e apagadas, a linha desligada por `recurrences.remove`
 *   e religada por `recurrences.restore`.
 * - Linha nova (criação, `settle`, `cards.pay`, desfazer e a geração das cobranças) leva a hora do passo nas duas.
 * - `recurrences.created_at` não muda em `update`, `changeAmount`, `setPaused`, `end`, `repair` nem na categoria
 *   movida; `move` e `restore` gravam uma recorrência nova, com a hora do passo.
 * E os contadores no limite: desfazer um grupo de parcelas (e uma conta fixa) com o contador guardado IGUAL ao
 * número restaurado empurra o contador para o seguinte.
 */
export default function run(s: Scenario): void {
  const p2 = (n: number) => String(n).padStart(2, '0')
  let minute = 0
  /** Próximo relógio: 2026-12-08, de 08:01 em diante, um minuto (e uns segundos) depois do anterior. */
  const later = (): Scenario => {
    minute++
    return s.at(`2026-12-08T${p2(8 + Math.floor(minute / 60))}:${p2(minute % 60)}:${p2((minute * 7) % 60)}`)
  }
  s.at('2026-12-08T08:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 500_000, closingDay: 20, dueDay: 28, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')
  const roupas = s.cat('Roupas')
  const lazer = s.cat('Academia')
  const temp = s.ok('categories.create', { name: 'Temporária', kind: 'despesa', parentId: null, artKey: null })

  // Linhas e recorrências, cada uma criada no seu minuto.
  const a = later().ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-02', description: 'Editada', tags: ['casa', 'velha'] }))
  const grupo = later().ok('transactions.create', buy(card.id, roupas, { date: '2026-12-05', amountCents: 9_000, installments: 3, description: 'Parcelada' }))
  const c1 = later().ok('transactions.create', buy(card.id, mercado, { date: '2026-12-12', description: 'Muda de fatura' }))
  later().ok('transactions.create', buy(card.id, mercado, { date: '2026-12-05', description: 'Fica na fatura' }))
  const c3 = later().ok('transactions.create', buy(card.id, mercado, { date: '2026-12-15', description: 'Movida' }))
  const naTemp = later().ok('transactions.create', tx(conta.id, temp.id, { date: '2026-12-04', description: 'Categoria movida' }))
  const solta = later().ok('transactions.create', tx(conta.id, lazer, { date: '2026-12-03', description: 'Vira conta fixa' }))
  const r1 = later().ok('recurrences.create', bill(conta.id, lazer, { description: 'Desligada e religada', auto: false, startDate: '2026-12-01' }))
  const r2 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Paga antes', auto: false, startDate: '2026-12-20' }))
  const r3 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Mexida', startDate: '2026-12-10' }))
  const r4 = later().ok('recurrences.create', bill(conta.id, temp.id, { description: 'Na temporária', startDate: '2026-12-15' }))
  const r5 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Reparada', startDate: '2026-11-25' }))
  const r6 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Mudada de dia', startDate: '2026-11-05' }))

  // Gravam `updated_at`.
  later().ok('transactions.update', a.id, tx(conta.id, mercado, { date: '2026-12-02', description: 'Editada de novo', tags: ['casa', 'velha'] }))
  const parcelas = s.read('transactions.list', { cardId: card.id, search: 'Parcelada' }).rows
    .sort((x: { installment: { number: number } }, y: { installment: { number: number } }) => x.installment.number - y.installment.number)
  later().ok('transactions.updateGroup', parcelas[1].id, buy(card.id, roupas, { date: parcelas[1].date, amountCents: 3_100, description: 'Parcelada, da segunda em diante' }))
  later().ok('transactions.move', c3.id, 1)
  later().ok('transactions.move', grupo.id, 1)
  later().ok('cards.update', card.id, { closingDay: 10 }) // o fechamento de dezembro passa a 10/12: a de 12/12 vai para janeiro
  const moved = s.read('transactions.list', { cardId: card.id, search: 'Muda de fatura' }).rows[0]
  expect(moved.id).toBe(c1.id)

  // Não gravam `updated_at` (nem `recurrences.created_at`).
  later().ok('categories.remove', temp.id, mercado)
  later().ok('recurrences.fromTransaction', solta.id, false)
  later().ok('tags.rename', 'casa', 'lar')
  later().ok('tags.remove', 'velha')
  later().ok('recurrences.update', r3.id, { ...bill(conta.id, mercado), description: 'Mexida, renomeada', startDate: '2026-12-10' })
  later().ok('recurrences.changeAmount', r3.id, '2027-01-10', 12_000)
  later().ok('recurrences.setPaused', r3.id, true)
  later().ok('recurrences.setPaused', r3.id, false)
  later().ok('recurrences.end', r3.id, '2027-03-31')
  later().sql(`UPDATE recurrences SET generated_through = '2027-06-01' WHERE id = ${r5.id}`)
  later().ok('recurrences.repair', r5.id)

  // Linhas novas: hora do passo.
  later().ok('recurrences.settle', r2.id, '2027-01-20', { date: '2026-12-08', accountId: conta.id })
  later().ok('recurrences.move', r6.id, {
    lastDate: '2026-12-07', input: { ...bill(conta.id, mercado), description: 'Mudada de dia', startDate: '2026-12-20' }, steps: []
  })
  const invoices = s.ok('cards.invoices', card.id)
  later().ok('cards.pay', { cardId: card.id, invoiceId: invoices[0].id, accountId: conta.id, amountCents: 500, date: '2026-12-08' })

  // Desligada pela exclusão da conta fixa (sem hora), editada (hora nova, a data da ocorrência fica), religada no desfazer (sem hora).
  const removal = later().ok('recurrences.remove', r1.id, false)
  expect(removal.unlinked.length).toBe(1)
  const unlinked = removal.unlinked[0]
  later().ok('transactions.update', unlinked, tx(conta.id, lazer, { status: 'pendente', date: '2026-12-01', amountCents: 10_000, description: 'Desligada, editada' }))
  later().ok('recurrences.restore', removal)

  // Desfazer: a linha volta com a hora do desfazer.
  const gone = later().ok('transactions.remove', naTemp.id)
  later().ok('transactions.restore', gone)

  // Contador de grupos guardado IGUAL ao grupo restaurado: vai para o seguinte.
  const g = grupo.installment.group
  const rows = later().ok('transactions.removeGroup', grupo.id)
  later().sql(`UPDATE settings SET value = '${g}' WHERE key = 'interno.proximoGrupoParcelas'`)
  later().ok('transactions.restoreMany', rows)
  const depois = later().ok('transactions.create', buy(card.id, roupas, { date: '2026-12-06', amountCents: 600, installments: 2, description: 'Grupo depois do empate' }))
  expect(depois.installment.group).toBe(g + 1)

  // Contador de contas fixas guardado IGUAL à restaurada: vai para a seguinte.
  const r7 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Restaurada no empate', startDate: '2026-12-25' }))
  const r7gone = later().ok('recurrences.remove', r7.id, true)
  later().sql(`UPDATE settings SET value = '${r7.id}' WHERE key = 'interno.proximaRecorrencia'`)
  later().ok('recurrences.restore', r7gone)
  const r8 = later().ok('recurrences.create', bill(conta.id, mercado, { description: 'Depois do empate', startDate: '2026-12-26' }))
  expect(r8.id).toBe(r7.id + 1)

  // Outro dia: a geração grava as cobranças com a hora dela; editar uma gerada grava `updated_at`.
  s.at('2027-01-10T07:30:15')
  s.read('recurrences.list')
  const geradas = s.read('transactions.list', { search: 'Mexida', limit: 500 }).rows
  const jan = geradas.find((r: { date: string }) => r.date === '2027-01-10')
  s.at('2027-01-10T19:45:59')
  s.ok('transactions.update', jan.id, tx(conta.id, mercado, { date: '2027-01-10', amountCents: 12_000, description: 'Mexida, cobrança editada' }))
  s.read('transactions.list', { limit: 500 })
}
