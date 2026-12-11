// `npm run dist`: constrói o app de release com os pacotes deste sistema, confere os bytes do que saiu e copia para
// dist/ com os nomes de sempre (a versão vem do package.json):
//   Windows  `tauri build --bundles nsis`
//            src-tauri/target/release/bundle/nsis/*-setup.exe      → dist/Grao-<versão>-instalador.exe
//            src-tauri/target/release/bundle/nsis/*-setup.exe.sig  → dist/Grao-<versão>-instalador.exe.sig
//            src-tauri/target/release/grao.exe                     → dist/Grao-<versão>-portatil.exe
//   Linux    `tauri build --bundles appimage` (com GRAO_DIST_DEB=1, `appimage,deb`)
//            src-tauri/target/release/bundle/appimage/*.AppImage     → dist/Grao-<versão>-linux-x86_64.AppImage
//            src-tauri/target/release/bundle/appimage/*.AppImage.sig → dist/Grao-<versão>-linux-x86_64.AppImage.sig
//            src-tauri/target/release/bundle/deb/*.deb           → dist/Grao-<versão>-linux-amd64.deb (só com GRAO_DIST_DEB=1)
//   macOS    `tauri build --bundles dmg` (nunca rodado: não há build de macOS ainda)
//            src-tauri/target/release/bundle/dmg/*.dmg           → dist/Grao-<versão>-macos-<arquitetura>.dmg
// Só constrói, lê bytes, extrai pacotes numa pasta temporária, copia e mede: nunca abre (nem roda) o que construiu.
// Falta um arquivo (ou há mais de um pacote da mesma versão): diz qual e sai com erro. Com `--sem-build`, pula a
// construção e só confere e copia o que já está em target/.
//
// Antes de copiar, confere os bytes (UTF-8 e UTF-16LE) do executável, de cada pacote e do conteúdo de cada pacote:
// nenhum pode ter o caminho da pasta do usuário desta máquina (`scripts/user-paths.mjs`: `Users\<nome>`,
// `/home/<nome>`…; o `scripts/with-cargo.mjs` remapeia o das crates e o do projeto) nem um texto dos ganchos da
// fumaça e dos testes, que só existem em build de depuração. Achou: diz onde e sai com erro, sem copiar.
// O conteúdo de cada pacote é extraído (só extraído; nada é executado):
//   Windows  pelo 7-Zip (`7z.exe` em Arquivos de Programas ou `7z` no PATH)
//   Linux    `.deb` pelo `dpkg-deb -x`; AppImage pelo `unsquashfs` (pacote squashfs-tools), a partir do fim do ELF
//   macOS    o `.dmg` não é extraído (só os bytes crus e o executável são conferidos, com um aviso)
// Sem a ferramenta de extração, erro, a não ser com GRAO_DIST_SEM_EXTRAIR=1 (no Windows também vale o nome antigo,
// GRAO_DIST_SEM_7ZIP=1): então só o executável e os bytes crus dos pacotes são conferidos, com um aviso.
//
// A atualização automática: com `bundle.createUpdaterArtifacts` o `tauri build` assina o instalador e o AppImage com a
// chave privada de TAURI_SIGNING_PRIVATE_KEY (e a senha de TAURI_SIGNING_PRIVATE_KEY_PASSWORD, vazia aqui) e deixa o
// `.sig` ao lado. Sem a chave, o build falha. Antes de copiar, cada `.sig` é conferido contra o pacote e a chave
// pública do `tauri.conf.json` (`scripts/updater-sig.mjs`).
// O portátil é o `grao.exe` de target/release, em que o empacotador gravou o tipo "NSIS" (o
// `__TAURI_BUNDLE_TYPE_VAR_NSS`) antes de pô-lo no instalador. Na cópia do portátil a marca volta a "desconhecido"
// (`…_UNK`, do mesmo tamanho): o app não se confunde com o instalado (`src-tauri/src/shell/update.rs`).

