// Gera os ícones do app a partir de assets/art/logo/app-icon.png:
//   build/icon-1024.png  (pasta fora do git) a fonte do `tauri icon`
//   src-tauri/icons/     o que o `tauri icon` gera dela (essa pasta vai para o git)
// Usa o centro da arte, com cantos arredondados (como os ícones do Windows 11); a arte original não muda.
// Sem a arte, avisa e sai sem erro: src-tauri/icons/ fica como está.

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'assets', 'art', 'logo', 'app-icon.png')
const outDir = join(root, 'build')

if (!existsSync(source)) {
  // Um ícone velho de uma rodada anterior não pode ficar valendo.
  rmSync(join(outDir, 'icon-1024.png'), { force: true })
  console.warn('make-icons: assets/art/logo/app-icon.png não existe; src-tauri/icons/ fica como está.')
  process.exit(0)
}

// O grão ocupa só o meio da arte: o ícone usa os 80% centrais, para ele ler bem em 16 e 24 px.
const meta = await sharp(source).metadata()
const crop = Math.round(Math.min(meta.width, meta.height) * 0.8)
const region = { left: Math.round((meta.width - crop) / 2), top: Math.round((meta.height - crop) / 2), width: crop, height: crop }

/** Quadrado com cantos arredondados (raio de 22% do lado), em PNG. */
async function rounded(size) {
  const radius = Math.round(size * 0.22)
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}"/></svg>`
  )
  return sharp(source)
    .extract(region)
    .resize(size, size, { kernel: 'lanczos3' })
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()
}

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'icon-1024.png'), await rounded(1024))
console.log('make-icons: build/icon-1024.png')

// Os ícones do Tauri saem do PNG de 1024 (mesmo recorte e cantos). Os de Android e iOS não são usados.
const iconsDir = join(root, 'src-tauri', 'icons')
const tauriIcon = spawnSync(process.execPath, [join(root, 'scripts', 'with-cargo.mjs'), 'tauri', 'icon', join(outDir, 'icon-1024.png'), '-o', iconsDir], {
  stdio: 'inherit'
})
if (tauriIcon.status !== 0) {
  console.error('make-icons: o tauri icon falhou.')
  process.exit(tauriIcon.status ?? 1)
}
rmSync(join(iconsDir, 'android'), { recursive: true, force: true })
rmSync(join(iconsDir, 'ios'), { recursive: true, force: true })
sortIcns(join(iconsDir, 'icon.icns'))
console.log('make-icons: src-tauri/icons/')

/**
 * O `tauri icon` grava as imagens do .icns numa ordem que muda a cada rodada (as imagens são as mesmas):
 * sem isto, todo `npm run icons` deixaria o icon.icns modificado no git. Reescreve o arquivo com as
 * entradas em ordem de tipo; o macOS acha cada imagem pelo tipo, a ordem não importa para ele.
 */
function sortIcns(path) {
  const bytes = readFileSync(path)
  if (bytes.toString('latin1', 0, 4) !== 'icns' || bytes.readUInt32BE(4) !== bytes.length) {
    console.error('make-icons: icon.icns com cabeçalho inesperado.')
    process.exit(1)
  }
  const entries = []
  for (let at = 8; at < bytes.length; ) {
    const size = at + 8 <= bytes.length ? bytes.readUInt32BE(at + 4) : 0
    if (size < 8 || at + size > bytes.length) {
      console.error('make-icons: icon.icns com uma entrada cortada.')
      process.exit(1)
    }
    entries.push({ type: bytes.toString('latin1', at, at + 4), data: bytes.subarray(at, at + size) })
    at += size
  }
  entries.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
  writeFileSync(path, Buffer.concat([bytes.subarray(0, 8), ...entries.map((entry) => entry.data)]))
}
