import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildHandlers, isTrustedSender } from '../../src/main/ipc'
import { isAppUrl } from '../../src/main/ipc-guards'
import { startup } from '../../src/main/startup'
import { listCategories } from '../../src/main/repo/categories'
import { createTransaction } from '../../src/main/repo/transactions'
import { openDb } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import { createAccount } from '../../src/main/repo/accounts'
import { makeEnv } from './repo/fixtures'

type H = ReturnType<typeof buildHandlers>
let env: ReturnType<typeof makeEnv>
let h: H
// Handlers aceitam unknown e devolvem unknown; nos testes olhamos o resultado como objeto solto.
const call = async (ch: string, ...a: unknown[]): Promise<any> => h[ch](...a)

beforeEach(() => {
  env = makeEnv()
  h = buildHandlers(() => env.db, () => new Date(2026, 11, 7, 12))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('cenário principal', () => {
  test('criar lançamento inválido devolve ok:false com códigos', async () => {
    expect(await call('grao:transactions.create', { ...env.despesa, amountCents: 0 })).toMatchObject({ ok: false, codes: ['valor'] })
  })
  test('excluir categoria em uso devolve mensagem com a contagem', async () => {
    createTransaction(env.db, env.despesa)
    const r = await call('grao:categories.remove', env.mercado.id)
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toContain('1 lançamento')
  })
  test('dashboard do mês reflete os lançamentos', async () => {
    createTransaction(env.db, { ...env.despesa, date: '2026-12-03', amountCents: 8_640 })
    const d = await call('grao:dashboard.get', 'mes', '2026-12-07')
    expect(d.expenseCents).toBe(8_640)
    expect(d.recent).toHaveLength(1)
  })
  test('dashboard conta todos os pendentes, mesmo além dos 6 da agenda', async () => {
    for (let i = 0; i < 7; i++) createTransaction(env.db, { ...env.despesa, status: 'pendente', date: `2026-12-1${i}`, amountCents: 1_000 })
    createTransaction(env.db, { ...env.despesa, date: '2026-12-03', amountCents: 500 })
    const d = await call('grao:dashboard.get', 'mes', '2026-12-07')
    expect(d.agenda).toHaveLength(6)
    expect(d.pendingCount).toBe(7)
  })
  test('dashboard não tem mais "upcoming"', async () => expect(await call('grao:dashboard.get', 'mes', '2026-12-07')).not.toHaveProperty('upcoming'))
  test('itens da agenda e do calendário sem "remainingCents": o valor é amountCents', async () => {
    createTransaction(env.db, { ...env.despesa, status: 'pendente', date: '2026-12-10', amountCents: 1_000 })
    const d = await call('grao:dashboard.get', 'mes', '2026-12-07')
    expect(d.agenda[0]).toMatchObject({ type: 'lancamento', amountCents: 1_000 })
    for (const i of [...d.agenda, ...(await call('grao:calendar.get', '2026-12-01', '2026-12-31'))]) expect(i).not.toHaveProperty('remainingCents')
  })
  test('accounts.list traz o saldo de hoje', async () => {
    const db = openDb(':memory:'); migrate(db)
    createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 100_000 })
    const cat = listCategories(db).find((c) => c.name === 'Mercado')!
    createTransaction(db, { ...env.despesa, accountId: 1, categoryId: cat.id, date: '2026-12-03', amountCents: 8_640 })
    createTransaction(db, { ...env.despesa, accountId: 1, categoryId: cat.id, date: '2026-12-20', amountCents: 5_000 }) // futuro
    const hh = buildHandlers(() => db, () => new Date(2026, 11, 7, 12))
    expect((await hh['grao:accounts.list']() as any[])[0].balanceCents).toBe(91_360)
  })
  test('accounts.list inclui arquivadas', async () => {
    expect((await call('grao:accounts.list') as any[]).map((a) => a.name)).toEqual(['Conta', 'Poupança', 'Antiga'])
  })
  test('categories.list devolve as 32 do seed', async () => expect(await call('grao:categories.list')).toHaveLength(32))
  test('criar conta e listar', async () => {
    const r = await call('grao:accounts.create', { name: 'Nova', type: 'dinheiro', initialBalanceCents: 500 })
    expect(r).toMatchObject({ ok: true, value: { name: 'Nova' } })
    expect((await call('grao:accounts.list') as any[]).at(-1)).toMatchObject({ name: 'Nova', balanceCents: 500 })
  })
  test('configurações: grava e lê', async () => {
    await call('grao:settings.set', 'ultimaConta', '3')
    expect(await call('grao:settings.get', 'ultimaConta')).toBe('3')
    expect(await call('grao:settings.get', 'periodoInicio')).toBeNull()
  })
  test('erro inesperado vira mensagem genérica e é registrado', async () => {
    vi.spyOn(env.db, 'get').mockImplementation(() => { throw new Error('disco cheio') })
    expect(await call('grao:transactions.remove', 9999)).toEqual({ ok: false, error: 'Algo deu errado. Nada foi alterado.' })
    expect(console.error).toHaveBeenCalled()
  })
})

