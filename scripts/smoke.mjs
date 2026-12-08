// A fumaça: constrói o app em depuração e o roda numa janela que nunca aparece, com pastas
// descartáveis em os.tmpdir(). O roteiro que roda na página é src-tauri/smoke/smoke.js.
// Sai com o código do app (0 só com a fumaça verde). Nunca abre uma janela à vista.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// O WebView2 carrega e roda a página com a janela escondida (conferido na Tarefa 1): `offscreen` só se isso mudar.
const windowMode = process.env.GRAO_SMOKE_WINDOW ?? 'hidden'
const KILL_AFTER_MS = 180_000

const tmp = mkdtempSync(join(tmpdir(), 'grao-smoke-'))
const userData = join(tmp, 'dados')
const outDir = join(tmp, 'saida')
const resultFile = join(tmp, 'resultado.json')
mkdirSync(userData)
mkdirSync(outDir)

/** Apaga a pasta descartável (o WebView2 pode segurar arquivos por um instante depois de sair). */
function cleanup() {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

function finish(code, message) {
  console.log(message)
  cleanup()
  process.exit(code)
}

// = npm run tauri -- build --debug --no-bundle (sem passar pelo shell do npm).
const build = spawnSync(process.execPath, [join(root, 'scripts', 'with-cargo.mjs'), 'tauri', 'build', '--debug', '--no-bundle'], {
  cwd: root,
  stdio: 'inherit'
})
if (build.status !== 0) finish(build.status ?? 1, 'fumaça: a compilação falhou')

const exe = join(root, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'grao.exe' : 'grao')
const app = spawn(exe, [], {
  cwd: root,
  env: { ...process.env, GRAO_SMOKE: resultFile, GRAO_SMOKE_OUT: outDir, GRAO_USER_DATA: userData, GRAO_SMOKE_WINDOW: windowMode },
  stdio: 'inherit',
  windowsHide: true
})

/** Mata o app e tudo o que ele abriu (os processos do WebView2), só pelo PID que esta fumaça criou. */
function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else process.kill(pid, 'SIGKILL')
}

const started = Date.now()
const killer = setTimeout(() => {
  console.error(`fumaça: o app não saiu em ${KILL_AFTER_MS / 1000} s; encerrando o PID ${app.pid}`)
  killTree(app.pid)
}, KILL_AFTER_MS)

// Interrompida, a fumaça não deixa o app para trás.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => killTree(app.pid))

app.on('error', (error) => {
  clearTimeout(killer)
  finish(1, `fumaça: não deu para rodar ${exe}: ${error.message}`)
})

app.on('exit', (code, signal) => {
  clearTimeout(killer)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const result = existsSync(resultFile) ? readFileSync(resultFile, 'utf8') : null
  let parsed = null
  try {
    parsed = result === null ? null : JSON.parse(result)
  } catch {
    // vai como texto na falha
  }
  const exitCode = code ?? 1
  if (exitCode === 0 && parsed?.ok === true) {
    console.log(JSON.stringify(parsed, null, 2))
    console.log(`fumaça: o app saiu em ${seconds} s`)
    finish(0, `fumaça: ok (${parsed.steps.length} passos, janela ${parsed.window ?? windowMode})`)
  }
  const failure = parsed ?? { ok: false, error: result === null ? 'sem arquivo de resultado' : `resultado ilegível: ${result}` }
  finish(exitCode === 0 ? 1 : exitCode, `fumaça: falhou (código ${code ?? signal}, ${seconds} s)\n${JSON.stringify(failure, null, 2)}`)
})
