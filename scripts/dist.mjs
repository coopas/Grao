// Copia o que o `tauri build --bundles nsis` gerou para dist/, com os nomes de sempre:
//   src-tauri/target/release/bundle/nsis/*-setup.exe  → dist/Grao-<versão>-instalador.exe
//   src-tauri/target/release/grao.exe                 → dist/Grao-<versão>-portatil.exe
// A versão vem do package.json. Só copia e mede: nunca abre o que copiou.
// Falta um dos dois (ou há mais de um instalador da mesma versão): diz qual e sai com erro.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const portable = join(release, 'grao.exe')
if (!existsSync(portable)) fail(`não existe ${relative(root, portable)}.`)

const copies = [
  [join(nsisDir, setups[0]), `Grao-${version}-instalador.exe`],
  [portable, `Grao-${version}-portatil.exe`]
]
mkdirSync(outDir, { recursive: true })
for (const [from, name] of copies) {
  const to = join(outDir, name)
  copyFileSync(from, to)
  const mb = (statSync(to).size / 1048576).toFixed(1)
  console.log(`dist: ${relative(root, to)}  ${mb} MB  (de ${relative(root, from)})`)
}
