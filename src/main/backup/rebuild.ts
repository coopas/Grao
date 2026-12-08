import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Db } from '../db/connection'
import { MIGRATIONS, migrate } from '../db/migrate'
import { ExpectedError } from '../repo/errors'
import { badColumn } from './columns'
import { openReadOnly } from './files'

// Importar os DADOS, não o esquema. O banco que entra no lugar do vivo é sempre criado pelas migrações do
// próprio app; o arquivo do backup só entrega as linhas. Assim nenhuma restrição, padrão, ordenação (collate)
// ou chave estrangeira escrita no arquivo (mexido, estragado ou de uma versão de desenvolvimento) vale depois
// da importação: valem as de hoje, e uma linha que não passa nelas faz a importação inteira falhar antes da
// troca (nunca uma importação pela metade, nunca linhas puladas).
//
// Nada do esquema do arquivo roda: quem chama já recusou qualquer gatilho ou visão e conferiu a estrutura
// (tabelas e colunas iguais às do app); as linhas saem por SELECTs simples, numa conexão só de leitura e
// imutável, com o modo defensivo do node:sqlite (padrão) e `trusted_schema` desligado (nenhuma função de
// esquema com efeito). Os SELECTs leem só colunas comuns (nenhuma gerada) em ordem de rowid.
//
// Cada valor de cada linha passa pelo tipo declarado da coluna (`COLUMN_SPEC`, em columns.ts) antes de entrar:
// o esquema do arquivo pode ter deixado texto numa coluna de inteiro, um número quebrado, bytes num texto ou
// uma data que não existe. Qualquer valor fora do tipo recusa o backup inteiro, antes da troca.

/** Nome de cada tabela para a mensagem (a pessoa não vê nomes em inglês). */
const TABLE_WORDS: Record<string, string> = {
  accounts: 'contas', categories: 'categorias', tags: 'etiquetas', transaction_tags: 'etiquetas dos lançamentos',
  settings: 'preferências', cards: 'cartões', invoices: 'faturas', recurrences: 'contas fixas',
  recurrence_amounts: 'valores das contas fixas', transactions: 'lançamentos'
}

/** O backup tem linhas que as regras de hoje recusam. */
export function unreadableData(table: string, cause?: unknown): ExpectedError {
  if (cause) console.error(`importação: linha recusada em ${table}`, cause)
  return new ExpectedError(
    `Este backup tem dados que o Grão não consegue ler (${TABLE_WORDS[table] ?? table}). Os seus dados atuais não foram alterados.`,
    ['dados-ilegiveis']
  )
}

/** O mínimo de `Db` que `migrate` usa, sobre uma conexão crua (para depois copiar com instruções preparadas). */
function asDb(raw: DatabaseSync): Db {
  const params = (p: unknown[]) => p as SQLInputValue[]
  return {
    exec: (sql) => raw.exec(sql),
    run: (sql, ...p) => {
      const r = raw.prepare(sql).run(...params(p))
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
    },
    get: <T>(sql: string, ...p: unknown[]) => raw.prepare(sql).get(...params(p)) as T | undefined,
    all: <T>(sql: string, ...p: unknown[]) => raw.prepare(sql).all(...params(p)) as T[],
    transaction: <T>(fn: () => T): T => {
      raw.exec('BEGIN')
      try {
        const out = fn()
        raw.exec('COMMIT')
        return out
      } catch (e) {
        raw.exec('ROLLBACK')
        throw e
      }
    },
    close: () => raw.close()
  }
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

interface TablePlan { name: string; columns: string[]; withRowid: boolean }

/**
 * Tabelas do banco novo em ordem de dependência (quem é referenciado vem antes), com as colunas comuns de
 * cada uma. `withRowid`: a tabela não tem `INTEGER PRIMARY KEY` (o id é o próprio rowid); o rowid é copiado à
 * parte para manter a mesma ordem.
 */
function plan(db: DatabaseSync): TablePlan[] {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all() as { name: string }[])
    .map((r) => r.name)
  const deps = new Map(names.map((n) => [n, new Set(
    (db.prepare(`PRAGMA foreign_key_list(${ident(n)})`).all() as { table: string }[]).map((f) => f.table).filter((t) => t !== n)
  )]))
  const ordered: string[] = []
  const visit = (n: string, seen: Set<string>) => {
    if (ordered.includes(n) || seen.has(n)) return
    seen.add(n)
    for (const d of deps.get(n) ?? []) if (deps.has(d)) visit(d, seen)
    ordered.push(n)
  }
  for (const n of names) visit(n, new Set())
  return ordered.map((name) => {
    const cols = db.prepare(`PRAGMA table_xinfo(${ident(name)})`).all() as { name: string; type: string; pk: number; hidden: number }[]
    const pk = cols.filter((c) => c.pk > 0)
    const aliasesRowid = pk.length === 1 && pk[0].type.toUpperCase() === 'INTEGER'
    return { name, columns: cols.filter((c) => c.hidden === 0).map((c) => c.name), withRowid: !aliasesRowid }
  })
}

