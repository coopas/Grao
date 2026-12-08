import type { Account, Category, Transaction } from '@shared/types'

// Cenário fixo das regras de saldo e resumo (dezembro de 2026).
export const dez = { from: '2026-12-01', to: '2026-12-31' }

export const A: Account = { id: 1, name: 'Conta A', type: 'corrente', initialBalanceCents: 100_000, archived: false }
export const B: Account = { id: 2, name: 'Conta B', type: 'poupanca', initialBalanceCents: 0, archived: false }
export const C: Account = { id: 3, name: 'Conta C', type: 'dinheiro', initialBalanceCents: 50_000, archived: true }

export const cats: Category[] = [
  { id: 1, name: 'Moradia', kind: 'despesa', parentId: null, artKey: 'moradia', archived: false },
  { id: 2, name: 'Aluguel', kind: 'despesa', parentId: 1, artKey: null, archived: false },
  { id: 3, name: 'Mercado', kind: 'despesa', parentId: null, artKey: 'mercado', archived: false },
  { id: 4, name: 'Salário', kind: 'receita', parentId: null, artKey: null, archived: false }
]

let nextId = 1
export function tx(p: Partial<Transaction> & Pick<Transaction, 'kind' | 'date' | 'amountCents' | 'accountId'>): Transaction {
  return {
    id: nextId++, status: 'pago', cardId: null, destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false,
    installment: null, recurrence: null, categoryId: null, description: '', notes: '', tags: [], ...p
  }
}

// A: +620.000 salário, −8.640 mercado, −200.000 transferência para B
export const txs: Transaction[] = [
  tx({ kind: 'receita', date: '2026-12-05', amountCents: 620_000, accountId: A.id, categoryId: 4 }),
  tx({ kind: 'despesa', date: '2026-12-03', amountCents: 8_640, accountId: A.id, categoryId: 3 }),
  tx({ kind: 'transferencia', date: '2026-12-06', amountCents: 200_000, accountId: A.id, destAccountId: B.id })
]

// txs + aluguel (subcategoria de Moradia) e uma despesa direto em Moradia: Moradia = 150.000 + 30.000
export const txs2: Transaction[] = [
  ...txs,
  tx({ kind: 'despesa', date: '2026-12-02', amountCents: 150_000, accountId: A.id, categoryId: 2 }),
  tx({ kind: 'despesa', date: '2026-12-04', amountCents: 30_000, accountId: A.id, categoryId: 1 })
]

export const pendente = tx({ kind: 'despesa', date: '2026-12-20', amountCents: 99_900, accountId: A.id, status: 'pendente' })
export const futuro = tx({ kind: 'despesa', date: '2026-12-15', amountCents: 5_000, accountId: A.id })

// Contas a pagar fora de ordem, mais um pago que não pode aparecer.
export const pend: Transaction[] = [
  tx({ kind: 'despesa', date: '2026-12-20', amountCents: 10_000, accountId: A.id, status: 'pendente' }),
  tx({ kind: 'despesa', date: '2026-12-01', amountCents: 20_000, accountId: A.id, status: 'pendente' }),
  tx({ kind: 'despesa', date: '2026-12-10', amountCents: 30_000, accountId: A.id, status: 'pendente' }),
  tx({ kind: 'despesa', date: '2026-12-02', amountCents: 40_000, accountId: A.id, status: 'pago' })
]
