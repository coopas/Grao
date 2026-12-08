// A fumaça: constrói o app em depuração e o roda numa janela que nunca aparece, com pastas
// descartáveis numa pasta própria (os.tmpdir()/grao-smoke-*: duas fumaças ao mesmo tempo não se cruzam). O roteiro
// que roda na página é src-tauri/smoke/smoke.js; a conferência do fim, src-tauri/src/shell/smoke.rs.
// Sai com o código do app: 0 só com a fumaça verde (os 15 passos presentes e ok, e a saída do app refez a cópia do
// dia e fechou o banco); 1 um passo falhou; 2 o vigia do app encerrou por tempo; 3 variáveis ou pasta recusadas; 4 se
// um processo do app sobrou depois da saída; 5 se a pasta descartável não pôde ser apagada. Em todos os casos a pasta
// é apagada. Se a data mudar no meio (meia-noite), roda de novo uma vez, e só nesse caso. Nunca abre uma janela à
// vista.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// O WebView2 carrega e roda a página com a janela escondida (conferido no Windows): `offscreen` só se isso mudar.
// No Linux e no macOS a fumaça nunca rodou: não se sabe se o WebView do sistema roda a página numa janela escondida.
const windowMode = process.env.GRAO_SMOKE_WINDOW ?? 'hidden'
// Acima do vigia do app (120 s + 15 s para sair à força): só vale se o próprio app travar de vez.
const KILL_AFTER_MS = 180_000
/** Os passos do roteiro, em ordem; o último é a conferência do Rust. */
const STEPS = [
  'pagina', 'recuperacao', 'casca', 'conta', 'cartao', 'compra', 'conta-fixa', 'conta-prazo', 'fatura', 'exportar', 'apagar', 'importar',
  'depois', 'tela', 'smoke_done'
]
/** O começo da falha de um dia que virou no meio da fumaça (`DAY_CHANGED` do smoke.js e do smoke.rs). */
const DAY_CHANGED = 'a data mudou durante a fumaça: rode de novo'

/** A rodada em andamento (para o Ctrl+C e um erro do script não deixarem o app nem a pasta para trás). */
let running = null

/**
 * Mata o app e tudo o que ele abriu (os processos do WebView), só pelo PID que esta fumaça criou. Fora do Windows o
 * app nasce num grupo de processos próprio (`detached`), e o grupo inteiro recebe o sinal.
 */
function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // o grupo já acabou
  }
}

/** Apaga a pasta descartável (o WebView2 pode segurar arquivos por um instante depois de sair). Devolve se sumiu. */
function cleanup(tmp) {
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.error(`fumaça: não deu para apagar ${tmp}: ${error.message}`)
  }
  return !existsSync(tmp)
}

/** Os 15 passos, nesta ordem e todos ok; senão, o que faltou ou falhou. */
function stepsProblem(steps) {
  if (!Array.isArray(steps)) return 'sem passos no resultado'
  const failed = steps.find((s) => s.ok !== true)
  if (failed) return `o passo "${failed.name}" falhou: ${failed.error ?? '(sem mensagem)'}`
  const names = steps.map((s) => s.name)
  if (JSON.stringify(names) !== JSON.stringify(STEPS)) return `passos ${JSON.stringify(names)}; esperado ${JSON.stringify(STEPS)}`
  return null
}

/** Por onde o roteiro andou (contado pelo Rust): o que um tempo esgotado precisa para dizer onde parou. */
function diagnosis(progress) {
  if (!progress) return null
  const loads = (progress.cargas ?? []).map((c) => `${c.carga}:${c.eval}`).join(', ') || 'nenhuma'
  return [
    `cargas (eval) [${loads}]`,
    `roteiro rodou nas cargas [${(progress.roteiroRodouNasCargas ?? []).join(', ')}]`,
    `último passo começado ${JSON.stringify(progress.ultimoPassoComecado ?? null)}`,
    `feitos [${(progress.passosFeitos ?? []).join(', ')}]`,
    `smoke_done recebido: ${progress.smokeDoneRecebido ? 'sim' : 'não'}`,
    `conferência: ${progress.conferencia}`
  ].join('; ')
}

/**
 * A saída do app (`RunEvent::Exit`) refez a cópia do dia (o Rust apagou a da reabertura depois de conferi-la) e
 * fechou o banco: `backups/auto-<hoje>.db` voltou, é um banco do Grão com os lançamentos da conferência, e o
 * `grao.db-wal` não ficou com dados. `null` se está tudo certo.
 */
