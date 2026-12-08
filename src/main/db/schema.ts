import { openDb, type Db } from './connection'
import { MIGRATIONS, migrate, type Migration } from './migrate'

// Forma do banco: o que está em `sqlite_master` (tabelas, índices, gatilhos e visões; os internos
// `sqlite_*` ficam de fora), comparado com o que as migrações do app criam num banco novo. Um arquivo com o
// carimbo e a versão do Grão mas outra forma (tabela faltando, coluna faltando, gatilho, visão, tabela ou
// índice a mais) não é um banco do Grão: não entra no lugar dos dados e não abre como se estivesse bem.
//
// Comparação pelo texto do `sql` normalizado (espaços, aspas em nomes simples e espaços em volta de
// parênteses e vírgulas). Dá certo porque todo banco do Grão chega à versão atual pelas mesmas migrações,
// na mesma ordem (um banco novo também roda a 1 e depois a 2), então o `sql` guardado é o mesmo texto.

/** `sql` de `sqlite_master` sem diferenças que não mudam nada (espaços, aspas em nomes simples). */
const normalized = (sql: string | null): string =>
  (sql ?? '').replace(/"(\w+)"/g, '$1').replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim()

/** Retrato da forma do banco: uma linha por objeto, em ordem. */
export function schemaOf(db: Pick<Db, 'all'>): string[] {
  return db.all<{ type: string; name: string; tbl_name: string; sql: string | null }>(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name"
  ).map((r) => `${r.type} ${r.name} on ${r.tbl_name}: ${normalized(r.sql)}`)
}

const references = new WeakMap<Migration[], string[]>()

/** A forma que as migrações dão a um banco novo (feita uma vez por lista de migrações). */
export function referenceSchema(migrations: Migration[] = MIGRATIONS): string[] {
  let ref = references.get(migrations)
  if (!ref) {
    const mem = openDb(':memory:')
    try {
      migrate(mem, migrations)
      ref = schemaOf(mem)
    } finally {
      mem.close()
    }
    references.set(migrations, ref)
  }
  return ref
}

/**
 * O que difere da forma esperada (banco já na versão mais recente), em texto para o log; `null` se a forma
 * é a do Grão.
 */
export function schemaProblem(db: Pick<Db, 'all'>, migrations: Migration[] = MIGRATIONS): string | null {
  const expected = new Set(referenceSchema(migrations))
  const actual = new Set(schemaOf(db))
  const missing = [...expected].filter((s) => !actual.has(s))
  const extra = [...actual].filter((s) => !expected.has(s))
  if (!missing.length && !extra.length) return null
  const short = (list: string[]) => list.slice(0, 5).map((s) => s.slice(0, 120)).join(' | ')
  return [missing.length ? `faltando ou diferente: ${short(missing)}` : '', extra.length ? `a mais ou diferente: ${short(extra)}` : '']
    .filter(Boolean).join('; ')
}
