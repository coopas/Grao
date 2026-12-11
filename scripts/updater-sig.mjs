// A conferência das assinaturas do atualizador (os `.sig` que o `tauri build` gera ao lado do instalador e do AppImage
// com `bundle.createUpdaterArtifacts`), sem o Tauri: o formato minisign, em Node puro. Usada pelo `scripts/dist.mjs`
// (antes de copiar para dist/) e pelo `scripts/latest-json.mjs` (antes de montar o latest.json do release). Assim uma
// chave privada trocada (o secret do repositório que não casa com a chave pública do `tauri.conf.json`) para o
// lançamento aqui, e não no PC de quem tenta atualizar.
//
// O formato (o mesmo do `minisign-verify`, que o app usa):
//   chave pública  base64 de "untrusted comment: …\n" + base64("Ed" + id da chave (8 bytes) + chave Ed25519 (32))
//   assinatura     base64 de "untrusted comment: …\n" + base64(algoritmo (2) + id (8) + assinatura (64)) + "\n"
//                  + "trusted comment: …\n" + base64(assinatura global (64))
// O algoritmo "ED" assina o BLAKE2b-512 do arquivo; "Ed" (o antigo), o arquivo inteiro. A assinatura global cobre a
// assinatura e o comentário confiável.

import { createPublicKey, createHash, verify } from 'node:crypto'

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')

/** O id da chave como o minisign o escreve no comentário (o número de 64 bits, guardado ao contrário). */
function keyId(raw) {
  return Buffer.from(raw.subarray(2, 10)).reverse().toString('hex').toUpperCase()
}

function lines(base64Text, what) {
  const text = Buffer.from(String(base64Text).trim(), 'base64').toString('utf8')
  const out = text.split(/\r?\n/)
  if (!out[0]?.startsWith('untrusted comment:')) throw new Error(`${what}: não é do formato minisign`)
  return out
}

/** A chave pública do `tauri.conf.json` (`plugins.updater.pubkey`): `{ id, key }`. */
export function parsePublicKey(pubkey) {
  const [, encoded] = lines(pubkey, 'chave pública')
  const raw = Buffer.from(encoded ?? '', 'base64')
  if (raw.length !== 42 || raw.toString('latin1', 0, 2) !== 'Ed') throw new Error('chave pública: tamanho ou algoritmo inesperado')
  const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw.subarray(10)]), format: 'der', type: 'spki' })
  return { id: keyId(raw), key }
}

/** O conteúdo de um `.sig`: `{ algorithm, id, signature, trusted, global }`. */
export function parseSignature(sig) {
  const out = lines(sig, 'assinatura')
  const raw = Buffer.from(out[1] ?? '', 'base64')
  const trustedLine = out[2] ?? ''
  if (raw.length !== 74 || !trustedLine.startsWith('trusted comment: ')) throw new Error('assinatura: formato inesperado')
  const algorithm = raw.toString('latin1', 0, 2)
  if (algorithm !== 'ED' && algorithm !== 'Ed') throw new Error(`assinatura: algoritmo desconhecido (${algorithm})`)
  const global = Buffer.from(out[3] ?? '', 'base64')
  if (global.length !== 64) throw new Error('assinatura: falta a assinatura global')
  return {
    algorithm,
    id: keyId(raw),
    signature: raw.subarray(10),
    trusted: trustedLine.slice('trusted comment: '.length),
    global
  }
}

/** A versão gravada no comentário confiável (`…\tversion:0.6.0`), ou `null`. */
export function signedVersion(trusted) {
  const field = String(trusted).split('\t').find((f) => f.startsWith('version:'))
  return field ? field.slice('version:'.length) : null
}

/**
 * Confere que `sig` (o texto do `.sig`) assina `bytes` com a chave `pubkey` (o texto do `tauri.conf.json`). Devolve
 * `null` se confere, ou o motivo em texto.
 */
export function checkSignature(bytes, sig, pubkey) {
  let parsed
  let pk
  try {
    parsed = parseSignature(sig)
    pk = parsePublicKey(pubkey)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  if (parsed.id !== pk.id) return `a assinatura é de outra chave (${parsed.id}; a do tauri.conf.json é ${pk.id})`
  const message = parsed.algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes
  if (!verify(null, message, pk.key, parsed.signature)) return 'a assinatura não confere com o arquivo'
  const covered = Buffer.concat([parsed.signature, Buffer.from(parsed.trusted, 'utf8')])
  if (!verify(null, covered, pk.key, parsed.global)) return 'o comentário confiável da assinatura não confere'
  return null
}
