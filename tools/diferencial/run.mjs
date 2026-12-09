// O teste diferencial contra o TypeScript antigo (tools/diferencial/README.md):
//   npm run diferencial -- --seed 1 --n 200 [--steps 45] [--keep]
// 1. `git archive` do commit f2fb951 (o último com src/main em TypeScript) numa pasta temporária;
// 2. `node_modules` do repositório ligado lá por uma junção (removida no fim, antes de apagar a pasta);
// 3. o gerador (fuzz.gen.test.ts) grava N sequências aleatórias de chamadas aos canais de dados do TypeScript;
// 4. o replay Rust (`tests/conformidade/transcripts.rs`, `diferencial_da_pasta_grao_fuzz_dir`) refaz cada uma
//    pelo `call_data` e lista as divergências.
// Nunca grava na árvore do repositório (nem em conformance/, que é congelada): tudo fica na pasta temporária, que
// sai no fim (com --keep, fica e o caminho é mostrado). Precisa do histórico do git (um clone raso não tem o
// commit) e de um Node com `node:sqlite` (22.5 ou mais novo).

import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const OLD_COMMIT = 'f2fb951'
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at !== -1 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}
const seed = Number(arg('seed', '1'))
const n = Number(arg('n', '200'))
const steps = Number(arg('steps', '45'))
const keep = process.argv.includes('--keep')
if (!Number.isInteger(seed) || !Number.isInteger(n) || n < 1 || !Number.isInteger(steps) || steps < 1) {
  console.error('uso: npm run diferencial -- --seed <inteiro> --n <quantas sequências> [--steps <passos>] [--keep]')
  process.exit(64)
}

function fail(message) {
  console.error(`diferencial: ${message}`)
  process.exit(1)
}

// Pré-requisitos.
try {
  execFileSync('git', ['cat-file', '-e', `${OLD_COMMIT}^{commit}`], { cwd: root, stdio: 'ignore', windowsHide: true })
} catch {
  fail(`o commit ${OLD_COMMIT} não está no histórico deste clone (um clone raso não serve: \`git fetch --unshallow\`).`)
}
try {
  await import('node:sqlite')
} catch {
  fail(`este Node (${process.version}) não tem node:sqlite; use o Node 22.5 ou mais novo.`)
}
const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs')
if (!existsSync(vitestBin)) fail('rode `npm install` antes (falta node_modules/vitest).')

const work = mkdtempSync(join(tmpdir(), 'grao-diferencial-'))
const old = join(work, 'ts')
const out = join(work, 'roteiros')
const link = join(old, 'node_modules')
let linked = false

/** Tira a junção sem tocar no que ela aponta; só depois disso a pasta temporária pode ser apagada. */
function unlinkModules() {
  if (!linked) return true
  try {
    unlinkSync(link)
  } catch (e) {
    console.error(`diferencial: não deu para tirar a junção ${link}: ${e.message}. A pasta ${work} fica.`)
    return false
  }
  linked = false
  if (!existsSync(join(root, 'node_modules', 'vitest'))) fail('o node_modules do repositório sumiu: algo deu muito errado.')
  return true
}

let code = 1
try {
  mkdirSync(old)
  mkdirSync(out)
  // 1. O TypeScript antigo.
  const tar = join(work, 'antigo.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD_COMMIT], { cwd: root, stdio: 'inherit', windowsHide: true })
  // Caminho relativo: o `tar` do Git Bash leria `C:` de um caminho absoluto como um servidor remoto.
  execFileSync('tar', ['-xf', '../antigo.tar'], { cwd: old, stdio: 'inherit', windowsHide: true })
  rmSync(tar)
  // 2. As dependências, por junção (no Windows) ou link simbólico.
  symlinkSync(join(root, 'node_modules'), link, process.platform === 'win32' ? 'junction' : 'dir')
  linked = true
  if (!lstatSync(link).isSymbolicLink()) fail('a ligação do node_modules não é uma junção.')
  // 3. O gerador e a configuração, dentro da cópia; o cache do Vite também (senão iria para o node_modules real).
  copyFileSync(join(here, 'fuzz.gen.test.ts'), join(old, 'tests', 'conformance', 'fuzz.gen.test.ts'))
  const cache = join(work, 'vite-cache').replaceAll('\\', '/')
  writeFileSync(
    join(old, 'vitest.diferencial.config.ts'),
    `import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
process.env.TZ = 'America/Sao_Paulo'
export default defineConfig({
  cacheDir: ${JSON.stringify(cache)},
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
  test: {
    environment: 'node',
    include: ['tests/conformance/fuzz.gen.test.ts'],
    setupFiles: ['tests/conformance/sqlite-clock.setup.ts'],
    testTimeout: 3_600_000
  }
})
`
  )
  console.log(`diferencial: gravando ${n} sequências (semente ${seed}, ${steps} passos) do TypeScript de ${OLD_COMMIT}…`)
  const gen = spawnSync(process.execPath, [vitestBin, 'run', '--config', 'vitest.diferencial.config.ts'], {
    cwd: old,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, FUZZ_SEQS: String(n), FUZZ_STEPS: String(steps), FUZZ_SEED: String(seed) }
  })
  if (gen.status !== 0) throw new Error(`o gerador falhou (código ${gen.status})`)
  const recorded = join(old, 'conformance', 'transcripts')
  const files = readdirSync(recorded).filter((f) => f.startsWith('fuzz-') && f.endsWith('.json'))
  if (files.length === 0) throw new Error('o gerador não gravou nenhum roteiro')
  for (const f of files) copyFileSync(join(recorded, f), join(out, f))
  console.log(`diferencial: ${files.length} roteiros gravados; refazendo no Rust…`)
  // 4. O replay Rust.
  const replay = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'with-cargo.mjs'), 'cargo', 'test', '-p', 'grao-data', '-j', '4', '--test', 'conformidade', 'diferencial_da_pasta_grao_fuzz_dir', '--', '--nocapture'],
    { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, GRAO_FUZZ_DIR: out } }
  )
  code = replay.status ?? 1
  console.log(code === 0 ? 'diferencial: 0 divergências.' : 'diferencial: há divergências (ou o replay falhou): veja acima.')
} catch (e) {
  console.error(`diferencial: ${e.message}`)
  code = 1
} finally {
  const unlinked = unlinkModules()
  if (keep || !unlinked) {
    console.log(`diferencial: a pasta ficou em ${work} (roteiros em ${relative(work, out)})`)
  } else {
    rmSync(work, { recursive: true, force: true })
  }
}
process.exit(code)
