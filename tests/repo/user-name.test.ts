import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
// @ts-expect-error módulo .mjs sem tipos (scripts/ é JavaScript puro)
import { countUserPaths, userPathPatterns } from '../../scripts/user-paths.mjs'

// Nenhum arquivo versionado tem o caminho da pasta do usuário de quem roda os testes (algo copiado da máquina, como
// `C:\Users\<nome>\AppData\...`). Os nomes são lidos na hora (o do login e o da pasta do perfil) e nunca escritos
// aqui; só um caminho conta (`Users\<nome>`, `Users/<nome>`, `/home/<nome>`), sem diferenciar maiúsculas, em
// UTF-8 e em UTF-16LE: um login que é uma palavra comum não acusa à toa. Fora de um repositório git, não há o que
// conferir. A mesma regra vale para os binários de release em scripts/dist.mjs.

const root = join(__dirname, '..', '..')

function trackedFiles(): string[] | null {
  if (!existsSync(join(root, '.git'))) return null
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean)
}

test('o caminho da pasta do usuário desta máquina não está em nenhum arquivo versionado', () => {
  const files = trackedFiles()
  if (files === null) return
  const patterns = userPathPatterns() as string[]
  const hits = files.filter((file) => {
    const path = join(root, file)
    if (!existsSync(path) || !statSync(path).isFile()) return false
    return (countUserPaths(readFileSync(path), patterns) as number) > 0
  })
  // A mensagem lista os arquivos, não o nome.
  expect(hits, 'arquivos versionados com o caminho da pasta do usuário desta máquina').toEqual([])
}, 30_000)

test('o padrão acha o caminho em qualquer estilo e maiúscula, e não acusa a palavra solta', () => {
  const patterns = ['users\\maria', 'users/maria', 'users\\\\maria', '/home/maria']
  const n = (text: string, enc: BufferEncoding = 'utf8') => countUserPaths(Buffer.from(text, enc), patterns) as number
  expect(n('C:\\USERS\\Maria\\x')).toBe(1)
  expect(n('c:/users/maria/x')).toBe(1)
  expect(n('"C:\\\\Users\\\\maria\\\\x"')).toBe(1)
  expect(n('/home/maria/x')).toBe(1)
  expect(n('C:\\Users\\Maria\\x', 'utf16le')).toBe(1)
  expect(n('a maria comprou pão')).toBe(0)
})
