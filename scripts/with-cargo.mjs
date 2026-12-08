// Roda `cargo` ou `tauri` com ~/.cargo/bin no PATH (o rustup instala ali, e as sessões já abertas
// do terminal não enxergam a pasta):
//   node scripts/with-cargo.mjs cargo <args>   cargo <args>, com cwd em src-tauri/
//   node scripts/with-cargo.mjs tauri <args>   o tauri do @tauri-apps/cli local, com cwd na raiz
// Sai com o código do comando. Vale no Windows, no Linux e no macOS: o `cargo` vem de <CARGO_HOME>/bin (`cargo.exe`
// no Windows) ou, se não estiver lá, do PATH.
//
// Build de release (`tauri build` sem `--debug`, ou `cargo ... --release`/`-r`/`--profile release`): o rustc recebe
// `--remap-path-prefix=<CARGO_HOME>=/cargo` e `--remap-path-prefix=<raiz do repositório>=/grao`. Sem isso o
// executável leva o caminho das crates baixadas, com o nome do usuário (`C:/Users/<nome>/.cargo/registry/src/...`,
// `/home/<nome>/.cargo/...`), nos locais de pânico das dependências, e o da pasta do projeto nos arquivos que os
// `build.rs` geram em `target/` (um clone em `/home/<nome>/...` leva o nome junto); o `strip` não tira. Os dois
// caminhos são lidos na hora, então o nome nunca entra no repositório. Os builds de depuração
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
  const remap = [`--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/grao`]
  const encoded = process.env.CARGO_ENCODED_RUSTFLAGS
  const before = encoded ? encoded.split('\x1f') : (process.env.RUSTFLAGS ?? '').split(/\s+/)
  env.CARGO_ENCODED_RUSTFLAGS = [...before.filter(Boolean), ...remap].join('\x1f')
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
