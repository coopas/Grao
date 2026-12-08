// Roda `cargo` ou `tauri` com ~/.cargo/bin no PATH (o rustup instala ali, e as sessões já abertas
// do terminal não enxergam a pasta):
//   node scripts/with-cargo.mjs cargo <args>   cargo <args>, com cwd em src-tauri/
//   node scripts/with-cargo.mjs tauri <args>   o tauri do @tauri-apps/cli local, com cwd na raiz
// Sai com o código do comando.
//
// Build de release (`tauri build` sem `--debug`, ou `cargo ... --release`/`-r`/`--profile release`): o rustc recebe
// `--remap-path-prefix=<CARGO_HOME>=/cargo`. Sem isso o executável leva o caminho das crates baixadas, com o nome
// do usuário do Windows (`C:/Users/<nome>/.cargo/registry/src/...`), nos locais de pânico das dependências; o
// `strip` não tira. O CARGO_HOME é lido na hora, então o nome nunca entra no repositório. Os builds de depuração
// (fumaça, testes) não mudam de flags: flags novas recompilariam tudo deles. O `scripts/dist.mjs` confere os bytes
// do que saiu.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo')
const cargoBin = join(cargoHome, 'bin')
const [tool, ...args] = process.argv.slice(2)

function isReleaseBuild() {
  if (tool === 'tauri') return args[0] === 'build' && !args.includes('--debug') && !args.includes('-d')
  if (tool !== 'cargo') return false
  if (args.includes('--release') || args.includes('-r') || args.includes('--profile=release')) return true
  const at = args.indexOf('--profile')
  return at !== -1 && args[at + 1] === 'release'
}

// No Windows a variável pode vir como `Path`; as duas grafias viram uma só para o filho.
const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
const env = { ...process.env }
delete env[pathKey]
env.PATH = [cargoBin, process.env[pathKey] ?? ''].filter(Boolean).join(delimiter)

if (isReleaseBuild()) {
  // CARGO_ENCODED_RUSTFLAGS (flags separadas por 0x1f) aceita um caminho com espaço. Ela vale no lugar da
  // RUSTFLAGS, então as flags que já vinham numa ou noutra seguem junto. Atenção: ela também passa por cima de
  // qualquer `build.rustflags` da configuração do cargo de quem constrói (`~/.cargo/config.toml`, `.cargo/config.toml`)
  // nos builds de release; quem precisar de uma flag dessas a põe em RUSTFLAGS, que segue junto.
  const remap = `--remap-path-prefix=${cargoHome}=/cargo`
  const encoded = process.env.CARGO_ENCODED_RUSTFLAGS
  const before = encoded ? encoded.split('\x1f') : (process.env.RUSTFLAGS ?? '').split(/\s+/)
  env.CARGO_ENCODED_RUSTFLAGS = [...before.filter(Boolean), remap].join('\x1f')
  delete env.RUSTFLAGS
}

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
