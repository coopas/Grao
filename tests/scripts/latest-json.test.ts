import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
// @ts-expect-error módulo .mjs sem tipos (scripts/ é JavaScript puro)
import { latestJson, PLATFORMS, pubDate, readSignatures, versionOf } from '../../scripts/latest-json.mjs'
// @ts-expect-error módulo .mjs sem tipos (scripts/ é JavaScript puro)
import { checkSignature, parsePublicKey } from '../../scripts/updater-sig.mjs'

// O latest.json do atualizador (scripts/latest-json.mjs) e a conferência das assinaturas minisign
// (scripts/updater-sig.mjs), com uma chave de teste gerada aqui: a chave de verdade nunca entra num teste.

/** Uma chave minisign de teste: o texto da chave pública (como no tauri.conf.json) e quem assina. */
function testKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const id = randomBytes(8)
  const pub = `untrusted comment: minisign public key: TESTE\n${Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64')}\n`
  return {
    pubkey: Buffer.from(pub).toString('base64'),
    /** O texto de um `.sig` do Tauri: base64 da assinatura minisign (o BLAKE2b-512 do arquivo, algoritmo "ED"). */
    sign(bytes: Buffer, trusted = 'timestamp:1\tfile:x\tversion:0.6.0'): string {
      const signature = sign(null, createHash('blake2b512').update(bytes).digest(), privateKey)
      const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey)
      const text =
        'untrusted comment: signature from tauri secret key\n' +
        `${Buffer.concat([Buffer.from('ED'), id, signature]).toString('base64')}\n` +
        `trusted comment: ${trusted}\n${global.toString('base64')}\n`
      return Buffer.from(text).toString('base64')
    }
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'grao-latest-'))
  dirs.push(dir)
  return dir
}

test('a chave pública do tauri.conf.json é a do Grão', () => {
  const conf = JSON.parse(readFileSync(join(__dirname, '..', '..', 'src-tauri', 'tauri.conf.json'), 'utf8'))
  expect(parsePublicKey(conf.plugins.updater.pubkey).id).toBe('54FA82D70A1162AE')
})

test('a assinatura confere com o arquivo e a chave, e só com eles', () => {
  const key = testKey()
  const bytes = Buffer.from('o instalador')
  const sig = key.sign(bytes)
  expect(checkSignature(bytes, sig, key.pubkey)).toBeNull()
  expect(checkSignature(Buffer.from('outro instalador'), sig, key.pubkey)).toBe('a assinatura não confere com o arquivo')
  expect(checkSignature(bytes, sig, testKey().pubkey)).toMatch(/^a assinatura é de outra chave/)
  expect(checkSignature(bytes, 'não é base64 de nada', key.pubkey)).toMatch(/formato minisign/)
  // O comentário confiável mexido não passa.
  const text = Buffer.from(sig, 'base64').toString('utf8').replace('version:0.6.0', 'version:9.9.9')
  expect(checkSignature(bytes, Buffer.from(text).toString('base64'), key.pubkey)).toBe('o comentário confiável da assinatura não confere')
})

test('a versão vem da tag', () => {
  expect(versionOf('v0.6.0')).toBe('0.6.0')
  expect(versionOf('v1.0.0-beta.1')).toBe('1.0.0-beta.1')
  for (const bad of ['0.6.0', 'v0.6', 'v0.6.0 ', 'vx.y.z', '']) expect(() => versionOf(bad), bad).toThrow(/não é v<versão>/)
})

test('a data sai em RFC 3339, UTC, sem frações', () => {
  expect(pubDate(new Date(Date.UTC(2026, 11, 11, 15, 4, 5, 678)))).toBe('2026-12-11T15:04:05Z')
})

test('o latest.json tem a versão, as notas, a data e as duas plataformas', () => {
  const latest = latestJson({
    tag: 'v0.6.0',
    notes: '\nO Grão 0.6.0 se atualiza sozinho.\n',
    date: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
    signatures: { 'windows-x86_64': ' AAAA\n', 'linux-x86_64': 'BBBB' }
  })
  expect(latest).toEqual({
    version: '0.6.0',
    notes: 'O Grão 0.6.0 se atualiza sozinho.',
    pub_date: '2026-12-11T12:00:00Z',
    platforms: {
      'windows-x86_64': {
        signature: 'AAAA',
        url: 'https://github.com/coopas/Grao/releases/download/v0.6.0/Grao-0.6.0-instalador.exe'
      },
      'linux-x86_64': {
        signature: 'BBBB',
        url: 'https://github.com/coopas/Grao/releases/download/v0.6.0/Grao-0.6.0-linux-x86_64.AppImage'
      }
    }
  })
  expect(() => latestJson({ tag: 'v0.6.0', notes: '', date: new Date(), signatures: { 'windows-x86_64': 'A' } })).toThrow(
    'falta a assinatura de linux-x86_64'
  )
})

test('os pacotes e os .sig da pasta são lidos e conferidos', () => {
  const key = testKey()
  const dir = tempDir()
  const names = Object.values(PLATFORMS).map((name) => (name as (v: string) => string)('0.6.0'))
  expect(names).toEqual(['Grao-0.6.0-instalador.exe', 'Grao-0.6.0-linux-x86_64.AppImage'])
  expect(() => readSignatures(dir, '0.6.0', key.pubkey)).toThrow('falta Grao-0.6.0-instalador.exe')
  for (const name of names) writeFileSync(join(dir, name), `bytes de ${name}`)
  expect(() => readSignatures(dir, '0.6.0', key.pubkey)).toThrow(/falta Grao-0\.6\.0-instalador\.exe\.sig .*TAURI_SIGNING_PRIVATE_KEY/)
  for (const name of names) writeFileSync(join(dir, `${name}.sig`), `${key.sign(Buffer.from(`bytes de ${name}`))}\n`)
  const { signatures } = readSignatures(dir, '0.6.0', key.pubkey)
  expect(Object.keys(signatures)).toEqual(['windows-x86_64', 'linux-x86_64'])
  expect(checkSignature(Buffer.from('bytes de Grao-0.6.0-instalador.exe'), signatures['windows-x86_64'], key.pubkey)).toBeNull()
  // Assinado por outra chave (o secret trocado): para aqui.
  expect(() => readSignatures(dir, '0.6.0', testKey().pubkey)).toThrow(/Grao-0\.6\.0-instalador\.exe\.sig: a assinatura é de outra chave/)
  // Assinado para outra versão (o pacote de uma versão anterior): para aqui.
  writeFileSync(join(dir, `${names[0]}.sig`), key.sign(Buffer.from(`bytes de ${names[0]}`), 'timestamp:1\tfile:x\tversion:0.5.0'))
  expect(() => readSignatures(dir, '0.6.0', key.pubkey)).toThrow('Grao-0.6.0-instalador.exe.sig: assinado para a versão 0.5.0, não 0.6.0')
  writeFileSync(join(dir, `${names[0]}.sig`), key.sign(Buffer.from(`bytes de ${names[0]}`)))
  // Um pacote trocado depois de assinado também.
  writeFileSync(join(dir, names[1]), 'outros bytes')
  expect(() => readSignatures(dir, '0.6.0', key.pubkey)).toThrow('Grao-0.6.0-linux-x86_64.AppImage.sig: a assinatura não confere com o arquivo')
})
