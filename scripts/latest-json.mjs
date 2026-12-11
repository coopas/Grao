// `node scripts/latest-json.mjs <tag> <pasta>`: monta o `<pasta>/latest.json` do atualizador (o formato do Tauri 2)
// a partir dos pacotes da versão que já estão na pasta (o job `release` do .github/workflows/release.yml baixa os
// artefatos em `pacotes/`):
//   Grao-<versão>-instalador.exe            + .sig   → platforms["windows-x86_64"]
//   Grao-<versão>-linux-x86_64.AppImage     + .sig   → platforms["linux-x86_64"]
// `version` é a da tag sem o `v`; `notes`, o texto de docs/notas/<tag>.md; `pub_date`, a hora de agora (UTC, sem
// frações); cada `url` aponta para o arquivo no release da tag e cada `signature` é o conteúdo do `.sig`.
//
// Antes de escrever, confere cada `.sig` contra o arquivo e a chave pública do `src-tauri/tauri.conf.json`
// (`scripts/updater-sig.mjs`) e a versão gravada nela: um pacote sem assinatura, assinado por outra chave ou para
// outra versão para o lançamento aqui. O
// app instalado baixa este arquivo de `https://github.com/coopas/Grao/releases/latest/download/latest.json`, que só
// passa a valer quando o rascunho do release é publicado.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkSignature, parseSignature, signedVersion } from './updater-sig.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export const REPOSITORY = 'https://github.com/coopas/Grao'

/** As plataformas do latest.json e o nome do pacote de cada uma (os nomes do `scripts/dist.mjs`). */
export const PLATFORMS = {
  'windows-x86_64': (version) => `Grao-${version}-instalador.exe`,
  'linux-x86_64': (version) => `Grao-${version}-linux-x86_64.AppImage`
}

/** A versão de uma tag `v<semver>`, ou um erro. */
export function versionOf(tag) {
  const match = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(String(tag))
  if (!match) throw new Error(`a tag ${JSON.stringify(tag)} não é v<versão> (por exemplo v0.6.0)`)
  return match[1]
}

/** Uma data como o atualizador lê (RFC 3339, UTC, sem frações de segundo). */
export function pubDate(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/**
 * O latest.json: `signatures` tem o texto do `.sig` de cada plataforma (as chaves de `PLATFORMS`). Pura: não lê
 * arquivo nenhum.
 */
export function latestJson({ tag, notes, date, signatures }) {
  const version = versionOf(tag)
  const platforms = {}
  for (const [platform, fileName] of Object.entries(PLATFORMS)) {
    const signature = String(signatures[platform] ?? '').trim()
    if (!signature) throw new Error(`falta a assinatura de ${platform}`)
    platforms[platform] = {
      signature,
      url: `${REPOSITORY}/releases/download/${tag}/${fileName(version)}`
    }
  }
  return { version, notes: String(notes).trim(), pub_date: pubDate(date), platforms }
}

/**
 * Lê os pacotes e os `.sig` de `dir`, confere cada assinatura com `pubkey` e devolve `{ signatures }`, ou lança um
 * erro que diz o que falta ou o que não confere.
 */
export function readSignatures(dir, version, pubkey) {
  const signatures = {}
  for (const [platform, fileName] of Object.entries(PLATFORMS)) {
    const file = join(dir, fileName(version))
    const sigFile = `${file}.sig`
    if (!existsSync(file)) throw new Error(`falta ${fileName(version)} em ${dir}`)
    if (!existsSync(sigFile)) throw new Error(`falta ${fileName(version)}.sig em ${dir} (o build rodou sem TAURI_SIGNING_PRIVATE_KEY?)`)
    const sig = readFileSync(sigFile, 'utf8').trim()
    const problem = checkSignature(readFileSync(file), sig, pubkey)
    if (problem) throw new Error(`${fileName(version)}.sig: ${problem}`)
    // O app exige que a versão do latest.json seja a gravada na assinatura (`requireSignedVersion`).
    const signed = signedVersion(parseSignature(sig).trusted)
    if (signed !== version) throw new Error(`${fileName(version)}.sig: assinado para a versão ${signed ?? '(nenhuma)'}, não ${version}`)
    signatures[platform] = sig
  }
  return { signatures }
}

function main([tag, dir]) {
  if (!tag || !dir) throw new Error('uso: node scripts/latest-json.mjs <tag> <pasta dos pacotes>')
  const version = versionOf(tag)
  const notesFile = join(root, 'docs', 'notas', `${tag}.md`)
  if (!existsSync(notesFile)) throw new Error(`faltam as notas da versão em docs/notas/${tag}.md`)
  const { pubkey } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).plugins.updater
  const { signatures } = readSignatures(dir, version, pubkey)
  const latest = latestJson({ tag, notes: readFileSync(notesFile, 'utf8'), date: new Date(), signatures })
  const out = join(dir, 'latest.json')
  writeFileSync(out, `${JSON.stringify(latest, null, 2)}\n`)
  console.log(`latest-json: ${out} (versão ${latest.version}; ${Object.keys(latest.platforms).join(', ')}; assinaturas conferidas)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`latest-json: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