import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSignature } from './updater-sig.mjs'
import { countUserPaths } from './user-paths.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const { pubkey } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).plugins.updater
const release = join(root, 'src-tauri', 'target', 'release')
const bundleDir = join(release, 'bundle')
const outDir = join(root, 'dist')
const platform = process.platform
// O .deb só com GRAO_DIST_DEB=1. O empacotador do .deb do Tauri fixado aqui põe nele um plugin do GStreamer
// (`usr/lib/grao/gstreamer-1.0/libgsttauriasset.so`) que ele baixa pronto, construído no CI do próprio tauri-apps: o
// arquivo traz caminhos da pasta do usuário de lá, que a conferência dos bytes acusa (com razão) e que o remapeamento
// do `with-cargo.mjs` não alcança. Até isso ser resolvido, as versões saem para Linux só como AppImage.
const withDeb = platform === 'linux' && process.env.GRAO_DIST_DEB === '1'
const skipExtract = process.env.GRAO_DIST_SEM_EXTRAIR === '1' || (platform === 'win32' && process.env.GRAO_DIST_SEM_7ZIP === '1')

function fail(message) {
  console.error(`dist: ${message}`)
  console.error('dist: rode `npm run dist` (ele constrói antes de copiar).')
  process.exit(1)
}

/** O que cada sistema constrói: os pacotes do `tauri build` e o executável de release. */
const PLATFORMS = {
  win32: { bundles: 'nsis', exe: 'grao.exe' },
  linux: { bundles: withDeb ? 'appimage,deb' : 'appimage', exe: 'grao' },
  darwin: { bundles: 'dmg', exe: 'grao' }
}
const target = PLATFORMS[platform]
if (!target) fail(`sistema sem pacote: ${platform} (só Windows, Linux e macOS).`)

// ---- Construção ----

if (!process.argv.includes('--sem-build')) {
  // = npm run tauri -- build --bundles <…> (sem passar pelo shell do npm).
  const build = spawnSync(process.execPath, [join(root, 'scripts', 'with-cargo.mjs'), 'tauri', 'build', '--bundles', target.bundles], {
    cwd: root,
    stdio: 'inherit'
  })
  if (build.status !== 0) {
    console.error('dist: o tauri build falhou; nada foi copiado para dist/.')
    process.exit(build.status ?? 1)
  }
}

/** O único arquivo desta versão em `bundle/<sub>` que termina em `suffix` (o Tauri nomeia `<produto>_<versão>_<arquitetura>…`). */
function onePackage(sub, suffix) {
  const dir = join(bundleDir, sub)
  const found = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(suffix) && name.includes(`_${version}_`)) : []
  if (found.length === 0) fail(`nenhum pacote ${version} (${suffix}) em ${relative(root, dir)}.`)
  if (found.length > 1) fail(`mais de um pacote ${version} (${suffix}) em ${relative(root, dir)}: ${found.join(', ')}.`)
  return join(dir, found[0])
}

const exe = join(release, target.exe)
if (!existsSync(exe)) fail(`não existe ${relative(root, exe)}.`)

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

/** Os arquivos comuns de uma pasta, recursivamente (links simbólicos não são seguidos nem lidos). */
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return e.isFile() ? [p] : []
  })
}

/** Um programa pelo PATH: devolve `name` se ele roda (`args` só pede a versão ou a ajuda), senão `null`. */
function onPath(name, args) {
  const run = spawnSync(name, args, { stdio: 'ignore', windowsHide: true })
  return run.error ? null : name
}

function sevenZip() {
  const candidates = [
    process.env.ProgramFiles && join(process.env.ProgramFiles, '7-Zip', '7z.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], '7-Zip', '7z.exe')
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p)) ?? onPath('7z', ['i'])
}

/**
 * Onde começa o squashfs de um AppImage: logo depois do runtime, um ELF que termina na tabela de seções
 * (`e_shoff + e_shentsize × e_shnum`, a mesma conta do runtime do AppImage). `null` se não é um ELF com squashfs ali.
 */