function exitProblem(userData, parsed) {
  const copy = join(userData, 'backups', `auto-${parsed.today}.db`)
  if (!existsSync(copy)) return `a saída do app não refez a cópia do dia (${copy})`
  const bytes = readFileSync(copy)
  if (bytes.length < 100 || bytes.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') return `a cópia da saída não é um banco SQLite (${bytes.length} bytes)`
  if (bytes.readUInt32BE(68) !== 0x4752414f) return 'a cópia da saída não tem o application_id do Grão'
  const expected = parsed.steps.find((s) => s.name === 'smoke_done')?.detail?.transactions?.length
  let count
  const db = new DatabaseSync(copy, { readOnly: true })
  try {
    count = db.prepare('SELECT count(*) AS n FROM transactions').get().n
  } finally {
    db.close()
  }
  if (count !== expected) return `a cópia da saída tem ${count} lançamentos, esperado ${expected}`
  const wal = join(userData, 'grao.db-wal')
  if (existsSync(wal) && statSync(wal).size > 0) return `grao.db-wal ficou com ${statSync(wal).size} bytes: o banco não foi fechado na saída`
  return null
}

/**
 * Os processos que o app abriu e que ainda estão vivos: no Windows, pela árvore a partir do PID que esta fumaça criou;
 * fora dele, os do grupo de processos do app (o PID dele é o número do grupo). `{ ProcessId, Name }`.
 */
function leftovers(rootPid, started) {
  if (process.platform !== 'win32') {
    const query = spawnSync('ps', ['-A', '-o', 'pid=,pgid=,comm='], { encoding: 'utf8' })
    if (query.status !== 0) {
      console.error(`fumaça: não deu para listar os processos: ${query.stderr ?? query.error?.message}`)
      return []
    }
    return query.stdout
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
      .filter((m) => m && Number(m[2]) === rootPid)
      .map((m) => ({ ProcessId: Number(m[1]), Name: m[3] }))
  }
  const query = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n='Created';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress"
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
  )
  if (query.status !== 0) {
    console.error(`fumaça: não deu para listar os processos: ${query.stderr}`)
    return []
  }
  // Só conta quem nasceu depois do início (um PID reaproveitado por outro programa não entra) e só
  // `grao.exe`/`msedgewebview2.exe`: o navegador do dono também usa o WebView2.
  const all = JSON.parse(query.stdout)
  const since = started - 2000
  const found = []
  const parents = [rootPid]
  while (parents.length > 0) {
    const parent = parents.pop()
    for (const p of all) {
      if (p.ParentProcessId !== parent || Date.parse(p.Created) < since || found.some((f) => f.ProcessId === p.ProcessId)) continue
      found.push(p)
      parents.push(p.ProcessId)
    }
  }
  const self = all.find((p) => p.ProcessId === rootPid && Date.parse(p.Created) >= since)
  return [...(self ? [self] : []), ...found].filter((p) => /^(grao|msedgewebview2).exe$/i.test(p.Name))
}

