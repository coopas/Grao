// O caminho da pasta do usuário desta máquina, procurado nos bytes de um arquivo (o executável de release em
// scripts/dist.mjs, os arquivos versionados em tests/repositorio/user-name.test.ts). Os nomes vêm na hora, nunca escritos
// num arquivo: o do login (`os.userInfo().username`) e o da pasta do perfil (`basename(os.homedir())`, que pode
// ser outro e com outras maiúsculas). Só um caminho conta (`Users\<nome>`, `Users/<nome>`, `Users\\<nome>`,
// `/home/<nome>`), sem diferenciar maiúsculas, em UTF-8 e em UTF-16LE: um login que é uma palavra comum (`grao`,
// `conta`) não acusa à toa.

import { homedir, userInfo } from 'node:os'
import { basename } from 'node:path'

/** Os padrões procurados, em minúsculas. */
export function userPathPatterns() {
  const names = new Set([userInfo().username, basename(homedir())].filter(Boolean).map((n) => n.toLowerCase()))
  return [...names].flatMap((n) => [`users\\${n}`, `users/${n}`, `users\\\\${n}`, `/home/${n}`])
}

/** Quantas vezes algum padrão aparece nos bytes (UTF-8/latin1 e UTF-16LE), sem diferenciar maiúsculas. */
export function countUserPaths(bytes, patterns = userPathPatterns()) {
  const texts = [bytes.toString('latin1').toLowerCase(), bytes.toString('utf16le').toLowerCase()]
  // Os padrões em latin1: os bytes UTF-8 de um nome com acento, como o texto latin1 acima os mostra.
  const asLatin1 = patterns.map((p) => Buffer.from(p, 'utf8').toString('latin1'))
  let n = 0
  for (const [i, text] of texts.entries()) {
    for (const p of i === 0 ? asLatin1 : patterns) {
      for (let at = text.indexOf(p); at !== -1; at = text.indexOf(p, at + 1)) n++
    }
  }
  return n
}
