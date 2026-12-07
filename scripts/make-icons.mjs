// Gera os ícones do app empacotado em build/ (pasta fora do git) a partir de
// assets/art/logo/app-icon.png:
//   build/icon.ico  Windows, com 16, 24, 32, 48, 64, 128 e 256 px
//   build/icon.png  Mac e Linux, 512 px
// Usa o centro da arte, com cantos arredondados (como os ícones do Windows 11); a arte original não muda.
// Sem a arte, avisa e sai sem erro: o electron-builder usa o ícone padrão do Electron.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'assets', 'art', 'logo', 'app-icon.png')
const outDir = join(root, 'build')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

if (!existsSync(source)) {
  // Ícones velhos de um build anterior não podem ficar valendo.
  rmSync(join(outDir, 'icon.ico'), { force: true })
  rmSync(join(outDir, 'icon.png'), { force: true })
  console.warn('make-icons: assets/art/logo/app-icon.png não existe; o pacote vai usar o ícone padrão do Electron.')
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
const icoImages = await Promise.all(ICO_SIZES.map(rounded))
writeFileSync(join(outDir, 'icon.ico'), await pngToIco(icoImages))
writeFileSync(join(outDir, 'icon.png'), await rounded(512))
console.log(`make-icons: build/icon.ico (${ICO_SIZES.join(', ')} px) e build/icon.png (512 px)`)
