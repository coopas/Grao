import { openDb, type Db } from './connection'
import { MIGRATIONS, migrate, type Migration } from './migrate'

// Forma do banco, comparada com a que as migrações do app dão a um banco novo (em `:memory:`). Um arquivo com
// o carimbo e a versão do Grão mas outra forma não é um banco do Grão.
//
// Dois níveis:
// - Estrutura (`structureProblem`): as tabelas (nem a mais, nem a menos), as colunas de cada uma (nome, tipo,
//   NOT NULL, posição na chave primária), os índices criados pelas migrações (colunas, único, parcial) e
//   nenhum gatilho nem visão (as migrações não criam nenhum; se um dia criarem, valem pelo texto). Restrições
//   (CHECK, chaves estrangeiras, UNIQUE de tabela) ficam de fora: o texto delas mudou numa versão de
//   desenvolvimento (cf61eab → 14c0988), e um banco desse intervalo é do Grão. É o que a abertura confere:
//   ela nunca deixa a pessoa de fora por causa de texto.
// - Texto (`schemaProblem`): o `sql` de cada objeto, normalizado, igual ao da referência. Não decide nada na
//   abertura nem na importação: a importação confere a estrutura do arquivo e copia só as linhas para um banco
//   novo criado pelas migrações (`backup/rebuild.ts`), então o texto do banco que entra é sempre o da referência
//   (os testes conferem isso com esta função).
//
// Objetos internos do SQLite que ficam de fora: as tabelas `sqlite_sequence`, `sqlite_stat1` e `sqlite_stat4`
// e os índices automáticos `sqlite_autoindex_*`. Qualquer outro objeto com nome `sqlite_` (um gatilho posto
// pelo `writable_schema`, por exemplo) conta, e é recusado.

const INTERNAL_TABLES = new Set(['sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4'])

interface MasterRow { type: string; name: string; tbl_name: string; sql: string | null }

const isInternal = (r: Pick<MasterRow, 'type' | 'name'>): boolean =>
  (r.type === 'table' && INTERNAL_TABLES.has(r.name)) || (r.type === 'index' && r.name.startsWith('sqlite_autoindex_'))

function master(db: Pick<Db, 'all'>): MasterRow[] {
  return db.all<MasterRow>('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').filter((r) => !isInternal(r))
}

/** `sql` sem diferenças que não mudam nada: espaços, aspas em nomes simples, espaço em volta de ( ) e vírgula. */
const normalized = (sql: string | null): string =>
  (sql ?? '').replace(/"(\w+)"/g, '$1').replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim()

/** Nome entre aspas para um PRAGMA (o nome vem do próprio arquivo, que pode ter sido mexido). */
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

/** Retrato pelo texto: uma linha por objeto, em ordem. */
export function schemaOf(db: Pick<Db, 'all'>): string[] {
  return master(db).map((r) => `${r.type} ${r.name} on ${r.tbl_name}: ${normalized(r.sql)}`)
}

/** Retrato pela estrutura: tabelas e colunas, índices das migrações, gatilhos e visões. */
export function structureOf(db: Pick<Db, 'all'>): string[] {
  const out: string[] = []
  for (const r of master(db)) {
    if (r.type === 'table') {
      const cols = db.all<{ name: string; type: string; notnull: number; pk: number; hidden: number }>(`PRAGMA table_xinfo(${ident(r.name)})`)
      out.push(`table ${r.name}: ${cols.map((c) => `${c.name} ${c.type.toUpperCase()}${c.notnull ? ' NOT NULL' : ''}${c.pk ? ` pk${c.pk}` : ''}${c.hidden ? ` hidden${c.hidden}` : ''}`).join(', ')}`)
    } else if (r.type === 'index') {
      const info = db.all<{ name: string; unique: number; partial: number }>(`PRAGMA index_list(${ident(r.tbl_name)})`).find((i) => i.name === r.name)
      const cols = db.all<{ name: string | null; desc: number; key: number }>(`PRAGMA index_xinfo(${ident(r.name)})`)
        .filter((c) => c.key === 1).map((c) => `${c.name ?? '<expr>'}${c.desc ? ' desc' : ''}`)
      out.push(`index ${r.name} on ${r.tbl_name}(${cols.join(', ')})${info?.unique ? ' unique' : ''}${info?.partial ? ` where ${normalized(r.sql).replace(/^.*\bWHERE\b/i, '')}` : ''}`)
    } else {
      // Gatilhos e visões não têm forma além do texto (e as migrações não criam nenhum).
      out.push(`${r.type} ${r.name} on ${r.tbl_name}: ${normalized(r.sql)}`)
    }
  }
  return out.sort()
}

const references = new WeakMap<Migration[], { text: string[]; structure: string[] }>()

function reference(migrations: Migration[]): { text: string[]; structure: string[] } {
  let ref = references.get(migrations)
  if (!ref) {
    const mem = openDb(':memory:')
    try {
      migrate(mem, migrations)
      ref = { text: schemaOf(mem), structure: structureOf(mem) }
    } finally {
      mem.close()
    }
    references.set(migrations, ref)
  }
  return ref
}

/** A forma pelo texto que as migrações dão a um banco novo (feita uma vez por lista de migrações). */
export const referenceSchema = (migrations: Migration[] = MIGRATIONS): string[] => reference(migrations).text
/** A forma pela estrutura que as migrações dão a um banco novo. */
export const referenceStructure = (migrations: Migration[] = MIGRATIONS): string[] => reference(migrations).structure

function compare(expectedList: string[], actualList: string[]): string | null {
  const expected = new Set(expectedList)
  const actual = new Set(actualList)
  const missing = [...expected].filter((s) => !actual.has(s))
  const extra = [...actual].filter((s) => !expected.has(s))
  if (!missing.length && !extra.length) return null
  const short = (list: string[]) => list.slice(0, 5).map((s) => s.slice(0, 160)).join(' | ')
  return [missing.length ? `faltando ou diferente: ${short(missing)}` : '', extra.length ? `a mais ou diferente: ${short(extra)}` : '']
    .filter(Boolean).join('; ')
}

/** O texto do esquema difere da referência (banco já na versão mais recente)? Em texto para o log; `null` se igual. */
export function schemaProblem(db: Pick<Db, 'all'>, migrations: Migration[] = MIGRATIONS): string | null {
  return compare(referenceSchema(migrations), schemaOf(db))
}

/** A estrutura difere da referência (tabela, coluna, índice, gatilho ou visão)? Em texto para o log; `null` se igual. */
export function structureProblem(db: Pick<Db, 'all'>, migrations: Migration[] = MIGRATIONS): string | null {
  return compare(referenceStructure(migrations), structureOf(db))
}