describe('argumentos não confiáveis', () => {
  const ruins: [string, unknown[]][] = [
    ['lançamento: texto', ['lixo']],
    ['lançamento: nulo', [null]],
    ['lançamento: lista', [[]]],
    ['lançamento: notes não texto', [{ ...{}, notes: 5 }]],
  ]
  const tx = () => ({ ...env.despesa })
  const refused = async (ch: string, ...a: unknown[]) => expect(await call(ch, ...a)).toMatchObject({ ok: false })
  const sqlSpy = () => vi.spyOn(env.db, 'run')

  test.each(ruins)('%s', async (_n, args) => refused('grao:transactions.create', ...args))
  test('tipos errados em lançamento nunca chegam ao banco', async () => {
    const run = sqlSpy()
    const casos: Record<string, unknown>[] = [
      { notes: 5 }, { notes: 'x'.repeat(2001) }, { tags: 'casa' }, { tags: [1] }, { tags: [''] }, { tags: ['x'.repeat(41)] },
      { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { kind: 'outro' }, { status: 'x' }, { date: '2026-02-31' },
      { date: 20261201 }, { amountCents: '10' }, { amountCents: NaN }, { accountId: '1' }, { accountId: 0 }, { accountId: 1.5 },
      { accountId: -1 }, { categoryId: 'a' }, { destAccountId: {} }, { description: 7 }
    ]
    for (const c of casos) await refused('grao:transactions.create', { ...tx(), ...c })
    expect(run).not.toHaveBeenCalled()
  })
  test('limites aceitos no extremo', async () => {
    const r = await call('grao:transactions.create', {
      ...tx(), notes: 'x'.repeat(2000), tags: Array.from({ length: 20 }, (_, i) => 't'.repeat(38) + String(i).padStart(2, '0'))
    })
    expect(r).toMatchObject({ ok: true })
  })
  test('transactions.restore: traz de volta com conta arquivada e recusa formas erradas', async () => {
    const t = createTransaction(env.db, env.despesa)
    await call('grao:transactions.remove', t.id)
    await call('grao:accounts.update', env.conta.id, { archived: true })
    expect(await call('grao:transactions.restore', t)).toEqual({ ok: true, value: t })
    for (const bad of [null, 'x', { ...t, id: 0 }, { ...t, id: '1' }, { ...t, amountCents: '10' }]) {
      await refused('grao:transactions.restore', bad)
    }
    const gone = await call('grao:transactions.restore', { ...t, id: 500, accountId: 99_999 })
    expect(gone).toMatchObject({ ok: false, codes: ['conta'] })
  })
  test('etiquetas: listar com uso, renomear, juntar só com confirmação e excluir', async () => {
    createTransaction(env.db, { ...env.despesa, tags: ['casa', 'lar'] })
    createTransaction(env.db, { ...env.despesa, tags: ['casa'] })
    expect(await call('grao:tags.listWithUsage')).toEqual([{ name: 'casa', count: 2 }, { name: 'lar', count: 1 }])
    expect(await call('grao:tags.rename', 'casa', 'Lar')).toMatchObject({ ok: false, codes: ['existe'] })
    expect(await call('grao:tags.rename', 'casa', 'Lar', true)).toEqual({ ok: true, value: { merged: true } })
    expect(await call('grao:tags.listWithUsage')).toEqual([{ name: 'lar', count: 2 }])
    expect(await call('grao:tags.rename', 'lar', 'Casa')).toEqual({ ok: true, value: { merged: false } })
    expect(await call('grao:tags.remove', 'casa')).toEqual({ ok: true, value: { count: 2 } })
    expect(await call('grao:tags.remove', 'casa')).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
    expect(await call('grao:tags.listWithUsage')).toEqual([])
  })
  test('etiquetas: formas erradas nunca chegam ao banco', async () => {
    createTransaction(env.db, { ...env.despesa, tags: ['casa'] })
    const run = sqlSpy()
    for (const bad of [null, 1, '', '   ', 'x'.repeat(41), {}]) {
      await refused('grao:tags.rename', 'casa', bad)
      await refused('grao:tags.rename', bad, 'novo')
      await refused('grao:tags.remove', bad)
    }
    await refused('grao:tags.rename', 'casa', 'novo', 'sim')
    expect(run).not.toHaveBeenCalled()
  })
  test('categories.setArchived: mãe e filhas numa chamada, com guardas', async () => {
    const filha = (await call('grao:categories.create', { name: 'Padaria', kind: 'despesa', parentId: env.mercado.id })).value
    expect(await call('grao:categories.setArchived', env.mercado.id, true)).toEqual({ ok: true, value: undefined })
    const list = listCategories(env.db)
    expect(list.find((c) => c.id === filha.id)!.archived).toBe(true)
    for (const bad of [[0, true], ['1', true], [env.mercado.id, 'sim'], [env.mercado.id, undefined]]) {
      await refused('grao:categories.setArchived', ...bad)
    }
    expect(await call('grao:categories.setArchived', 99_999, true)).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
  })
  test('ids inválidos em update/remove', async () => {
    for (const bad of ['1', 0, -3, 1.2, null, undefined, {}]) {
      await refused('grao:transactions.update', bad, tx())
      await refused('grao:transactions.remove', bad)
      await refused('grao:accounts.update', bad, { name: 'x' })
      await refused('grao:categories.update', bad, { name: 'x' })
      await refused('grao:categories.remove', bad)
    }
    await refused('grao:categories.remove', env.mercado.id, 'x')
  })
  test('categories.usage conta lançamentos e subcategorias', async () => {
    createTransaction(env.db, env.despesa)
    await call('grao:categories.create', { name: 'Padaria', kind: 'despesa', parentId: env.mercado.id })
    expect(await call('grao:categories.usage', env.mercado.id)).toEqual({ ok: true, value: { transactions: 1, children: 1, recurrences: 0 } })
    expect(await call('grao:categories.usage', env.restaurante.id)).toEqual({ ok: true, value: { transactions: 0, children: 0, recurrences: 0 } })
  })
  test('categories.usage conta também as contas fixas (ativas ou encerradas)', async () => {
    const bill = {
      kind: 'despesa', accountId: env.conta.id, cardId: null, destAccountId: null, categoryId: env.restaurante.id, description: 'Marmita',
      notes: '', unit: 'mes', every: 1, startDate: '2027-01-05', endDate: null, auto: true, amountCents: 1_000
    }
    const r = (await call('grao:recurrences.create', bill)).value
    await call('grao:recurrences.create', { ...bill, description: 'Outra' })
    await call('grao:recurrences.end', r.id, '2027-01-05')
    expect(await call('grao:categories.usage', env.restaurante.id)).toEqual({ ok: true, value: { transactions: 0, children: 0, recurrences: 2 } })
  })
  test('excluir categoria de conta fixa: sem destino recusa com a contagem; com destino move a conta fixa junto', async () => {
    const bill = {
      kind: 'despesa', accountId: env.conta.id, cardId: null, destAccountId: null, categoryId: env.restaurante.id, description: 'Marmita',
      notes: '', unit: 'mes', every: 1, startDate: '2026-12-05', endDate: null, auto: true, amountCents: 1_000
    }
    const r = (await call('grao:recurrences.create', bill)).value
    await call('grao:recurrences.end', r.id, '2026-12-05')
    const refused = await call('grao:categories.remove', env.restaurante.id)
    expect(refused).toMatchObject({ ok: false })
    expect(refused.error).toMatch(/1 lançamento e 1 conta fixa/)
    expect(await call('grao:categories.remove', env.restaurante.id, env.mercado.id)).toEqual({ ok: true, value: undefined })
    const list = await call('grao:recurrences.list')
    expect(list.find((v: any) => v.id === r.id).categoryId).toBe(env.mercado.id)
    expect(listCategories(env.db).some((c) => c.id === env.restaurante.id)).toBe(false)
  })
  test('categories.usage valida o identificador e avisa de categoria inexistente', async () => {
    for (const bad of ['1', 0, -3, 1.2, null, undefined]) await refused('grao:categories.usage', bad)
    expect(await call('grao:categories.usage', 99_999)).toEqual({ ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] })
  })
  test('linha que não existe vira "nao-encontrado" em categoria, conta e lançamento', async () => {
    const gone = { ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] }
    expect(await call('grao:categories.update', 99_999, { name: 'x' })).toEqual(gone)
    expect(await call('grao:categories.remove', 99_999)).toEqual(gone)
    expect(await call('grao:accounts.update', 99_999, { name: 'x' })).toEqual(gone)
    expect(await call('grao:transactions.update', 99_999, env.despesa)).toEqual(gone)
    expect(await call('grao:transactions.remove', 99_999)).toEqual(gone)
  })
  test('destino inválido na exclusão vira "destino" e nada muda', async () => {
    createTransaction(env.db, env.despesa)
    const filha = (await call('grao:categories.create', { name: 'Padaria', kind: 'despesa', parentId: env.mercado.id })).value
    const before = listCategories(env.db)
    for (const to of [env.mercado.id, filha.id, env.salarioId, 99_999]) {
      const r = await call('grao:categories.remove', env.mercado.id, to)
      expect(r).toMatchObject({ ok: false, codes: ['destino'] })
      expect(r.error).toMatch(/outra categoria de destino/)
    }
    expect(listCategories(env.db)).toEqual(before)
  })
  test('excluir com destino válido move lançamentos e subcategorias', async () => {
    createTransaction(env.db, env.despesa)
    const filha = (await call('grao:categories.create', { name: 'Padaria', kind: 'despesa', parentId: env.mercado.id })).value
    expect(await call('grao:categories.remove', env.mercado.id, env.restaurante.id)).toEqual({ ok: true, value: undefined })
    expect(listCategories(env.db).find((c) => c.id === filha.id)?.parentId).toBe(env.restaurante.id)
  })
  test('conta e categoria: formas erradas', async () => {
    await refused('grao:accounts.create', 'x')
    await refused('grao:accounts.create', { name: 1, type: 'corrente', initialBalanceCents: 0 })
    await refused('grao:accounts.create', { name: 'a', type: 'cofre', initialBalanceCents: 0 })
    await refused('grao:accounts.create', { name: 'a', type: 'corrente', initialBalanceCents: '0' })
    await refused('grao:accounts.update', 1, { archived: 'sim' })
    await refused('grao:accounts.update', 1, 'x')
    await refused('grao:categories.create', { name: 'a', kind: 'x', parentId: null })
    await refused('grao:categories.create', { name: 'a', kind: 'despesa', parentId: '1' })
    await refused('grao:categories.create', { name: 'a', kind: 'despesa', artKey: 3 })
    await refused('grao:categories.update', 1, { name: 3 })
  })
  test('filtro de lançamentos com tipos errados rejeita a promessa', async () => {
    const run = vi.spyOn(env.db, 'all')
    const maus: unknown[] = [
      'x', 5, { tag: 5 }, { search: 5 }, { search: 'x'.repeat(101) }, { tag: 'x'.repeat(41) }, { kind: 'x' }, { status: 'x' },
      { from: '2026-13-01' }, { to: 7 }, { accountId: '1' }, { categoryId: 0 }, { limit: '5' }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }
    ]
    for (const f of maus) await expect(call('grao:transactions.list', f)).rejects.toThrow(/Dados inválidos/)
    expect(run).not.toHaveBeenCalled()
    await expect(call('grao:transactions.list', { search: 'x'.repeat(100), tag: 'casa' })).resolves.toMatchObject({ total: 0 })
  })
  test('dashboard recusa período e data inválidos', async () => {
    await expect(call('grao:dashboard.get', 'ano', '2026-12-07')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:dashboard.get', 'mes', '2026-02-30')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:dashboard.get', 'mes', 5)).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:dashboard.get')).rejects.toThrow(/Dados inválidos/)
  })
  test('configurações: só chaves da lista, valor com limite', async () => {
    await expect(call('grao:settings.set', 'qualquer', 'x')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.get', 'schema_version')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.get', 5)).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.set', 'ultimaConta', 5)).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.set', 'ultimaConta', 'x'.repeat(4001))).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.set', 'ultimaConta', 'x'.repeat(4000))).resolves.toBeUndefined()
  })
  test('chaves desconhecidas do objeto são ignoradas, não repassadas', async () => {
    const r = await call('grao:accounts.update', env.conta.id, { name: 'Outra', id: 99, hack: 1 })
    expect(r).toMatchObject({ ok: true, value: { id: env.conta.id, name: 'Outra' } })
  })
})

