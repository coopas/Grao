import { openDb, type Db } from '../../../src/main/db/connection'
import { migrate } from '../../../src/main/db/migrate'
import { createAccount, updateAccount, listAccounts } from '../../../src/main/repo/accounts'
import { listCategories } from '../../../src/main/repo/categories'
import type { TransactionInput } from '../../../src/shared/types'

/** Banco :memory: migrado, com contas, categorias do seed e lançamentos-modelo. */
export function makeEnv() {
  const db: Db = openDb(':memory:')
  migrate(db)
  const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  const destino = createAccount(db, { name: 'Poupança', type: 'poupanca', initialBalanceCents: 0 })
  const arquivadaId = createAccount(db, { name: 'Antiga', type: 'dinheiro', initialBalanceCents: 0 }).id
  updateAccount(db, arquivadaId, { archived: true })
  const cats = listCategories(db)
  const byName = (name: string, kind: 'despesa' | 'receita') => cats.find((c) => c.name === name && c.kind === kind)!
  const mercado = byName('Mercado', 'despesa')
  const restaurante = byName('Restaurante', 'despesa')
  const salarioId = byName('Salário', 'receita').id
  const despesa: TransactionInput = {
    kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1500, accountId: conta.id, cardId: null,
    destAccountId: null, categoryId: mercado.id, description: 'Padaria do bairro', notes: '', tags: []
  }
  const transf: TransactionInput = {
    kind: 'transferencia', status: 'pago', date: '2026-12-02', amountCents: 5000, accountId: conta.id, cardId: null,
    destAccountId: destino.id, categoryId: null, description: 'Reserva', notes: '', tags: []
  }
  const ctx = () => ({ accounts: listAccounts(db), categories: listCategories(db) })
  return { db, conta, destino, arquivadaId, mercado, restaurante, salarioId, despesa, transf, ctx }
}
