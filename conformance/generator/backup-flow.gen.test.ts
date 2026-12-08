// Fluxos de backup e de recuperação pelos canais de verdade (buildBackupHandlers + DataHost numa pasta
// descartável, com uma BackupUi falsa). Cada fluxo vira conformance/transcripts/backup-*.json (fonte "fluxo de
// backup"); a barra de título vira casca-titlebar.json (fonte "casca").
//
// Passos além dos de canal (o replay da Tarefa 12 repete cada um):
//   { op: 'start' }                     cria o DataHost na pasta {{DATA}} e abre (a partida do app)
//   { op: 'stop' }                      fecha o banco e esquece o DataHost (o app fechou)
//   { op: 'restart' }                   stop + start (canais de backup novos: o arquivo escolhido é esquecido)
//   { op: 'ui', nextSave, nextOpen }    o que os diálogos de salvar e de abrir devolvem daqui em diante (null = cancelou)
//   { op: 'fs', copy: { from, to } }    copia um arquivo (as fixtures vêm de {{FILES}})
//   { op: 'fs', write: path, text }     grava um texto num arquivo (o banco estragado por fora)
//   { op: 'fs', remove: path }          apaga um arquivo, se existir
//   { op: 'fs', exists: path, result }  o arquivo existe?
//   { op: 'fs', list: dir, result }     nomes da pasta, em ordem
//   { op: 'fs', touch: [paths], at }    a hora de modificação dos arquivos que o passo anterior criou passa a ser `at`
//                                       (a hora das cópias aparece em `at` da lista de cópias; sem isto viria do relógio real)
//   { op: 'dump', tables }              o banco aberto mudou (retrato sem máscara)
// No passo `call`, além de `result`/`threw`: `saveAsked` ({ kind, name } pedido ao diálogo de salvar), `openAsked`
// (o diálogo de abrir foi aberto), `opened` (pasta mostrada) e `reloaded` (a janela recarregou).
// Caminhos: {{DATA}} (pasta dos dados), {{OUT}} (fora dela: exportados e arquivos escolhidos), {{FILES}}
// (conformance/files), sempre com `/`.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatTranscript, OUT, parseLocal, viaJson, writeText, type Dump } from './canon'
import { dumpDb } from './record'
import { setSqlClock, sqlClockOfStamp } from './clock'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { applyTitleBar } from '../../src/main/title-bar'
import * as guard from '../../src/main/ipc-guards'

type Step = Record<string, unknown>
const FILES = join(OUT, 'files')

class FakeUi implements BackupUi {
  nextSave: string | null = null
  nextOpen: string | null = null
  events: Record<string, unknown> = {}
  async chooseSavePath(kind: 'backup' | 'csv', suggestedName: string) {
    this.events.saveAsked = { kind, name: suggestedName }
    return this.nextSave
  }
  async chooseBackupFile() {
    this.events.openAsked = true
    return this.nextOpen
  }
  async openFolder(path: string) {
    this.events.opened = path
  }
  reload() {
    this.events.reloaded = true
  }
}

/** Um fluxo: pastas descartáveis, relógio, DataHost e os canais; cada ação vira um passo. */
class Flow {
  readonly root = mkdtempSync(join(tmpdir(), 'grao-flow-'))
  readonly data = join(this.root, 'dados')
  readonly out = join(this.root, 'fora')
  readonly steps: Step[] = []
  clock = '2026-12-08T12:00:00'
  readonly ui = new FakeUi()
  host: DataHost | null = null
  private h: Record<string, (...a: unknown[]) => unknown> = {}
  private last = ''

  constructor(readonly name: string) {
    mkdirSync(this.data, { recursive: true })
    mkdirSync(this.out, { recursive: true })
  }

  private now = () => parseLocal(this.clock)

  /** Caminho real a partir de um com {{DATA}}, {{OUT}} ou {{FILES}}. */
  path(p: string): string {
    return p.replace('{{DATA}}', this.data).replace('{{OUT}}', this.out).replace('{{FILES}}', FILES).split('/').join(process.platform === 'win32' ? '\\' : '/')
  }

