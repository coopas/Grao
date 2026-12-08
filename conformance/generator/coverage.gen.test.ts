// Roda por último no `npm run fixtures` (projeto `record-coverage`, sem os embrulhos): junta os pedaços que
// cada arquivo gravou (vetores dourados e manifesto dos arquivos), grava conformance/coverage.json e confere
// que todo canal, todo código de erro e toda função exportada das regras têm fixture.
import { beforeAll, describe, expect, test } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { formatLines, OUT, PARTS, readJson, ROOT, writeJson, writeText } from './canon'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import type { DataHost } from '../../src/main/data-host'
import { openDb } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import type { ManifestEntry, Vector } from './record'
import * as balances from '../../src/core/balances'
import * as cards from '../../src/core/cards'
import * as cycle from '../../src/core/cycle'
import * as installments from '../../src/core/installments'
import * as recurrence from '../../src/core/recurrence'
import * as summary from '../../src/core/summary'
import * as dates from '../../src/shared/dates'
import * as validate from '../../src/shared/validate'
import * as backup from '../../src/shared/backup'

interface Coverage {
  channels: Record<string, { ok: number; fail: number }>
  codes: Record<string, number>
  goldenFns: Record<string, number>
}

const sorted = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : [])
let coverage: Coverage
let manifest: ManifestEntry[]

