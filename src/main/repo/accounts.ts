import type { Db } from '../db/connection'
import type { Account } from '@shared/types'
import { NotFoundError } from './errors'
import { ValidationError, validateAccount } from '@shared/validate'

interface AccountRow { id: number; name: string; type: Account['type']; initial_balance_cents: number; archived: number }

const toAccount = (r: AccountRow): Account => ({
  id: r.id, name: r.name, type: r.type, initialBalanceCents: r.initial_balance_cents, archived: r.archived === 1
})

const COLUMNS = 'id, name, type, initial_balance_cents, archived'

export function listAccounts(db: Db): Account[] {
  return db.all<AccountRow>(`SELECT ${COLUMNS} FROM accounts ORDER BY id`).map(toAccount)
}

function getAccount(db: Db, id: number): Account {
  const r = db.get<AccountRow>(`SELECT ${COLUMNS} FROM accounts WHERE id = ?`, id)
  if (!r) throw new NotFoundError('Conta')
  return toAccount(r)
}

export function createAccount(db: Db, i: Omit<Account, 'id' | 'archived'>): Account {
  const errors = validateAccount(i)
  if (errors.length) throw new ValidationError(errors)
  const r = db.run(
    'INSERT INTO accounts (name, type, initial_balance_cents) VALUES (?, ?, ?)',
    i.name.trim(), i.type, i.initialBalanceCents
  )
  return getAccount(db, r.lastInsertRowid)
}

/** Só `name`, `type`, `initialBalanceCents` e `archived` são aceitos; outras chaves são ignoradas. */
export function updateAccount(db: Db, id: number, patch: Partial<Omit<Account, 'id'>>): Account {
  const current = getAccount(db, id)
  const next = {
    name: patch.name !== undefined ? patch.name : current.name,
    type: patch.type !== undefined ? patch.type : current.type,
    initialBalanceCents: patch.initialBalanceCents !== undefined ? patch.initialBalanceCents : current.initialBalanceCents,
    archived: patch.archived !== undefined ? Boolean(patch.archived) : current.archived
  }
  const errors = validateAccount(next)
  if (errors.length) throw new ValidationError(errors)
  db.run(
    'UPDATE accounts SET name = ?, type = ?, initial_balance_cents = ?, archived = ? WHERE id = ?',
    next.name.trim(), next.type, next.initialBalanceCents, next.archived ? 1 : 0, id
  )
  return getAccount(db, id)
}