  /** Troca as raízes reais pelos marcadores, com `/` (para gravar). */
  tok(x: unknown): unknown {
    if (typeof x === 'string') {
      let s = x
      for (const [root, mark] of [[this.data, '{{DATA}}'], [this.out, '{{OUT}}'], [FILES, '{{FILES}}']] as const) {
        for (const form of [root, root.split('\\').join('/')]) s = s.split(form).join(mark)
      }
      return s.includes('{{') ? s.split('\\').join('/') : s
    }
    if (Array.isArray(x)) return x.map((v) => this.tok(v))
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, this.tok(v)]))
    return x
  }

  at(when: string): this {
    this.clock = when.length === 10 ? `${when}T12:00:00` : when
    return this
  }

  private files(): Set<string> {
    const found = new Set<string>()
    const walk = (dir: string) => {
      if (!existsSync(dir)) return
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else found.add(p)
      }
    }
    walk(this.data)
    return found
  }

  /** Roda `work` e grava: hora dos arquivos novos e o retrato do banco aberto, se mudou. */
  private async around<T>(work: () => Promise<T> | T): Promise<T> {
    const before = this.files()
    setSqlClock(sqlClockOfStamp(this.clock))
    let result: T
    try {
      result = await work()
    } finally {
      setSqlClock(null)
    }
    const fresh = [...this.files()].filter((p) => !before.has(p) && !p.includes('.grao-temp-')).sort()
    if (fresh.length) {
      const at = this.now()
      for (const p of fresh) utimesSync(p, at, at)
      this.steps.push({ op: 'fs', touch: fresh.map((p) => this.tok(p)), at: this.clock })
    }
    this.noteDump()
    return result
  }

  private noteDump(): void {
    if (!this.host || this.host.status() !== null) return
    const db = this.host.db()
    const json = JSON.stringify(dumpDb(db))
    if (json === this.last) return
    this.last = json
    this.steps.push({ op: 'dump', tables: JSON.parse(json) as Dump })
  }

  private build(): void {
    this.host = createDataHost(this.data, this.now)
    this.h = { ...buildHandlers(() => this.host!.db(), this.now), ...buildBackupHandlers(this.host, this.ui, this.now) }
  }

  async start(): Promise<void> {
    this.steps.push({ op: 'start', now: this.clock })
    await this.around(() => {
      this.build()
      this.host!.start()
    })
  }

  stop(): void {
    this.steps.push({ op: 'stop' })
    this.host?.close()
    this.host = null
    this.last = ''
  }

  async restart(): Promise<void> {
    this.steps.push({ op: 'restart', now: this.clock })
    this.host?.close()
    this.last = ''
    await this.around(() => {
      this.build()
      this.host!.start()
    })
  }

  dialogs(nextSave: string | null, nextOpen: string | null = null): void {
    this.ui.nextSave = nextSave === null ? null : this.path(nextSave)
    this.ui.nextOpen = nextOpen === null ? null : this.path(nextOpen)
    this.steps.push({ op: 'ui', nextSave, nextOpen })
  }

  copy(from: string, to: string): void {
    mkdirSync(join(this.path(to), '..'), { recursive: true })
    copyFileSync(this.path(from), this.path(to))
    this.steps.push({ op: 'fs', copy: { from, to } })
    const at = this.now()
    utimesSync(this.path(to), at, at)
    this.steps.push({ op: 'fs', touch: [to], at: this.clock })
  }

  write(path: string, text: string): void {
    writeFileSync(this.path(path), text)
    this.steps.push({ op: 'fs', write: path, text })
  }

  remove(path: string): void {
    rmSync(this.path(path), { force: true })
    this.steps.push({ op: 'fs', remove: path })
  }

  exists(path: string): boolean {
    const result = existsSync(this.path(path))
    this.steps.push({ op: 'fs', exists: path, result })
    return result
  }

  list(dir: string): string[] {
    const result = existsSync(this.path(dir)) ? readdirSync(this.path(dir)).sort() : []
    this.steps.push({ op: 'fs', list: dir, result })
    return result
  }

  /** Chama um canal (sem o prefixo `grao:`), com caminhos já reais nos argumentos. */
  async call(channel: string, ...args: unknown[]): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const fn = this.h[`grao:${channel}`]
    if (!fn) throw new Error(`${this.name}: canal desconhecido ${channel}`)
    this.ui.events = {}
    const step: Step = { op: 'call', channel: `grao:${channel}`, args: this.tok(args), now: this.clock }
    this.steps.push(step)
    let value: unknown
    let threw: string | null = null
    await this.around(async () => {
      try {
        value = await fn(...args)
      } catch (e) {
        threw = (e as Error).message
      }
    })
    if (threw !== null) step.threw = this.tok(threw)
    else step.result = this.tok(viaJson(value))
    Object.assign(step, this.tok(this.ui.events))
    return threw !== null ? { threw } : value
  }

  finish(): void {
    this.host?.close()
    this.host = null
    if (this.steps.length && this.steps[this.steps.length - 1].op !== 'dump') this.noteDump()
    writeText(join(OUT, 'transcripts', `${this.name}.json`), formatTranscript({ name: this.name, source: 'fluxo de backup', steps: this.steps }))
    rmSync(this.root, { recursive: true, force: true })
  }
}

