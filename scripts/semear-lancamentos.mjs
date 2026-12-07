// Script descartável de verificação (não entra no app): enche um banco de teste com
// muitos lançamentos no mês atual, para conferir que a lista rola até o fim sem travar.
//
//   node scripts/semear-lancamentos.mjs <pasta GRAO_USER_DATA> [quantidade=5000]
//
// A pasta precisa de um grao.db já criado pelo app (abra o app uma vez com
// GRAO_USER_DATA=<pasta> e crie ao menos duas contas). Nunca aponte para os dados reais.
//
//   node scripts/semear-lancamentos.mjs <pasta> --realista
//
// Outro modo, para a tela Início: cria as três contas que faltarem e seis meses
// de uma vida plausível (salário, aluguel, mercado, transferência para a poupança...),
// com contas pendentes, uma vencida, e imprime os totais de hoje, da semana e do mês
// calculados direto no SQL, para conferir com a tela. Basta o app ter aberto uma vez.
//
//   node scripts/semear-lancamentos.mjs <pasta> --misto
//
// Patrimônio que começa negativo e passa a positivo (uma conta com saldo inicial de
// −R$ 6.000,00 e sobra de uns R$ 1.800,00 por mês): o gráfico com os dois sinais.

import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const [dir, countArg] = process.argv.slice(2)
if (!dir) {
  console.error('uso: node scripts/semear-lancamentos.mjs <pasta> [quantidade | --realista]')
  process.exit(1)
}
const db = new DatabaseSync(join(dir, 'grao.db'))
db.exec('PRAGMA foreign_keys = ON')
if (countArg === '--realista' || countArg === '--misto') {
  if (countArg === '--realista') seedRealistic()
  else seedMixed()
  db.close()
  process.exit(0)
}
const count = Number(countArg ?? 5000)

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