/** Espera os processos do app sumirem (até 10 s); os que sobrarem são encerrados e a fumaça reprova. */
async function noLeftovers(rootPid, started) {
  for (let i = 0; i < 20; i++) {
    if (leftovers(rootPid, started).length === 0) return true
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const alive = leftovers(rootPid, started)
  if (process.platform !== 'win32') killTree(rootPid)
  else for (const p of alive) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  if (alive.length > 0) console.error(`fumaça: processos do app ainda vivos depois de sair: ${alive.map((p) => `${p.Name} ${p.ProcessId}`).join(', ')}`)
  return alive.length === 0
}

/** Uma rodada, numa pasta descartável nova: `{ code, lines, dayChanged }` (as linhas a mostrar, a última é o veredito). */
async function runOnce(exe) {
  const tmp = mkdtempSync(join(tmpdir(), 'grao-smoke-'))
  const userData = join(tmp, 'dados')
  const outDir = join(tmp, 'saida')
  const resultFile = join(tmp, 'resultado.json')
  mkdirSync(userData)
  mkdirSync(outDir)

  const started = Date.now()
  const app = spawn(exe, [], {
    cwd: root,
    env: { ...process.env, GRAO_SMOKE: resultFile, GRAO_SMOKE_OUT: outDir, GRAO_USER_DATA: userData, GRAO_SMOKE_WINDOW: windowMode },
    stdio: 'inherit',
    windowsHide: true,
    // Fora do Windows: um grupo de processos próprio, para achar e encerrar o que o app abriu (ver `killTree`).
    detached: process.platform !== 'win32'
  })
  running = { app, tmp }
  const exited = await new Promise((resolve) => {
    const killer = setTimeout(() => {
      console.error(`fumaça: o app não saiu em ${KILL_AFTER_MS / 1000} s; encerrando o PID ${app.pid}`)
      killTree(app.pid)
    }, KILL_AFTER_MS)
    app.on('error', (error) => {
      clearTimeout(killer)
      resolve({ error })
    })
    app.on('exit', (code, signal) => {
      clearTimeout(killer)
      resolve({ code, signal })
    })
  })

  const verdict = await judge(exe, exited, { app, started, userData, resultFile })
  running = null
  if (!cleanup(tmp)) {
    return { ...verdict, code: verdict.code === 0 ? 5 : verdict.code, lines: [...verdict.lines, `fumaça: falhou (a pasta descartável ${tmp} ficou)`] }
  }
  return verdict
}

/** O veredito de uma rodada (antes de apagar a pasta: a cópia da saída é conferida nela). */
async function judge(exe, exited, { app, started, userData, resultFile }) {
  if (exited.error) return { code: 1, lines: [`fumaça: não deu para rodar ${exe}: ${exited.error.message}`] }
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const clean = await noLeftovers(app.pid, started)
  const lines = [`fumaça: PID ${app.pid}; processos do app depois da saída: ${clean ? 'nenhum' : 'sobraram (encerrados)'}`]
  if (!clean) return { code: 4, lines: [...lines, 'fumaça: falhou (processos do app sobraram)'] }
  const result = existsSync(resultFile) ? readFileSync(resultFile, 'utf8') : null
  let parsed = null
  try {
    parsed = result === null ? null : JSON.parse(result)
  } catch {
    // vai como texto na falha
  }
  const exitCode = exited.code ?? 1
  const problem = parsed === null ? null : stepsProblem(parsed.steps)
  if (exitCode === 0 && parsed?.ok === true && problem === null) {
    const exitIssue = exitProblem(userData, parsed)
    if (exitIssue === null) {
      return {
        code: 0,
        lines: [
          ...lines,
          JSON.stringify(parsed, null, 2),
          `fumaça: o app saiu em ${seconds} s; a saída refez auto-${parsed.today}.db e fechou o banco`,
          `fumaça: ok (${parsed.steps.length} passos, janela ${parsed.windowMode ?? windowMode})`
        ]
      }
    }
    return { code: 1, lines: [...lines, JSON.stringify(parsed, null, 2), `fumaça: falhou (código 0, ${seconds} s): saída do app: ${exitIssue}`] }
  }
  const failure = parsed ?? { ok: false, error: result === null ? 'sem arquivo de resultado' : `resultado ilegível: ${result}` }
  // O passo que falhou, se houver; senão o erro do app (tempo esgotado, abertura) ou o passo que faltou.
  const failedStep = Array.isArray(parsed?.steps) ? parsed.steps.find((s) => s.ok !== true) : undefined
  const why = (failedStep ? problem : failure.error) ?? problem ?? 'sem mensagem'
  const where = diagnosis(parsed?.progress)
  return {
    code: exitCode === 0 ? 1 : exitCode,
    dayChanged: String(why).includes(DAY_CHANGED),
    lines: [
      ...lines,
      JSON.stringify(failure, null, 2),
      ...(where ? [`fumaça: diagnóstico: ${where}`] : []),
      `fumaça: falhou (código ${exited.code ?? exited.signal}, ${seconds} s): ${why}`
    ]
  }
}

// Interrompida, ou com um erro do próprio script, a fumaça não deixa o app nem a pasta para trás.
function abandon(message, code) {
  if (running) {
    if (running.app.pid !== undefined) killTree(running.app.pid)
    cleanup(running.tmp)
  }
  console.log(message)
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => abandon(`fumaça: interrompida (${signal})`, 1))
process.on('uncaughtException', (error) => abandon(`fumaça: erro no script: ${error?.stack ?? error}`, 1))
process.on('unhandledRejection', (error) => abandon(`fumaça: erro no script: ${error?.stack ?? error}`, 1))

// = npm run tauri -- build --debug --no-bundle (sem passar pelo shell do npm).
const build = spawnSync(process.execPath, [join(root, 'scripts', 'with-cargo.mjs'), 'tauri', 'build', '--debug', '--no-bundle'], {
  cwd: root,
  stdio: 'inherit'
})
if (build.status !== 0) {
  console.log('fumaça: a compilação falhou')
  process.exit(build.status ?? 1)
}
const exe = join(root, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'grao.exe' : 'grao')

let verdict = await runOnce(exe)
if (verdict.dayChanged) {
  // Só neste caso: a meia-noite passou no meio, e as contas de um dia não valem no outro.
  for (const line of verdict.lines) console.log(line)
  console.log('fumaça: a data mudou durante a rodada; rodando de novo uma vez')
  verdict = await runOnce(exe)
}
for (const line of verdict.lines) console.log(line)
process.exit(verdict.code)