/** Os 46 canais de dados com argumentos válidos: com o banco em manutenção, cada um recusa com a frase. */
const DATA_CALLS: [string, ...unknown[]][] = [
  ['accounts.list'], ['accounts.create', { name: 'X', type: 'corrente', initialBalanceCents: 0 }], ['accounts.update', 1, { name: 'X' }],
  ['categories.list'], ['categories.create', { name: 'X', kind: 'despesa', parentId: null }], ['categories.update', 1, { name: 'X' }],
  ['categories.setArchived', 1, true], ['categories.usage', 1], ['categories.remove', 1],
  ['transactions.list', {}], ['transactions.create', {
    kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1, accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: '', notes: '', tags: []
  }],
  ['transactions.update', 1, {
    kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1, accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: '', notes: '', tags: []
  }],
  ['transactions.remove', 1], ['transactions.restore', {
    id: 1, kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1, accountId: 1, cardId: null, destAccountId: null, destCardId: null,
    invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, categoryId: 1, description: '', notes: '', tags: []
  }],
  ['transactions.updateGroup', 1, {
    kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1, accountId: null, cardId: 1, destAccountId: null, categoryId: 1, description: '', notes: '', tags: []
  }],
  ['transactions.removeGroup', 1], ['transactions.restoreMany', [{
    id: 1, kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1, accountId: 1, cardId: null, destAccountId: null, destCardId: null,
    invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, categoryId: 1, description: '', notes: '', tags: []
  }]],
  ['transactions.daySums', '2026-12-01', '2026-12-31'], ['transactions.move', 1, 1],
  ['tags.list'], ['tags.listWithUsage'], ['tags.rename', 'a', 'b'], ['tags.remove', 'a'],
  ['cards.list'], ['cards.create', { name: 'X', limitCents: 0, closingDay: 1, dueDay: 2, payAccountId: null, artKey: null }], ['cards.update', 1, { name: 'X' }],
  ['cards.invoices', 1], ['cards.choices', 1, '2026-12-08'], ['cards.previewPayment', 1, 100, '2026-12-08'],
  ['cards.pay', { cardId: 1, invoiceId: 1, accountId: 1, amountCents: 1, date: '2026-12-08' }],
  ['recurrences.list'], ['recurrences.create', {
    kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'X', notes: '', unit: 'mes', every: 1, startDate: '2026-12-08',
    endDate: null, auto: true, amountCents: 1
  }],
  ['recurrences.update', 1, {
    kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'X', notes: '', unit: 'mes', every: 1, startDate: '2026-12-08',
    endDate: null, auto: true
  }],
  ['recurrences.setPaused', 1, true], ['recurrences.end', 1, null], ['recurrences.changeAmount', 1, '2027-01-01', 1],
  ['recurrences.move', 1, { lastDate: '2026-12-08', input: {
    kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'X', notes: '', unit: 'mes', every: 1, startDate: '2026-12-09',
    auto: true, amountCents: 1
  }, steps: [] }],
  ['recurrences.repair', 1], ['recurrences.settle', 1, '2027-01-08', { date: '2026-12-08', accountId: 1 }], ['recurrences.fromTransaction', 1, true],
  ['recurrences.remove', 1, false], ['recurrences.restore', { recurrence: {
    id: 1, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'X', notes: '', unit: 'mes', every: 1,
    startDate: '2026-12-08', endDate: null, auto: true, paused: false, generatedThrough: null, amounts: [{ fromDate: '2026-12-08', amountCents: 1 }]
  }, removed: [], unlinked: [] }],
  ['calendar.get', '2026-12-01', '2026-12-31'], ['dashboard.get', 'mes', '2026-12-08'], ['settings.get', 'ultimaConta'], ['settings.set', 'ultimaConta', '1']
]

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** Dados de exemplo pelos canais (uma conta e dois lançamentos). */
async function seed(f: Flow, n = 2): Promise<void> {
  const conta = (await f.call('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 100_000 })).value
  for (let k = 1; k <= n; k++) {
    await f.call('transactions.create', {
      kind: 'despesa', status: 'pago', date: `2026-12-0${k}`, amountCents: 1_000 * k, accountId: conta.id, cardId: null, destAccountId: null,
      categoryId: 1, description: `Lançamento ${k}`, notes: '', tags: k === 1 ? ['casa'] : []
    })
  }
}

describe('fluxos de backup', () => {
  test('backup-exportar-e-importar', async () => {
    const f = new Flow('backup-exportar-e-importar')
    await f.start()
    await seed(f)
    await f.call('backup.folder')
    await f.call('backup.otherCopies')
    await f.call('backup.listAuto')
    await f.call('backup.openFolder')
    // Exportar: cancelado, por cima do banco vivo, dentro da pasta de dados, e de verdade.
    f.dialogs(null)
    expect(await f.call('backup.export')).toBeNull()
    f.dialogs('{{DATA}}/grao.db')
    expect((await f.call('backup.export')).ok).toBe(false)
    f.dialogs('{{DATA}}/grao.db-wal')
    await f.call('backup.export')
    f.dialogs('{{DATA}}/backups/meu.grao')
    expect((await f.call('backup.export')).ok).toBe(false)
    f.dialogs('{{OUT}}/grao-backup-2026-12-08.grao')
    expect((await f.call('backup.export')).ok).toBe(true)
    f.exists('{{OUT}}/grao-backup-2026-12-08.grao')
    f.dialogs('{{OUT}}/pasta-que-nao-existe/grao-backup-2026-12-08.grao') // não dá para gravar: a frase de salvar
    expect((await f.call('backup.export')).ok).toBe(false)
    f.dialogs('{{OUT}}/grao-backup-2026-12-08.grao') // por cima de um exportado: o diálogo já perguntou
    expect((await f.call('backup.export')).ok).toBe(true)
    f.dialogs(null)
    expect(await f.call('backup.exportCsv')).toBeNull()
    f.dialogs('{{OUT}}/grao-lancamentos-2026-12-08.csv')
    expect((await f.call('backup.exportCsv')).ok).toBe(true)
    f.dialogs('{{DATA}}/lancamentos.csv')
    await f.call('backup.exportCsv')
    f.list('{{OUT}}')

    // Escolher cada tipo de arquivo.
    for (const name of ['texto.grao', 'outro-sqlite.grao', 'v3-do-futuro.grao', 'cortado.grao', 'v1-com-etiquetas.grao', 'inteiro-gigante.grao', 'valor-em-texto.grao', 'v2-rico.grao']) {
      f.copy(`{{FILES}}/named/${name}`, `{{OUT}}/${name}`)
    }
    f.dialogs(null, null)
    expect(await f.call('backup.pick')).toBeNull()
    for (const name of ['texto.grao', 'outro-sqlite.grao', 'v3-do-futuro.grao', 'cortado.grao', 'v1-com-etiquetas.grao']) {
      f.dialogs(null, `{{OUT}}/${name}`)
      await f.call('backup.pick')
    }
    f.dialogs(null, '{{DATA}}/grao.db')
    expect((await f.call('backup.pick')).result).toEqual({ ok: false, reason: 'banco-atual' })
    expect((await f.call('backup.import', f.path('{{DATA}}/grao.db'))).codes).toEqual(['banco-atual'])
    f.dialogs(null, '{{OUT}}/nao-existe.grao')
    await f.call('backup.pick')

    // Importar: caminho que não é o escolhido, recusa, dados ilegíveis (com o complemento) e sucesso com recarga.
    f.dialogs(null, '{{OUT}}/outro-sqlite.grao')
    await f.call('backup.pick')
    expect((await f.call('backup.import', f.path('{{OUT}}/v1-com-etiquetas.grao'))).ok).toBe(false)
    f.dialogs(null, '{{OUT}}/outro-sqlite.grao')
    await f.call('backup.pick')
    expect((await f.call('backup.import', f.path('{{OUT}}/outro-sqlite.grao'))).codes).toEqual(['nao-e-grao'])
    expect((await f.call('backup.import', f.path('{{OUT}}/outro-sqlite.grao'))).ok).toBe(false) // o escolhido é esquecido depois de usado
    f.dialogs(null, '{{OUT}}/inteiro-gigante.grao')
    await f.call('backup.pick')
    await f.call('backup.import', f.path('{{OUT}}/inteiro-gigante.grao'))
    f.dialogs(null, '{{OUT}}/valor-em-texto.grao')
    await f.call('backup.pick')
    const unreadable = await f.call('backup.import', f.path('{{OUT}}/valor-em-texto.grao'))
    expect(unreadable.codes).toEqual(['dados-ilegiveis'])
    expect(unreadable.error).toMatch(/Os dados que estão em uso continuam abrindo\.$/)
    f.dialogs(null, '{{OUT}}/v1-com-etiquetas.grao')
    await f.call('backup.pick')
    expect((await f.call('backup.import', f.path('{{OUT}}/v1-com-etiquetas.grao'))).ok).toBe(true)
    await f.call('accounts.list')
    await f.call('backup.otherCopies')
    f.list('{{DATA}}/backups')
    f.dialogs(null, '{{OUT}}/grao-backup-2026-12-08.grao')
    await f.call('backup.pick')
    f.at('2026-12-08T12:00:01')
    expect((await f.call('backup.import', f.path('{{OUT}}/grao-backup-2026-12-08.grao'))).ok).toBe(true)
    f.list('{{DATA}}/backups')

    // Dia seguinte: a cópia automática da abertura; restaurar uma cópia da lista (e recusar uma de fora).
    f.at('2026-12-09T08:00:00')
    await f.restart()
    const autos = await f.call('backup.listAuto')
    await f.call('backup.otherCopies')
    expect((await f.call('backup.restoreAuto', f.path('{{OUT}}/v2-rico.grao'))).ok).toBe(false)
    expect((await f.call('backup.restoreAuto', 5)).ok).toBe(false)
    expect((await f.call('backup.restoreAuto', autos[0].path)).ok).toBe(true)
    await f.call('backup.listAuto')

    // Canais da recuperação com o banco aberto: a frase de que os dados já estão abertos.
    await f.call('recovery.status')
    await f.call('recovery.retry')
    await f.call('recovery.restore', autos[0].path)
    await f.call('recovery.pick')
    await f.call('recovery.import', f.path('{{OUT}}/v2-rico.grao'))
    await f.call('recovery.startFresh')
    await f.call('recovery.openFolder')
    f.finish()
  })

  test('backup-recuperacao', async () => {
    const f = new Flow('backup-recuperacao')
    f.at('2026-12-06')
    await f.start()
    await seed(f, 3)
    f.at('2026-12-07')
    await f.restart() // cópia automática do dia 7
    await f.call('transactions.remove', 1)
    f.at('2026-12-08')
    await f.restart() // e a do dia 8
    f.stop()
    f.write('{{DATA}}/grao.db', 'isto não é um banco de dados')
    await f.start()
    const status = await f.call('recovery.status')
    expect(status.reason).toBe('corrompido')

    // Com o banco fora do ar, todo canal de dados recusa (manutenção); os de backup que não usam o banco respondem.
    for (const [channel, ...args] of DATA_CALLS) await f.call(channel, ...args)
    f.dialogs('{{OUT}}/durante.grao')
    await f.call('backup.export')
    f.dialogs('{{OUT}}/durante.csv')
    await f.call('backup.exportCsv')
    await f.call('backup.listAuto')
    await f.call('backup.otherCopies')
    await f.call('backup.folder')
    await f.call('backup.import', f.path('{{OUT}}/durante.grao'))
    await f.call('recovery.retry')
    expect((await f.call('recovery.startFresh')).ok).toBe(false) // há cópia que dá para usar
    expect((await f.call('recovery.restore', f.path('{{OUT}}/durante.grao'))).ok).toBe(false)
    expect((await f.call('recovery.restore', status.copies[1].path)).ok).toBe(true)
    await f.call('recovery.status')
    await f.call('accounts.list')
    await f.call('transactions.list', {})
    await f.call('backup.otherCopies')
    f.list('{{DATA}}')

    // De novo estragado: escolher um backup e importar pela tela de recuperação.
    f.stop()
    f.write('{{DATA}}/grao.db', 'SQLite format 3\u0000 estragado')
    f.copy('{{FILES}}/named/v2-rico.grao', '{{OUT}}/v2-rico.grao')
    f.at('2026-12-08T13:00:00')
    await f.start()
    await f.call('recovery.status')
    f.dialogs(null, null)
    expect(await f.call('recovery.pick')).toBeNull()
    f.dialogs(null, '{{OUT}}/v2-rico.grao')
    await f.call('recovery.pick')
    expect((await f.call('recovery.import', f.path('{{OUT}}/outro.grao'))).ok).toBe(false)
    f.dialogs(null, '{{OUT}}/v2-rico.grao')
    await f.call('recovery.pick')
    expect((await f.call('recovery.import', f.path('{{OUT}}/v2-rico.grao'))).ok).toBe(true)
    await f.call('recovery.status')
    await f.call('cards.list')
    await f.call('backup.otherCopies')
    f.list('{{DATA}}')

    // O arquivo sumiu, com cópias guardadas: ausente, nada é criado; restaurar a mais recente.
    f.stop()
    f.remove('{{DATA}}/grao.db')
    f.remove('{{DATA}}/grao.db-wal')
    f.remove('{{DATA}}/grao.db-shm')
    await f.start()
    const gone = await f.call('recovery.status')
    expect(gone.reason).toBe('ausente')
    f.exists('{{DATA}}/grao.db')
    expect((await f.call('recovery.startFresh')).ok).toBe(false)
    await f.call('recovery.restore', gone.copies[0].path)
    await f.call('recovery.status')
    f.finish()
  })

  test('backup-caminho-longo', async () => {
    const f = new Flow('backup-caminho-longo')
    await f.start()
    await seed(f)
    // Planilha num destino com mais de 260 caracteres (três pastas de 100 caracteres dentro de {{OUT}}).
    const long = `{{OUT}}/${['a', 'b', 'c'].map((c) => c.repeat(100)).join('/')}`
    f.copy('{{FILES}}/csv/textos.csv', `${long}/marcador.csv`)
    f.at('2026-12-08T12:10:00')
    f.dialogs(`${long}/grao-planilha.csv`)
    await f.call('backup.exportCsv')
    f.list(long)
    f.finish()
  })

  test('backup-comecar-do-zero', async () => {
    const f = new Flow('backup-comecar-do-zero')
    await f.start() // primeira abertura: banco novo, sem cópia (vazio)
    await f.call('backup.listAuto')
    f.stop()
    f.write('{{DATA}}/grao.db', 'lixo')
    await f.start()
    const status = await f.call('recovery.status')
    expect(status.copies).toEqual([])
    expect((await f.call('recovery.startFresh')).ok).toBe(true)
    await f.call('recovery.status')
    await f.call('categories.list')
    await f.call('backup.otherCopies')
    f.list('{{DATA}}')
    // Sumiu de novo: o arquivo guardado de lado não abre, então não é cópia; começar do zero vale.
    f.stop()
    f.remove('{{DATA}}/grao.db')
    f.remove('{{DATA}}/grao.db-wal')
    f.remove('{{DATA}}/grao.db-shm')
    f.at('2026-12-08T12:30:00')
    await f.start()
    expect((await f.call('recovery.status')).reason).toBe('ausente')
    expect((await f.call('recovery.startFresh')).ok).toBe(true)
    await f.call('backup.otherCopies')
    f.list('{{DATA}}')
    f.finish()
  })

  test('backup-arquivo-alheio-e-forma-errada', async () => {
    const f = new Flow('backup-arquivo-alheio-e-forma-errada')
    // Um SQLite de outro programa no lugar do banco: recuperação, sem mexer nele.
    f.copy('{{FILES}}/named/outro-sqlite.grao', '{{DATA}}/grao.db')
    await f.start()
    const foreign = await f.call('recovery.status')
    expect(foreign.detail).toBe('O arquivo de dados não é um banco do Grão.')
    await f.call('recovery.retry')
    f.list('{{DATA}}')
    // Com o carimbo do Grão e outra forma (uma tabela a mais).
    f.stop()
    f.copy('{{FILES}}/named/forma-errada.grao', '{{DATA}}/grao.db')
    await f.start()
    const shape = await f.call('recovery.status')
    expect(shape.reason).toBe('corrompido')
    expect(shape.detail).toMatch(/não a forma dos dados/)
    // Sem cópia que dê para usar: começar do zero guarda o arquivo de lado e abre um banco novo.
    expect((await f.call('recovery.startFresh')).ok).toBe(true)
    await f.call('recovery.status')
    f.list('{{DATA}}')
    f.finish()
  })

  test('backup-migracao-e-pasta-0.2', async () => {
    const f = new Flow('backup-migracao-e-pasta-0.2')
    // Banco v1 cuja migração falha: a cópia de antes de migrar fica, e a recuperação diz o motivo.
    f.copy('{{FILES}}/named/v1-fk-quebrada.grao', '{{DATA}}/grao.db')
    await f.start()
    const failed = await f.call('recovery.status')
    expect(failed.reason).toBe('migracao')
    f.list('{{DATA}}/backups')
    await f.call('recovery.retry') // de novo: a cópia igual não se repete
    f.list('{{DATA}}/backups')
    expect((await f.call('recovery.startFresh')).ok).toBe(false)
    await f.call('recovery.restore', failed.copies[0].path)
    await f.call('recovery.status')
    // Banco de uma versão mais nova: nada muda nele.
    f.stop()
    f.copy('{{FILES}}/named/v3-do-futuro.grao', '{{DATA}}/grao.db')
    await f.start()
    expect((await f.call('recovery.status')).newerVersion).toBe(true)
    await f.call('recovery.startFresh')
    // A pasta de dados como o 0.2 deixa (banco com -wal pendente e a cópia automática da véspera): abre igual.
    f.stop()
    for (const name of ['grao.db', 'grao.db-wal', 'grao.db-shm', 'backups/auto-2026-12-07.db']) {
      f.copy(`{{FILES}}/datadir-0.2/${name}`, `{{DATA}}/${name}`)
    }
    await f.start()
    await f.call('recovery.status')
    await f.call('accounts.list')
    await f.call('backup.listAuto')
    f.list('{{DATA}}/backups')
    f.finish()
  })
})

describe('casca', () => {
  test('casca-titlebar', () => {
    // O canal `grao:window.titleBar` de registerIpc (ipc.ts:483): guarda e `plain`; a janela é falsa.
    const calls: unknown[] = []
    const win = { isDestroyed: () => false, setTitleBarOverlay: (o: unknown) => calls.push(o) }
    const steps: Step[] = []
    for (const state of ['normal', 'scrim', 'scrim-reduced', 'x', 5, null, 'NORMAL']) {
      const step: Step = { op: 'call', channel: 'grao:window.titleBar', args: [state], now: '2026-12-08T12:00:00' }
      try {
        applyTitleBar(win as never, guard.titleBarState(state), 'win32')
        step.result = null
      } catch (e) {
        if (!(e instanceof guard.GuardError)) throw e
        step.threw = e.message
      }
      steps.push(step)
    }
    expect(calls).toHaveLength(3)
    writeText(join(OUT, 'transcripts', 'casca-titlebar.json'), formatTranscript({ name: 'casca-titlebar', source: 'casca', steps }))
  })
})