describe('origem da chamada', () => {
  const dev = { devUrl: 'http://localhost:5173/', fileUrl: 'file:///C:/app/out/renderer/index.html' }
  const prod = { fileUrl: 'file:///C:/app/out/renderer/index.html' }
  test('aceita só a origem do app', () => {
    expect(isAppUrl('http://localhost:5173/', dev)).toBe(true)
    expect(isAppUrl('http://localhost:5173/#/contas', dev)).toBe(true)
    expect(isAppUrl('http://localhost:5174/', dev)).toBe(false)
    expect(isAppUrl('https://evil.example/', dev)).toBe(false)
    expect(isAppUrl('file:///C:/app/out/renderer/index.html#x', prod)).toBe(true)
    expect(isAppUrl('file:///C:/outro/index.html', prod)).toBe(false)
    expect(isAppUrl('http://localhost:5173/', prod)).toBe(false)
    expect(isAppUrl('about:blank', prod)).toBe(false)
    expect(isAppUrl('lixo', prod)).toBe(false)
  })
  test('só o quadro principal da janela principal', () => {
    const mainFrame = { url: 'http://localhost:5173/' }
    const win: any = { isDestroyed: () => false, webContents: { mainFrame } }
    win.webContents.mainFrame = mainFrame
    const ok = { sender: win.webContents, senderFrame: mainFrame }
    expect(isTrustedSender(ok as any, win, dev)).toBe(true)
    expect(isTrustedSender({ sender: win.webContents, senderFrame: { url: 'http://localhost:5173/' } } as any, win, dev)).toBe(false) // subquadro
    expect(isTrustedSender({ sender: {}, senderFrame: mainFrame } as any, win, dev)).toBe(false) // outra janela
    expect(isTrustedSender({ sender: win.webContents, senderFrame: null } as any, win, dev)).toBe(false)
    expect(isTrustedSender(ok as any, null, dev)).toBe(false)
    expect(isTrustedSender({ sender: win.webContents, senderFrame: mainFrame } as any, win, prod)).toBe(false) // URL de dev em produção
  })
})

describe('startup', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'grao-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  test('abre, migra e persiste no disco', () => {
    const s = startup(join(dir, 'novo'), new Date())
    expect(s.ok).toBe(true)
    if (!s.ok) return
    expect(listCategories(s.db)).toHaveLength(32)
    createAccount(s.db, { name: 'Persistida', type: 'corrente', initialBalanceCents: 1 })
    s.db.close()
    const again = startup(join(dir, 'novo'), new Date())
    if (!again.ok) throw new Error('falhou')
    expect(again.db.all<{ name: string }>('SELECT name FROM accounts')).toEqual([{ name: 'Persistida' }])
    again.db.close()
  })
})