/**
 * Cria `freshPath` pelas migrações do app e copia para ele as linhas de `stagedPath` (já conferido e migrado
 * à versão atual), tabela por tabela, numa transação só, com as chaves estrangeiras ligadas (conferidas no fim
 * da transação). Ids e rowids iguais; `settings` inteira (inclusive os contadores `interno.*`, cujo piso vale
 * no próximo uso). Lança `unreadableData` se alguma linha não passar nas regras de hoje.
 */
export function rebuildFromRows(stagedPath: string, freshPath: string): void {
  const fresh = new DatabaseSync(freshPath)
  try {
    fresh.exec('PRAGMA trusted_schema = OFF')
    fresh.exec('PRAGMA foreign_keys = ON')
    migrate(asDb(fresh), MIGRATIONS)
    const tables = plan(fresh)
    const source = openReadOnly(stagedPath)
    try {
      source.exec('PRAGMA trusted_schema = OFF')
      fresh.exec('BEGIN')
      try {
        // A migração 1 semeia as categorias: o banco novo fica vazio antes de receber as linhas do backup.
        fresh.exec('PRAGMA defer_foreign_keys = ON')
        for (const t of [...tables].reverse()) fresh.exec(`DELETE FROM ${ident(t.name)}`)
        for (const t of tables) {
          const cols = [...(t.withRowid ? ['rowid'] : []), ...t.columns.map(ident)]
          const read = source.prepare(`SELECT ${cols.join(', ')} FROM ${ident(t.name)} ORDER BY rowid`)
          const write = fresh.prepare(`INSERT INTO ${ident(t.name)} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
          // Texto com bytes que não são UTF-8 válido chega aqui já trocado pelo caractere de substituição (U+FFFD):
          // a linha entra legível, sem os bytes estragados, e não é recusada por isso.
          const rows = read.iterate() as Iterator<Record<string, unknown>>
          for (;;) {
            let next: IteratorResult<Record<string, unknown>>
            try {
              next = rows.next()
            } catch (e) {
              // Inteiro além de ±(2^53−1): o node:sqlite não lê como número; é um valor fora do tipo, não falha de disco.
              if ((e as { code?: unknown }).code === 'ERR_OUT_OF_RANGE') throw unreadableData(t.name, e)
              throw e
            }
            if (next.done) break
            const row = next.value
            const bad = badColumn(t.name, row)
            if (bad !== null) throw unreadableData(t.name, new Error(`coluna ${bad} fora do tipo declarado`))
            try {
              write.run(...(Object.values(row) as SQLInputValue[]))
            } catch (e) {
              throw unreadableData(t.name, e)
            }
          }
        }
        // Categorias: dois níveis, como o app deixa (a mãe é uma categoria principal); isso também recusa ciclos.
        const deep = fresh.prepare('SELECT c.id FROM categories c JOIN categories p ON p.id = c.parent_id WHERE p.parent_id IS NOT NULL LIMIT 1').get()
        if (deep) throw unreadableData('categories', new Error('categoria com mais de dois níveis (ou em ciclo)'))
        const broken = fresh.prepare('PRAGMA foreign_key_check').all() as { table: string }[]
        if (broken.length) throw unreadableData(broken[0].table, new Error(`chave estrangeira quebrada (${broken.length})`))
        fresh.exec('COMMIT')
      } catch (e) {
        try {
          fresh.exec('ROLLBACK')
        } catch {
          // o erro original é o que importa
        }
        throw e
      }
    } finally {
      source.close()
    }
    const check = fresh.prepare('PRAGMA integrity_check(1)').all() as { integrity_check: string }[]
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('o banco novo não passou na verificação')
  } finally {
    fresh.close()
  }
}
