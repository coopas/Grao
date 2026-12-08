// Roda `cargo` ou `tauri` com ~/.cargo/bin no PATH (o rustup instala ali, e as sessões já abertas
// do terminal não enxergam a pasta):
//   node scripts/with-cargo.mjs cargo <args>   cargo <args>, com cwd em src-tauri/
//   node scripts/with-cargo.mjs tauri <args>   o tauri do @tauri-apps/cli local, com cwd na raiz
// Sai com o código do comando.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'bin')
const [tool, ...args] = process.argv.slice(2)

// No Windows a variável pode vir como `Path`; as duas grafias viram uma só para o filho.
const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
const env = { ...process.env }
delete env[pathKey]
env.PATH = [cargoBin, process.env[pathKey] ?? ''].filter(Boolean).join(delimiter)

let command
let commandArgs
let cwd
if (tool === 'cargo') {
  const exe = join(cargoBin, process.platform === 'win32' ? 'cargo.exe' : 'cargo')
  command = existsSync(exe) ? exe : 'cargo'
  commandArgs = args
  cwd = join(root, 'src-tauri')
} else if (tool === 'tauri') {
  command = process.execPath
  commandArgs = [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), ...args]
  cwd = root
} else {
  console.error('uso: node scripts/with-cargo.mjs cargo|tauri <argumentos>')
  process.exit(64)
}

const run = spawnSync(command, commandArgs, { cwd, env, stdio: 'inherit' })
if (run.error) {
  console.error(`with-cargo: não deu para rodar ${tool}: ${run.error.message}`)
  process.exit(1)
}
process.exit(run.status ?? 1)