function seedRealistic() {
  const p2 = (n) => String(n).padStart(2, '0')
  const iso = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
  const today = new Date()
  const todayIso = iso(today)
  let s = 7
  const rnd = (n) => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s % n
  }

  const add = db.prepare('INSERT INTO accounts (name, type, initial_balance_cents) VALUES (?, ?, ?)')
  for (const [name, type, cents] of [['Nubank', 'corrente', 250000], ['Poupança Itaú', 'poupanca', 800000], ['Carteira', 'dinheiro', 15000]]) {
    if (!db.prepare('SELECT id FROM accounts WHERE name = ?').get(name)) add.run(name, type, cents)
  }
  const acc = Object.fromEntries(db.prepare('SELECT id, name FROM accounts').all().map((r) => [r.name, r.id]))
  const cat = (name, kind = 'despesa') => db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(name, kind).id
  const insert = db.prepare(
    `INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_account_id, category_id, description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const nubank = acc['Nubank']
  const carteira = acc['Carteira'] ?? nubank
  const poupanca = acc['Poupança Itaú'] ?? nubank

  db.exec('BEGIN')
  for (let back = 5; back >= 0; back--) {
    const first = new Date(today.getFullYear(), today.getMonth() - back, 1)
    const last = back === 0 ? today.getDate() : new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
    const day = (d) => iso(new Date(first.getFullYear(), first.getMonth(), Math.min(d, last)))
    const ok = (d) => d <= last
    const exp = (d, cents, name, desc, account = nubank) => ok(d) && insert.run('despesa', 'pago', day(d), cents, account, null, cat(name), desc)
    const inc = (d, cents, name, desc) => ok(d) && insert.run('receita', 'pago', day(d), cents, nubank, null, cat(name, 'receita'), desc)

    inc(5, 620000, 'Salário', 'Salário')
    if (back % 2 === 1) inc(18, 90000 + rnd(80000), 'Freelance', 'Site da padaria')
    if (ok(6)) insert.run('transferencia', 'pago', day(6), 80000, nubank, poupanca, null, 'Guardar na poupança')
    if (ok(8)) insert.run('transferencia', 'pago', day(8), 20000, nubank, carteira, null, 'Saque')
    exp(10, 185000, 'Aluguel', 'Aluguel')
    exp(15, 21000 + rnd(9000), 'Contas de casa', 'Luz e água')
    exp(12, 12990, 'Internet e telefone', 'Internet')
    exp(3, 5590, 'Assinaturas', 'Streaming')
    exp(2, 11990, 'Academia', 'Academia')
    for (const d of [1, 7, 13, 20, 26]) exp(d, 9000 + rnd(32000), 'Mercado', d === 7 ? 'Mercado da semana' : 'Mercado')
    for (const d of [4, 11, 17, 24]) exp(d, 2800 + rnd(9000), 'Restaurante', 'Almoço', carteira)
    for (const d of [6, 14, 22]) exp(d, 3500 + rnd(5000), 'Delivery', 'Pizza')
    for (const d of [2, 7, 9, 16, 23, 28]) exp(d, 1500 + rnd(3500), 'Transporte', 'Uber')
    for (const d of [8, 25]) exp(d, 18000 + rnd(6000), 'Combustível', 'Posto')
    if (back % 3 === 0) exp(19, 8900 + rnd(9000), 'Farmácia', 'Farmácia')
    if (back % 2 === 0) exp(21, 12000 + rnd(15000), 'Lazer', 'Cinema e jantar')
    if (back === 2) exp(14, 145000, 'Viagem', 'Passagens')
    if (back === 4) exp(9, 39900, 'Roupas', 'Casaco')
  }
  // Pendentes: uma vencida, uma hoje e as próximas.
  const rel = (n) => iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n))
  insert.run('despesa', 'pendente', rel(-3), 9870, nubank, null, cat('Contas de casa'), 'Conta de água')
  insert.run('despesa', 'pendente', rel(0), 4590, nubank, null, cat('Assinaturas'), 'Música')
  insert.run('despesa', 'pendente', rel(5), 12990, nubank, null, cat('Internet e telefone'), 'Internet')
  insert.run('despesa', 'pendente', rel(12), 89000, nubank, null, cat('Impostos e taxas'), 'IPTU')
  insert.run('receita', 'pendente', rel(9), 150000, nubank, null, cat('Freelance', 'receita'), 'Pagamento do cliente')
  db.exec('COMMIT')

  // Totais direto no SQL, para conferir com a tela.
  const dow = today.getDay()
  const weekFrom = rel(-dow)
  const weekTo = rel(6 - dow)
  const monthFrom = `${todayIso.slice(0, 8)}01`
  const monthTo = `${todayIso.slice(0, 8)}31`
  const sum = (kind, from, to) =>
    db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM transactions WHERE status = 'pago' AND kind = ? AND date BETWEEN ? AND ?`).get(kind, from, to).c
  const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  for (const [name, from, to] of [['dia', todayIso, todayIso], ['semana', weekFrom, weekTo], ['mes', monthFrom, monthTo]]) {
    console.log(`${name} (${from}..${to}): entradas ${brl(sum('receita', from, to))}, saídas ${brl(sum('despesa', from, to))}`)
  }
  const initial = db.prepare('SELECT COALESCE(SUM(initial_balance_cents), 0) AS c FROM accounts WHERE archived = 0').get().c
  const flow = db.prepare(`SELECT COALESCE(SUM(CASE kind WHEN 'receita' THEN amount_cents WHEN 'despesa' THEN -amount_cents ELSE 0 END), 0) AS c FROM transactions WHERE status = 'pago' AND date <= ?`).get(todayIso).c
  console.log(`saldo total hoje: ${brl(initial + flow)}`)
}

function seedMixed() {
  const p2 = (n) => String(n).padStart(2, '0')
  const today = new Date()
  const iso = (y, m, d) => { const t = new Date(y, m, d); return `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}` }
  if (!db.prepare('SELECT id FROM accounts WHERE name = ?').get('Conta')) {
    db.prepare('INSERT INTO accounts (name, type, initial_balance_cents) VALUES (?, ?, ?)').run('Conta', 'corrente', -600000)
  }
  const account = db.prepare('SELECT id FROM accounts WHERE name = ?').get('Conta').id
  const cat = (name, kind = 'despesa') => db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(name, kind).id
  const insert = db.prepare(
    `INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description) VALUES (?, 'pago', ?, ?, ?, ?, ?)`
  )
  db.exec('BEGIN')
  for (let back = 5; back >= 0; back--) {
    const y = today.getFullYear()
    const m = today.getMonth() - back
    const last = back === 0 ? today.getDate() : 28
    if (5 <= last) insert.run('receita', iso(y, m, 5), 400000, account, cat('Salário', 'receita'), 'Salário')
    if (6 <= last) insert.run('despesa', iso(y, m, 6), 140000, account, cat('Aluguel'), 'Aluguel')
    if (2 <= last) insert.run('despesa', iso(y, m, 2), 80000, account, cat('Mercado'), 'Mercado')
  }
  db.exec('COMMIT')
  console.log('patrimônio com os dois sinais semeado')
}
