// Confere e copia o que o `tauri build --bundles nsis` gerou para dist/, com os nomes de sempre:
//   src-tauri/target/release/bundle/nsis/*-setup.exe  → dist/Grao-<versão>-instalador.exe
//   src-tauri/target/release/grao.exe                 → dist/Grao-<versão>-portatil.exe
// A versão vem do package.json. Só lê bytes, copia e mede: nunca abre (nem roda) o que construiu.
// Falta um dos dois (ou há mais de um instalador da mesma versão): diz qual e sai com erro.
//
// Antes de copiar, confere os bytes (UTF-8 e UTF-16LE) do executável, do instalador e do conteúdo do instalador
// (extraído pelo 7-Zip numa pasta temporária): nenhum pode ter o caminho da pasta do usuário desta máquina
// (`scripts/user-paths.mjs`; o `scripts/with-cargo.mjs` remapeia o das crates) nem um texto dos ganchos da fumaça e
// dos testes, que só existem em build de depuração. Achou: diz onde e sai com erro, sem copiar.
// Sem o 7-Zip o conteúdo comprimido do instalador não dá para conferir: erro, a não ser com GRAO_DIST_SEM_7ZIP=1
// (então só o executável e os bytes crus do instalador são conferidos, com um aviso).

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { countUserPaths } from './user-paths.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const release = join(root, 'src-tauri', 'target', 'release')
const nsisDir = join(release, 'bundle', 'nsis')
const outDir = join(root, 'dist')

function fail(message) {
  console.error(`dist: ${message}`)
  console.error('dist: rode `npm run dist` (ele constrói antes de copiar).')
  process.exit(1)
}

// O Tauri nomeia o instalador `<productName>_<versão>_<arquitetura>-setup.exe`; só vale o desta versão.
const setups = existsSync(nsisDir) ? readdirSync(nsisDir).filter((name) => name.endsWith('-setup.exe') && name.includes(`_${version}_`)) : []
if (setups.length === 0) fail(`nenhum instalador ${version} em ${relative(root, nsisDir)}.`)
if (setups.length > 1) fail(`mais de um instalador ${version} em ${relative(root, nsisDir)}: ${setups.join(', ')}.`)
const installer = join(nsisDir, setups[0])
const portable = join(release, 'grao.exe')
if (!existsSync(portable)) fail(`não existe ${relative(root, portable)}.`)

// ---- O que não pode estar nos bytes ----

const forbidden = [
  // Ganchos que só existem em build de depuração (fumaça, pontos de falha, relógio parado).
  ...['GRAO_SMOKE', '__GRAO_SMOKE_STAGE__', 'smoke_done', 'smoke_step', 'allow-smoke', 'SmokeUi', 'GRAO_USER_DATA', 'failpoint', 'FixedClock'].map(
    (text) => [text, 'um gancho de depuração']
  )
]

function count(bytes, needle) {
  let n = 0
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) n++
  return n
}

/** As ocorrências proibidas em `file` (`label` aparece na mensagem). */
function leaks(file, label) {
  const bytes = readFileSync(file)
  const found = []
  const paths = countUserPaths(bytes)
  if (paths > 0) found.push(`${label}: ${paths}× o caminho da pasta do usuário desta máquina`)
  for (const [text, what] of forbidden) {
    for (const encoding of ['utf8', 'utf16le']) {
      const n = count(bytes, Buffer.from(text, encoding))
      if (n > 0) found.push(`${label}: ${n}× ${what} (${JSON.stringify(text)}, ${encoding === 'utf8' ? 'UTF-8' : 'UTF-16LE'})`)
    }
  }
  return found
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
}


function sevenZip() {
  const candidates = [
    process.env.ProgramFiles && join(process.env.ProgramFiles, '7-Zip', '7z.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], '7-Zip', '7z.exe')
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p)) ?? null
}

/** O conteúdo do instalador (NSIS, LZMA sólido): extraído pelo 7-Zip (só extrai; nada é executado). */
function payloadLeaks() {
  const exe = sevenZip()
  if (!exe) {
    if (process.env.GRAO_DIST_SEM_7ZIP !== '1') {
      return { found: ['7-Zip não encontrado: sem ele o conteúdo do instalador não é conferido (para seguir sem, GRAO_DIST_SEM_7ZIP=1)'], checked: 0 }
    }
    console.warn('dist: AVISO: GRAO_DIST_SEM_7ZIP=1: o conteúdo comprimido do instalador não foi conferido (o grao.exe que vai dentro dele foi).')
    return { found: [], checked: 0 }
  }
  const dir = mkdtempSync(join(tmpdir(), 'grao-dist-'))
  try {
    const run = spawnSync(exe, ['x', installer, `-o${dir}`, '-y', '-bso0', '-bsp0'], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
    if (run.error || run.status !== 0) {
      return { found: [`o 7-Zip não extraiu ${relative(root, installer)} (${run.error?.message ?? `código ${run.status}`})`], checked: 0 }
    }
    const inside = files(dir)
    // O grao.exe de dentro não é byte a byte o de target/release: o Tauri grava nele o tipo de pacote ("nsis").
    if (!inside.some((f) => dirname(f) === dir && basename(f).toLowerCase() === 'grao.exe')) {
      return { found: [`o instalador não tem grao.exe na raiz (${inside.map((f) => relative(dir, f)).join(', ')})`], checked: 0 }
    }
    return { found: inside.flatMap((f) => leaks(f, `instalador › ${relative(dir, f)}`)), checked: inside.length }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const payload = payloadLeaks()
const found = [...leaks(portable, relative(root, portable)), ...leaks(installer, relative(root, installer)), ...payload.found]
if (found.length > 0) {
  for (const line of found) console.error(`dist: ${line}`)
  fail('o que saiu do build não pode ser distribuído; nada foi copiado para dist/.')
}
console.log(
  `dist: bytes conferidos (UTF-8 e UTF-16LE): sem o caminho da pasta do usuário e sem ganchos de depuração no grao.exe, no instalador${payload.checked ? ` e nos ${payload.checked} arquivos de dentro dele` : ''}.`
)

// ---- Cópia ----

const copies = [
  [installer, `Grao-${version}-instalador.exe`],
  [portable, `Grao-${version}-portatil.exe`]
]
mkdirSync(outDir, { recursive: true })
for (const [from, name] of copies) {
  const to = join(outDir, name)
  copyFileSync(from, to)
  const mb = (statSync(to).size / 1048576).toFixed(1)
  console.log(`dist: ${relative(root, to)}  ${mb} MB  (de ${relative(root, from)})`)
}
