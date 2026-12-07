// Script descartável de verificação (não entra no app): enche um banco de teste com
// muitos lançamentos no mês atual, para conferir que a lista rola até o fim sem travar.
//
//   node scripts/semear-lancamentos.mjs <pasta GRAO_USER_DATA> [quantidade=5000]
//
// A pasta precisa de um grao.db já criado pelo app (abra o app uma vez com
// GRAO_USER_DATA=<pasta> e crie ao menos duas contas). Nunca aponte para os dados reais.

import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const [dir, countArg] = process.argv.slice(2)
if (!dir) {
  console.error('uso: node scripts/semear-lancamentos.mjs <pasta> [quantidade]')
  process.exit(1)
}
const count = Number(countArg ?? 5000)
const db = new DatabaseSync(join(dir, 'grao.db'))
db.exec('PRAGMA foreign_keys = ON')

const accounts = db.prepare('SELECT id FROM accounts WHERE archived = 0').all().map((r) => r.id)
const categories = db.prepare('SELECT id, kind FROM categories WHERE archived = 0').all()
const expense = categories.filter((c) => c.kind === 'despesa').map((c) => c.id)
const income = categories.filter((c) => c.kind === 'receita').map((c) => c.id)
if (accounts.length < 2) throw new Error('crie ao menos duas contas antes de semear')

const now = new Date()
const pad = (n) => String(n).padStart(2, '0')
const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
const words = ['Mercado', 'Padaria', 'Uber', 'Farmácia', 'Almoço', 'Cinema', 'Posto', 'Feira', 'Livraria', 'Café']

let seed = 42
const rand = (n) => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % n
}

const insert = db.prepare(
  `INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_account_id, category_id, description)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
)
db.exec('BEGIN')
for (let i = 0; i < count; i++) {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(1 + rand(daysInMonth))}`
  const roll = rand(20)
  const account = accounts[rand(accounts.length)]
  const status = rand(10) === 0 ? 'pendente' : 'pago'
  if (roll === 0) {
    const dest = accounts.find((a) => a !== account)
    insert.run('transferencia', status, date, 1000 + rand(50000), account, dest, null, `Transferência ${i}`)
  } else if (roll < 3) {
    insert.run('receita', status, date, 5000 + rand(500000), account, null, income[rand(income.length)], `Entrada ${i}`)
  } else {
    insert.run('despesa', status, date, 100 + rand(30000), account, null, expense[rand(expense.length)], `${words[rand(words.length)]} ${i}`)
  }
}
db.exec('COMMIT')
console.log(`${count} lançamentos semeados em ${join(dir, 'grao.db')}`)
db.close()
