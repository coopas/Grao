// O gerador do teste diferencial (tools/diferencial/README.md). Roda DENTRO de uma cópia temporária do commit
// f2fb951 (o último com o TypeScript de src/main), copiado para lá por tools/diferencial/run.mjs: grava
// sequências aleatórias de chamadas aos canais de dados do `buildHandlers` antigo, no formato dos roteiros
// (`conformance/README.md`, `source: "roteiro"`), na pasta `conformance/transcripts/` DA CÓPIA (nunca na do
// repositório). Não usa `flushParts` (que gravaria em `node_modules/.grao-fixtures`, a pasta real pela junção).
import { test, vi } from 'vitest'
vi.mock('electron', () => ({ ipcMain: { handle: () => {}, removeHandler: () => {} }, app: {}, dialog: {}, shell: {}, protocol: {} }))
import { openDb, type Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import { buildHandlers } from '../../src/main/ipc'
import { endTranscript, rememberDb, setFreshFactory, startTranscript, wrapHandlers } from './record'
import { parseLocal, stampOf } from './canon'

const SEQS = Number(process.env.FUZZ_SEQS ?? 100)
const STEPS = Number(process.env.FUZZ_STEPS ?? 45)
const SEED = Number(process.env.FUZZ_SEED ?? 20261208)

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any

setFreshFactory(() => {
  const db = rememberDb(openDb(':memory:'))
  migrate(db)
  return db
})

function addDays(stamp: string, days: number, hours = 0): string {
  const d = parseLocal(stamp)
  d.setDate(d.getDate() + days)
  d.setHours(Math.min(23, Math.max(0, d.getHours() + hours)))
  return stampOf(d)
}

function runSeq(n: number): void {
  const r = rng(SEED + n * 7919)
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const pick = <T,>(xs: T[]): T | undefined => (xs.length ? xs[int(0, xs.length - 1)] : undefined)
  const chance = (p: number) => r() < p
  let clock = `2026-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}T${String(int(0, 23)).padStart(2, '0')}:${String(int(0, 59)).padStart(2, '0')}:00`
  const db: Db = rememberDb(openDb(':memory:'))
  migrate(db)
  const h = wrapHandlers(buildHandlers(() => db, () => parseLocal(clock)), () => db, () => parseLocal(clock)) as Record<string, (...a: unknown[]) => unknown>
  const call = (ch: string, ...args: unknown[]): Any => {
    try {
      return h[`grao:${ch}`](...args.map((a) => (a === undefined ? a : JSON.parse(JSON.stringify(a)))))
    } catch (e) {
      return { threw: (e as Error).message }
    }
  }
  const today = () => clock.slice(0, 10)
  const date = (spread = 45) => (chance(0.03) ? pick(['2026-02-30', '', 'ontem', '1899-12-31', '2026-13-01']) : addDays(clock, int(-spread, spread)).slice(0, 10))
  const cents = () => (chance(0.04) ? pick([0, -5, 1.5, 1e16, '100', null]) : chance(0.3) ? int(1, 999) : int(1000, 600_000))
  const accounts: number[] = []
  const cards: number[] = []
  const txs: number[] = []
  const recs: number[] = []
  const removedTx: Any[] = []
  const removedGroups: Any[] = []
  const removedRecs: Any[] = []
  /** Ids de parcelas (para `updateGroup`, `removeGroup` e `move` acertarem um grupo de verdade). */
  const groupTxs: number[] = []
  const tags = ['casa', 'Casa', 'mês', 'Água', 'lazer', 'x']
  let cats: Any[] = (call('categories.list') as Any[]) ?? []
  const catOf = (kind: string) => (chance(0.05) ? int(1, 60) : pick(cats.filter((c) => c.kind === kind))?.id ?? null)
  const anyId = (xs: number[]) => (chance(0.05) ? int(1, 999) : pick(xs) ?? int(1, 5))
  const txInput = (): Any => {
    const kindRoll = r()
    const onCard = cards.length && chance(0.35)
    const kind = kindRoll < 0.6 ? 'despesa' : kindRoll < 0.85 ? 'receita' : 'transferencia'
    const base: Any = {
      kind, status: chance(0.75) ? 'pago' : 'pendente', date: date(), amountCents: cents(),
      accountId: onCard ? null : anyId(accounts), cardId: onCard ? anyId(cards) : null,
      destAccountId: kind === 'transferencia' ? (chance(0.3) && cards.length ? null : anyId(accounts)) : null,
      categoryId: kind === 'transferencia' ? null : catOf(kind), description: chance(0.1) ? '  ' : `L${int(1, 99)} ${pick(['pão', 'ÁGUA', '100%', 'feira'])}`,
      notes: chance(0.2) ? 'obs' : '', tags: chance(0.4) ? [pick(tags), pick(tags)] : []
    }
    if (onCard && kind === 'despesa' && chance(0.35)) base.installments = int(2, 12)
    if (onCard && chance(0.15)) base.invoiceMonth = addDays(clock, int(-40, 40)).slice(0, 7)
    if (kind === 'transferencia' && cards.length && chance(0.3)) {
      base.destAccountId = anyId(cards) // forma errada às vezes
    }
    return base
  }
  const recInput = (): Any => ({
    kind: chance(0.8) ? 'despesa' : 'receita', accountId: chance(0.2) && cards.length ? null : anyId(accounts),
    cardId: null, destAccountId: null, categoryId: catOf('despesa'), description: `Fixa ${int(1, 9)}`, notes: '',
    unit: pick(['dia', 'semana', 'mes', 'mes', 'ano'])!, every: chance(0.05) ? 0 : int(1, 3), startDate: date(60),
    endDate: chance(0.2) ? date(200) : null, auto: chance(0.7), amountCents: cents()
  })
  const keep = (res: Any, xs: number[]) => {
    if (res && res.ok && res.value && typeof res.value.id === 'number') xs.push(res.value.id)
    return res
  }

  startTranscript(`fuzz-${String(n).padStart(3, '0')}`, 'roteiro', true)
  // Começo: contas, cartões e alguns lançamentos.
  for (let i = 0; i < int(1, 3); i++) keep(call('accounts.create', { name: `Conta ${i}`, type: pick(['corrente', 'poupanca', 'dinheiro', 'carteira', 'investimento']), initialBalanceCents: int(-5000, 200000) }), accounts)
  for (let i = 0; i < int(0, 2); i++) keep(call('cards.create', { name: `Cartão ${i}`, limitCents: int(1000, 900000), closingDay: int(1, 31), dueDay: int(1, 31), payAccountId: pick(accounts) ?? null, artKey: null }), cards)

  const ops: [number, () => void][] = [
    [14, () => {
      const res = keep(call('transactions.create', txInput()), txs)
      if (res?.ok && res.value?.installment) groupTxs.push(res.value.id)
    }],
    [3, () => keep(call('transactions.update', anyId(txs), txInput()), [])],
    [3, () => { const res = call('transactions.remove', anyId(txs)); if (res?.ok) removedTx.push(res.value) }],
    [2, () => { const t = pick(removedTx); if (t) call('transactions.restore', chance(0.1) ? { ...t, accountId: 999 } : t) }],
    [2, () => {
      const id = chance(0.8) && groupTxs.length ? pick(groupTxs)! : anyId(txs)
      const res = call('transactions.removeGroup', id)
      if (res?.ok) removedGroups.push(res.value)
    }],
    [2, () => { const g = removedGroups.pop(); if (g) call('transactions.restoreMany', g) }],
    [3, () => {
      // Com um grupo de verdade e um lançamento de cartão no mesmo formato (o caminho de sucesso).
      const id = chance(0.8) && groupTxs.length ? pick(groupTxs)! : anyId(txs)
      const listed = call('transactions.list', { limit: 500 })
      const row = listed?.rows?.find((t: Any) => t.id === id)
      const input = row && chance(0.8)
        ? { kind: row.kind, status: row.status, date: row.date, amountCents: chance(0.5) ? row.amountCents : int(100, 90000),
            accountId: row.accountId, cardId: row.cardId, destAccountId: row.destAccountId, categoryId: row.categoryId,
            description: chance(0.5) ? row.description : `G${int(1, 99)}`, notes: row.notes, tags: chance(0.5) ? [pick(tags)] : row.tags }
        : txInput()
      call('transactions.updateGroup', id, input)
    }],
    [2, () => call('transactions.move', anyId(txs), pick([-1, 1, 2]))],
    [4, () => call('transactions.list', pick([undefined, {}, { from: date(), to: date() }, { accountId: pick(accounts) }, { cardId: pick(cards) }, { categoryId: catOf('despesa') }, { tag: pick(tags) }, { search: pick(['pão', 'agua', '%', '']) }, { kind: 'receita' }, { status: 'pendente' }, { limit: int(1, 5), offset: int(0, 4) }]))],
    [2, () => call('transactions.daySums', date(), date())],
    [2, () => call('accounts.list')],
    [1, () => keep(call('accounts.create', { name: chance(0.1) ? '' : `Nova ${int(1, 99)}`, type: 'corrente', initialBalanceCents: int(-100, 10000) }), accounts)],
    [2, () => call('accounts.update', anyId(accounts), pick([{ archived: true }, { archived: false }, { name: 'Renomeada' }, { initialBalanceCents: cents() }, { type: 'xx' }]))],
    [1, () => keep(call('cards.create', { name: `C${int(1, 9)}`, limitCents: cents(), closingDay: int(0, 32), dueDay: int(1, 31), payAccountId: pick(accounts) ?? null, artKey: null }), cards)],
    [2, () => call('cards.update', anyId(cards), pick([{ archived: true }, { archived: false }, { closingDay: int(1, 31) }, { limitCents: int(1, 90000) }, { payAccountId: null }]))],
    [3, () => call('cards.list')],
    [3, () => call('cards.invoices', anyId(cards))],
    [2, () => call('cards.choices', anyId(cards), date())],
    [2, () => call('cards.previewPayment', anyId(cards), cents(), date(10))],
    [3, () => {
      const c = anyId(cards)
      const inv = call('cards.invoices', c)
      const v = inv?.ok ? pick(inv.value as Any[]) : undefined
      call('cards.pay', { cardId: c, invoiceId: v?.id ?? int(1, 9), accountId: anyId(accounts), amountCents: cents(), date: chance(0.8) ? today() : date(10) })
    }],
    [4, () => keep(call('recurrences.create', recInput()), recs)],
    [3, () => call('recurrences.list')],
    [1, () => { const { amountCents: _a, ...p } = recInput(); call('recurrences.update', anyId(recs), p) }],
    [1, () => call('recurrences.setPaused', anyId(recs), chance(0.5))],
    [1, () => call('recurrences.end', anyId(recs), chance(0.3) ? null : date(90))],
    [1, () => call('recurrences.changeAmount', anyId(recs), date(90), cents())],
    [2, () => {
      // Reparar uma que pede atenção (o relógio voltou: cursor depois de hoje) é o caminho de sucesso.
      const list = (call('recurrences.list') as Any[]) ?? []
      const broken = list.find?.((x: Any) => x.attention)
      call('recurrences.repair', broken && chance(0.8) ? broken.id : anyId(recs))
    }],
    [3, () => {
      // Pagar antes do dia a próxima ocorrência de verdade, com uma conta ativa e a data de hoje.
      const list = (call('recurrences.list') as Any[]) ?? []
      const next = list.filter?.((x: Any) => x.nextDate && !x.cardId)
      const x = next?.length && chance(0.8) ? pick(next) : undefined
      if (x) call('recurrences.settle', x.id, x.nextDate, { date: today(), accountId: x.accountId ?? pick(accounts) })
      else call('recurrences.settle', anyId(recs), date(60), { date: chance(0.7) ? today() : date(5), accountId: anyId(accounts) })
    }],
    [1, () => keep(call('recurrences.fromTransaction', anyId(txs), chance(0.5)), recs)],
    [2, () => { const res = call('recurrences.remove', chance(0.8) && recs.length ? pick(recs)! : anyId(recs), chance(0.5)); if (res?.ok) removedRecs.push(res.value) }],
    [2, () => { const x = removedRecs.pop(); if (x) call('recurrences.restore', x) }],
    [1, () => {
      const id = anyId(recs)
      const { endDate: _e, ...input } = recInput()
      call('recurrences.move', id, { lastDate: date(30), input, steps: chance(0.5) ? [] : [{ fromDate: date(90), amountCents: cents() }] })
    }],
    [3, () => call('calendar.get', date(20), date(60), chance(0.5) ? { days: true } : undefined)],
    [3, () => call('dashboard.get', pick(['mes', 'semana', 'ano', 'dia', 'xx']), date(60))],
    [1, () => call('tags.list')],
    [1, () => call('tags.listWithUsage')],
    [1, () => call('tags.rename', pick(tags), pick(tags), chance(0.5))],
    [1, () => call('tags.remove', pick(tags))],
    [1, () => call('settings.set', pick(['ultimaConta', 'ultimoOnde', 'periodoInicio', 'reduzirMovimento', 'interno.x']), pick(['1', 'conta:1', '5', 'true', '']))],
    [1, () => call('settings.get', pick(['ultimaConta', 'ultimoOnde', 'periodoInicio', 'reduzirMovimento']))],
    [1, () => { const res = keep(call('categories.create', { name: `Cat ${int(1, 30)}`, kind: chance(0.7) ? 'despesa' : 'receita', parentId: chance(0.4) ? catOf('despesa') : null, artKey: null }), []); if (res?.ok) cats = call('categories.list') }],
    [1, () => call('categories.update', catOf('despesa') ?? 1, pick([{ name: 'Outra' }, { artKey: null }, { parentId: null }]))],
    [1, () => { call('categories.setArchived', catOf('despesa') ?? 1, chance(0.6)); cats = call('categories.list') }],
    [1, () => call('categories.usage', catOf('despesa') ?? 1)],
    [1, () => { call('categories.remove', catOf('despesa') ?? 1, chance(0.7) ? catOf('despesa') ?? undefined : undefined); cats = call('categories.list') }],
    [3, () => { clock = addDays(clock, pick([0, 1, 1, 2, 5, 13, 31, 45])!, int(-3, 3)) }],
    // O relógio volta às vezes (computador com a data errada que foi corrigida): é o que leva ao "pede atenção".
    [1, () => { clock = addDays(clock, -pick([1, 3, 10, 40])!, 0) }]
  ]
  const total = ops.reduce((s, [w]) => s + w, 0)
  for (let i = 0; i < STEPS; i++) {
    let x = r() * total
    for (const [w, f] of ops) {
      if ((x -= w) < 0) {
        f()
        break
      }
    }
  }
  call('accounts.list')
  call('recurrences.list')
  call('cards.list')
  db.close()
  endTranscript()
}

test('fuzz', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (let n = 0; n < SEQS; n++) runSeq(n)
  } finally {
    quiet.mockRestore()
  }
})
