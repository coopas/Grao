import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// Nenhum arquivo do repositório tem o nome do usuário do Windows de quem roda os testes (um caminho copiado da
// máquina, como `C:\Users\<nome>\AppData\...`). O nome é lido na hora (`os.userInfo().username`) e nunca escrito
// aqui. Regra para não acusar à toa em outra máquina: nomes com menos de 4 caracteres e nomes genéricos (abaixo)
// não são procurados. Procura os bytes em UTF-8 e em UTF-16LE em todo arquivo versionado (`git ls-files`); fora de
// um repositório git, não há o que conferir. O mesmo nome é conferido nos binários de release por scripts/dist.mjs.

const GENERIC = new Set(['user', 'users', 'usuario', 'admin', 'administrator', 'administrador', 'owner', 'root', 'guest', 'test', 'teste', 'runner', 'build', 'builder', 'default', 'public', 'docker', 'vagrant', 'ubuntu'])
const root = join(__dirname, '..', '..')

function trackedFiles(): string[] | null {
  if (!existsSync(join(root, '.git'))) return null
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean)
}

test('o nome do usuário da máquina não está em nenhum arquivo versionado', () => {
  const name = userInfo().username
  const files = trackedFiles()
  if (name.length < 4 || GENERIC.has(name.toLowerCase()) || files === null) return
  const needles = [Buffer.from(name, 'utf8'), Buffer.from(name, 'utf16le')]
  const hits = files.filter((file) => {
    const path = join(root, file)
    if (!existsSync(path) || !statSync(path).isFile()) return false
    const bytes = readFileSync(path)
    return needles.some((needle) => bytes.includes(needle))
  })
  // A mensagem lista os arquivos, não o nome.
  expect(hits, 'arquivos versionados com o nome do usuário desta máquina').toEqual([])
}, 30_000)