function appImageOffset(file) {
  const b = readFileSync(file)
  if (b.length < 64 || b.toString('latin1', 0, 4) !== '\x7fELF' || b[5] !== 1) return null
  const is64 = b[4] === 2
  const shoff = is64 ? Number(b.readBigUInt64LE(0x28)) : b.readUInt32LE(0x20)
  const shentsize = b.readUInt16LE(is64 ? 0x3a : 0x2e)
  const shnum = b.readUInt16LE(is64 ? 0x3c : 0x30)
  const offset = shoff + shentsize * shnum
  return offset + 4 <= b.length && b.toString('latin1', offset, offset + 4) === 'hsqs' ? offset : null
}

/**
 * Extrai `pkg` numa pasta temporária com `extract(pasta)` (que devolve um erro em texto, ou `null`) e confere cada
 * arquivo de dentro; `mustHave` é o caminho do executável lá dentro. `{ found, checked }`.
 */
function payloadLeaks(pkg, tool, extract, mustHave) {
  const label = relative(root, pkg)
  if (!tool) {
    if (!skipExtract) {
      return {
        found: [`sem a ferramenta para extrair ${label}: sem ela o conteúdo do pacote não é conferido (para seguir sem, GRAO_DIST_SEM_EXTRAIR=1)`],
        checked: 0
      }
    }
    console.warn(`dist: AVISO: GRAO_DIST_SEM_EXTRAIR=1: o conteúdo comprimido de ${label} não foi conferido (o executável que vai dentro dele foi).`)
    return { found: [], checked: 0 }
  }
  const dir = mkdtempSync(join(tmpdir(), 'grao-dist-'))
  try {
    const out = join(dir, 'x')
    const problem = extract(out)
    if (problem) return { found: [`não deu para extrair ${label} (${problem})`], checked: 0 }
    const inside = files(out)
    // O executável de dentro não é byte a byte o de target/release: o Tauri grava nele o tipo de pacote.
    if (!existsSync(join(out, mustHave))) {
      return { found: [`${label} não tem ${mustHave} (${inside.slice(0, 20).map((f) => relative(out, f)).join(', ')})`], checked: 0 }
    }
    return { found: inside.flatMap((f) => leaks(f, `${basename(pkg)} › ${relative(out, f)}`)), checked: inside.length }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Roda uma ferramenta de extração; devolve o erro em texto, ou `null`. */
function run(command, args) {
  const r = spawnSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  if (r.error) return r.error.message
  return r.status === 0 ? null : `código ${r.status}`
}

// ---- O que cada sistema entrega ----

const arch = { x64: { appimage: 'x86_64', deb: 'amd64', mac: 'x64' }, arm64: { appimage: 'aarch64', deb: 'arm64', mac: 'aarch64' } }[process.arch]
if (!arch) fail(`arquitetura sem nome de pacote: ${process.arch}.`)

/** O `.sig` do atualizador ao lado de `pkg`, conferido contra ele e a chave pública; sem ele, erro. */
function signatureOf(pkg) {
  const sig = `${pkg}.sig`
  if (!existsSync(sig)) {
    fail(`falta ${relative(root, sig)}: o tauri build assina o pacote com a chave de TAURI_SIGNING_PRIVATE_KEY (veja "Para quem desenvolve" no README).`)
  }
  const problem = checkSignature(readFileSync(pkg), readFileSync(sig, 'utf8'), pubkey)
  if (problem) fail(`${relative(root, sig)}: ${problem}.`)
  return sig
}

/** `[origem, nome em dist/]` e a conferência do conteúdo. */
let copies
let payloads
if (platform === 'win32') {
  const installer = onePackage('nsis', '-setup.exe')
  const zip = sevenZip()
  copies = [
    [installer, `Grao-${version}-instalador.exe`],
    [signatureOf(installer), `Grao-${version}-instalador.exe.sig`],
    [exe, `Grao-${version}-portatil.exe`]
  ]
  payloads = [payloadLeaks(installer, zip, (out) => run(zip, ['x', installer, `-o${out}`, '-y', '-bso0', '-bsp0']), 'grao.exe')]
} else if (platform === 'linux') {
  const appImage = onePackage('appimage', '.AppImage')
  copies = [
    [appImage, `Grao-${version}-linux-${arch.appimage}.AppImage`],
    [signatureOf(appImage), `Grao-${version}-linux-${arch.appimage}.AppImage.sig`]
  ]
  payloads = []
  if (withDeb) {
    const deb = onePackage('deb', '.deb')
    copies.push([deb, `Grao-${version}-linux-${arch.deb}.deb`])
    payloads.push(payloadLeaks(deb, onPath('dpkg-deb', ['--version']), (out) => run('dpkg-deb', ['-x', deb, out]), join('usr', 'bin', 'grao')))
  }
  const offset = appImageOffset(appImage)
  const unsquashfs = onPath('unsquashfs', ['-help'])
  payloads.push(
    payloadLeaks(
      appImage,
      unsquashfs,
      (out) => (offset === null ? 'o AppImage não tem um squashfs depois do ELF' : run('unsquashfs', ['-no-progress', '-o', String(offset), '-d', out, appImage])),
      join('usr', 'bin', 'grao')
    )
  )
} else {
  const dmg = onePackage('dmg', '.dmg')
  copies = [[dmg, `Grao-${version}-macos-${arch.mac}.dmg`]]
  console.warn(`dist: AVISO: o conteúdo de ${relative(root, dmg)} não é extraído no macOS (só os bytes crus e o executável são conferidos).`)
  payloads = [{ found: [], checked: 0 }]
}

const found = [...leaks(exe, relative(root, exe)), ...copies.flatMap(([from]) => (from === exe ? [] : leaks(from, relative(root, from)))), ...payloads.flatMap((p) => p.found)]
if (found.length > 0) {
  for (const line of found) console.error(`dist: ${line}`)
  fail('o que saiu do build não pode ser distribuído; nada foi copiado para dist/.')
}
const checked = payloads.reduce((n, p) => n + p.checked, 0)
console.log(
  `dist: bytes conferidos (UTF-8 e UTF-16LE): sem o caminho da pasta do usuário e sem ganchos de depuração no ${target.exe}, nos pacotes${checked ? ` e nos ${checked} arquivos de dentro deles` : ''}.`
)

// ---- Cópia ----

/** A marca do tipo de pacote que o empacotador grava no executável, e a de "desconhecido" (do mesmo tamanho). */
const BUNDLE_NSIS = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS')
const BUNDLE_UNKNOWN = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK')

/** A cópia do portátil sem a marca de "NSIS" (veja o começo do arquivo). */
function unmarkPortable(file) {
  const bytes = readFileSync(file)
  const at = bytes.indexOf(BUNDLE_NSIS)
  if (at === -1) return
  if (bytes.indexOf(BUNDLE_NSIS, at + 1) !== -1) fail(`${relative(root, file)}: a marca do tipo de pacote aparece mais de uma vez.`)
  BUNDLE_UNKNOWN.copy(bytes, at)
  writeFileSync(file, bytes)
}

mkdirSync(outDir, { recursive: true })
for (const [from, name] of copies) {
  const to = join(outDir, name)
  copyFileSync(from, to)
  if (name.endsWith('-portatil.exe')) unmarkPortable(to)
  if (platform !== 'win32' && name.endsWith('.AppImage')) chmodSync(to, 0o755)
  const size = statSync(to).size
  const shown = size < 1048576 ? `${size} bytes` : `${(size / 1048576).toFixed(1)} MB`
  console.log(`dist: ${relative(root, to)}  ${shown}  (de ${relative(root, from)})`)
}