/** Junta os vetores (o primeiro de cada `fn` + `args`, na ordem dos arquivos de teste) num arquivo por módulo. */
function mergeGolden(): Record<string, number> {
  const seen = new Set<string>()
  const byModule = new Map<string, Vector[]>()
  for (const name of sorted(join(PARTS, 'golden'))) {
    for (const v of readJson<Vector[]>(join(PARTS, 'golden', name))) {
      const key = JSON.stringify([v.fn, v.args])
      if (seen.has(key)) continue
      seen.add(key)
      const module = v.fn.split('.')[0]
      byModule.set(module, [...(byModule.get(module) ?? []), v])
    }
  }
  const counts: Record<string, number> = {}
  for (const module of [...byModule.keys()].sort()) {
    const list = byModule.get(module)!
    writeText(join(OUT, 'golden', `${module}.json`), formatLines(list))
    for (const v of list) counts[v.fn] = (counts[v.fn] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** Uma entrada por arquivo (a primeira gravada), em ordem de nome. */
function mergeManifest(): ManifestEntry[] {
  const byFile = new Map<string, ManifestEntry>()
  for (const name of sorted(join(PARTS, 'manifest'))) {
    for (const e of readJson<ManifestEntry[]>(join(PARTS, 'manifest', name))) if (!byFile.has(e.file)) byFile.set(e.file, e)
  }
  const list = [...byFile.values()].sort((a, b) => (a.file < b.file ? -1 : 1))
  writeJson(join(OUT, 'files', 'manifest.json'), list)
  return list
}

const isEnvelope = (r: unknown): r is { ok: boolean; codes?: string[] } =>
  typeof r === 'object' && r !== null && !Array.isArray(r) && typeof (r as { ok?: unknown }).ok === 'boolean'

function countTranscripts(): Pick<Coverage, 'channels' | 'codes'> {
  const channels: Coverage['channels'] = {}
  const codes: Coverage['codes'] = {}
  for (const name of sorted(join(OUT, 'transcripts'))) {
    const t = readJson<{ steps: { op: string; channel?: string; result?: unknown; threw?: string }[] }>(join(OUT, 'transcripts', name))
    for (const s of t.steps) {
      if (s.op !== 'call' || !s.channel) continue
      const c = (channels[s.channel] ??= { ok: 0, fail: 0 })
      const failed = s.threw !== undefined || (isEnvelope(s.result) && !s.result.ok)
      if (failed) c.fail++
      else c.ok++
      if (isEnvelope(s.result) && !s.result.ok) for (const code of s.result.codes ?? []) codes[code] = (codes[code] ?? 0) + 1
    }
  }
  const sortKeys = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
  return { channels: sortKeys(channels), codes: sortKeys(codes) }
}

beforeAll(() => {
  const goldenFns = mergeGolden()
  manifest = mergeManifest()
  coverage = { ...countTranscripts(), goldenFns }
  writeJson(join(OUT, 'coverage.json'), coverage)
})

/** Os 63 canais da ponte. */
function allChannels(): string[] {
  const db = openDb(':memory:')
  migrate(db)
  const host = {} as DataHost
  const ui = {} as BackupUi
  const list = [...Object.keys(buildHandlers(() => db)), ...Object.keys(buildBackupHandlers(host, ui)), 'grao:window.titleBar']
  db.close()
  return list
}

/** Canais que não têm como recusar (nem com o banco em manutenção: não usam o banco). */
const NEVER_FAIL = new Set([
  'grao:backup.pick', 'grao:backup.listAuto', 'grao:backup.otherCopies', 'grao:backup.folder', 'grao:backup.openFolder',
  'grao:recovery.status', 'grao:recovery.openFolder'
])

describe('cobertura das fixtures', () => {
  test('todo canal tem pelo menos um ok e, onde existe recusa, uma falha', () => {
    const channels = allChannels()
    expect(channels).toHaveLength(63)
    for (const c of channels) expect(coverage.channels[c]?.ok ?? 0, c).toBeGreaterThan(0)
    for (const c of channels.filter((x) => !NEVER_FAIL.has(x))) expect(coverage.channels[c]?.fail ?? 0, c).toBeGreaterThan(0)
    expect(Object.keys(coverage.channels).sort()).toEqual([...channels].sort())
  })

  test('todo código de CODE_TEXT aparece em alguma falha gravada', () => {
    // As chaves de CODE_TEXT (ipc.ts:43-55), lidas do fonte: a constante não é exportada.
    const source = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'ipc.ts'), 'utf8')
    const block = /const CODE_TEXT: Record<string, string> = \{([\s\S]*?)\n\}/.exec(source)![1]
    const keys = [...block.matchAll(/(?:^|[\s,{])'?([a-z-]+)'?:\s*'/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(20)
    const EXCEPTIONS: Record<string, string> = {
      tipo: 'a guarda (oneOf em accountInput, accountPatch e categoryInput) recusa tipo de conta ou categoria fora da lista antes da validação; o código só aparece nos vetores de validateAccount',
      arquivado: 'a guarda de cardPatch (bool) recusa "arquivado" que não é booleano antes de updateCard'
    }
    for (const code of keys) {
      if (EXCEPTIONS[code]) continue
      expect(coverage.codes[code] ?? 0, code).toBeGreaterThan(0)
    }
    expect(Object.keys(EXCEPTIONS).every((k) => keys.includes(k))).toBe(true)
  })

  test('todo motivo de recusa de backup aparece nos arquivos ou nos fluxos', () => {
    const reasons = Object.keys(backup.REFUSAL_TEXT)
    const fromFiles = new Set(manifest.flatMap((e) => (e.import.ok ? [] : e.import.codes ?? [])))
    for (const r of reasons) expect(fromFiles.has(r) || (coverage.codes[r] ?? 0) > 0, r).toBe(true)
    for (const r of reasons.filter((x) => x !== 'banco-atual')) {
      expect(manifest.some((e) => !e.import.ok && e.import.codes?.includes(r)), r).toBe(true)
    }
  })

  test('todo texto que o back-end envia (DETAIL, recusas, frases dos canais) aparece em alguma fixture', () => {
    // Todo texto gravado: resultados, rejeições e o manifesto (strings já decodificadas do JSON).
    const seen: string[] = []
    const collect = (x: unknown): void => {
      if (typeof x === 'string') seen.push(x)
      else if (Array.isArray(x)) x.forEach(collect)
      else if (x && typeof x === 'object') Object.values(x).forEach(collect)
    }
    for (const name of sorted(join(OUT, 'transcripts'))) {
      for (const s of readJson<{ steps: Record<string, unknown>[] }>(join(OUT, 'transcripts', name)).steps) {
        if (s.op === 'call') collect([s.result, s.threw])
      }
    }
    collect(manifest.map((e) => e.import))
    const corpus = seen.join('\n')
    const messages = readJson<Record<string, unknown>>(join(OUT, 'golden', 'messages.json'))
    const texts = new Map<string, string>()
    for (const [group, value] of Object.entries(messages)) {
      if (group === 'COPY_KIND_TEXT') continue // rótulos da tela (o renderizador escreve), nunca vêm de um canal
      if (typeof value === 'string') texts.set(group, value)
      else for (const [k, v] of Object.entries(value as Record<string, string>)) texts.set(`${group}.${k}`, v)
    }
    // As frases que não são exportadas (ipc.ts, import.ts, recover.ts, rebuild.ts, recurrences.ts, ipc-guards.ts,
    // errors.ts): o pedaço fixo de cada uma (as de molde, até a parte que varia).
    const ipcSource = readFileSync(join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8')
    for (const m of ipcSource.matchAll(/^const ([A-Z_]+) =\s*'([^']+)'/gm)) texts.set(`ipc.${m[1]}`, m[2])
    for (const group of ['REPEAT_TEXT', 'SETTLE_TEXT']) {
      const block = new RegExp(`const ${group}: Record<string, string> = (\\{[\\s\\S]*?\\n\\})`).exec(ipcSource)![1]
      for (const [k, v] of Object.entries(new Function(`return ${block}`)() as Record<string, string>)) texts.set(`ipc.${group}.${k}`, v)
    }
    const FRAGMENTS: Record<string, string> = {
      'ipc.failure.valor-data': 'O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de ',
      'ipc.failure.valor-data+valor': ' E o valor precisa ser maior que zero.',
      'ipc.failure.validacao': 'Confira os dados: ',
      'ipc.failure.categoria-em-uso': 'Esta categoria tem ',
      'ipc.failure.etiqueta-existe': 'Já existe a etiqueta “',
      'ipc.failure.nao-encontrado': 'Esse item já não existe.',
      'ipc.failure.destino': 'Escolha outra categoria de destino: ',
      'ipc.inRecovery': 'Os dados já estão abertos. Para voltar uma cópia, use Configurações › Backup.',
      'ipc.startFresh': 'Começar do zero só vale quando o arquivo de dados está danificado ou sumiu e não há cópia que dê para usar.',
      'ipc.notWhileLocked': 'O arquivo de dados está em uso agora; ',
      'ipc.importOpen.complemento': ' Os dados que estão em uso continuam abrindo.',
      'ipc.atRiskDetail.importacao': 'A troca dos dados não terminou e o arquivo de dados ficou estragado.',
      'ipc.atRiskDetail.recuperacao': 'A troca não terminou e o arquivo de dados não voltou para o lugar.',
      'ipc.registerIpc.origem': 'Origem não autorizada.',
      'guardas.bad': 'Dados inválidos: ',
      'guardas.desfazer-grande': 'Esta exclusão mexeu em mais de 5.000 lançamentos',
      'recurrences.encerrada': 'Esta conta fixa já foi encerrada nessa data',
      'import.copia-de-seguranca': 'Não foi possível guardar uma cópia de segurança dos dados atuais antes de importar',
      'import.migracao': 'Não foi possível atualizar este backup para esta versão do Grão.',
      'import.preparo': 'Não foi possível preparar este backup para entrar no lugar dos dados',
      'import.desfeito': 'A troca dos dados não terminou e o Grão voltou os seus dados ao estado anterior.',
      'import.dados-em-risco': 'A troca dos dados não terminou e o Grão não conseguiu voltar sozinho ao estado anterior.',
      'rebuild.dados-ilegiveis': 'Este backup tem dados que o Grão não consegue ler (',
      'recover.desfeito': 'A cópia não pôde ser colocada no lugar. O arquivo de dados ficou como estava.'
    }
    for (const [k, v] of Object.entries(FRAGMENTS)) texts.set(k, v)
    // Só com falha injetada (disco cheio, sem permissão, arquivo travado por outro programa, troca que quebra no
    // meio) ou fora dos canais de dados: as Tarefas 12 e 13 cobrem com os próprios pontos de falha.
    const INJECTION_ONLY: Record<string, string> = {
      'import.copia-de-seguranca': 'copia-de-seguranca: a cópia de segurança falha (disco cheio)',
      'import.desfeito': 'desfeito: a troca falha depois de começar',
      'recover.desfeito': 'desfeito: a recuperação falha ao pôr a cópia no lugar',
      'import.dados-em-risco': 'dados-em-risco: nem a volta da cópia dá certo',
      'ipc.atRiskDetail.importacao': 'dados-em-risco: a frase da recuperação depois de uma troca que estragou o arquivo',
      'ipc.atRiskDetail.recuperacao': 'dados-em-risco: idem, na recuperação',
      'DETAIL.inaccessible': 'inacessivel: arquivo travado por outro programa',
      'ipc.notWhileLocked': 'inacessivel: as trocas recusadas com o arquivo travado',
      'DETAIL.readOnly': 'pasta sem permissão de gravação',
      'DETAIL.diskFull': 'disco cheio',
      'DETAIL.noSafetyCopy': 'a cópia de antes de migrar falha (disco cheio)',
      UNEXPECTED_DETAIL: 'erro: falha que ninguém previu na abertura',
      GENERIC_ERROR: 'erro inesperado num canal (falha de disco simulada nas suítes; essas chamadas não viram passo)',
      'ipc.STILL_FAILING': 'a cópia entra no lugar e mesmo assim o banco não abre: só com falha injetada depois da troca',
      'ipc.REPLACE_UNKNOWN': 'erro sem diagnóstico durante uma troca (as causas conhecidas têm frase própria)',
      'import.preparo': 'o backup passa na inspeção e falha ao ser copiado (disco cheio, leitura interrompida)'
    }
    // Textos da casca (src/main/index.ts; os testes da casca cobrem): nenhum canal os envia, nem com falha injetada.
    const SHELL_ONLY: Record<string, string> = {
      'ipc.registerIpc.origem': 'origem da chamada recusada pela casca (rótulo da janela ou URL da página), antes de qualquer canal'
    }
    // Textos que nenhum caminho dos canais alcança (motivo de cada um); valem os vetores e messages.json.
    const UNREACHABLE: Record<string, string> = {
      'CODE_TEXT.tipo': 'a guarda (oneOf) recusa tipo de conta ou de categoria fora da lista antes da validação',
      'CODE_TEXT.arquivado': 'a guarda de cardPatch (bool) recusa antes de updateCard',
      'CODE_TEXT.valor-data': 'valor-data sempre chega como AmountDateError, que tem frase própria (ipc.failure.valor-data)'
    }
    const unseen = [...texts].filter(([k, v]) => !INJECTION_ONLY[k] && !SHELL_ONLY[k] && !UNREACHABLE[k] && !corpus.includes(v)).map(([k]) => k)
    expect(unseen).toEqual([])
    expect([...Object.keys(INJECTION_ONLY), ...Object.keys(SHELL_ONLY), ...Object.keys(UNREACHABLE)].filter((k) => !texts.has(k))).toEqual([])
    expect(texts.size).toBeGreaterThan(75)
  })

  test('as fixtures cabem no limite combinado (26 MB no disco; ~1 MB no pacote do Git)', () => {
    // O teto é uma guarda contra crescimento sem freio, não um orçamento. Conta tudo o que está em conformance/,
    // inclusive o que não veio do gerador: um arquivo de passagem de outro processo (um anexo `-journal`/`-shm` de
    // quem abriu uma fixture, um temporário) também entra, e a mensagem de falha o mostra.
    let total = 0
    const files: { path: string; bytes: number }[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else {
          const bytes = Math.ceil(statSync(p).size / 4096) * 4096 // em blocos, como o `du`
          total += bytes
          files.push({ path: relative(OUT, p).split(sep).join('/'), bytes })
        }
      }
    }
    walk(OUT)
    // Os anexos versionados são só os de `files/datadir-0.2/` e os `-wal` do manifesto.
    const sidecars = new Set(manifest.flatMap((e) => e.sidecars.map((s) => `files/${s}`)))
    const odd = files.filter((f) => /(-journal|-shm|-wal|\.tmp|temp-[^/]*)$/i.test(f.path) &&
      !f.path.startsWith('files/datadir-0.2/') && !sidecars.has(f.path)).map((f) => f.path)
    const biggest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 5).map((f) => `${f.path} ${f.bytes}`)
    expect(total, `${files.length} arquivos; de passagem? ${JSON.stringify(odd)}; maiores: ${biggest.join(', ')}`).toBeLessThan(26 * 1024 * 1024)
  })

  test('toda função exportada de src/core e de shared/dates, validate e backup tem vetor dourado', () => {
    const modules: Record<string, Record<string, unknown>> = { balances, cards, cycle, installments, recurrence, summary, dates, validate, backup }
    // Recebem ou devolvem Date (o relógio do computador): não há vetor que o Rust leia.
    const EXCEPTIONS = new Set(['dates.todayLocal', 'dates.yesterdayLocal', 'dates.localDate'])
    const isClass = (f: unknown) => /^class[\s{]/.test(Function.prototype.toString.call(f))
    const fns = Object.entries(modules).flatMap(([m, exports]) =>
      Object.entries(exports).filter(([, f]) => typeof f === 'function' && !isClass(f)).map(([name]) => `${m}.${name}`))
    for (const fn of fns) {
      if (EXCEPTIONS.has(fn)) continue
      expect(coverage.goldenFns[fn] ?? 0, fn).toBeGreaterThan(0)
    }
    for (const fn of EXCEPTIONS) expect(coverage.goldenFns[fn], fn).toBeUndefined()
  })
})
