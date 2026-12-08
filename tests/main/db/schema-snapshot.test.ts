import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { referenceSchema } from '../../../src/main/db/schema'

// O texto do esquema que as migrações publicadas criam, preso num arquivo do repositório.
//
// Se este teste falhar, alguém mudou o texto de uma migração já publicada. Isso é proibido: o texto guardado
// nos bancos das pessoas não muda junto, e a importação compara esse texto (uma diferença só de texto ainda
// entra, mas cada uma é um caso a mais para manter). Desfaça a mudança e ponha o que precisa numa migração
// NOVA (003, 004...). Só atualize `schema.snapshot.txt` junto com uma migração nova, e nunca para "consertar"
// uma diferença numa migração antiga.

test('o esquema das migrações publicadas não muda de texto', () => {
  const snapshot = readFileSync(join(__dirname, '..', '..', '..', 'conformance', 'schema.snapshot.txt'), 'utf8').replace(/\r\n/g, '\n').trimEnd()
  expect(referenceSchema().join('\n')).toBe(snapshot)
})
