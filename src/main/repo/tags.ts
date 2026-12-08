import type { Db } from '../db/connection'
import { TAG_MAX } from '@shared/limits'
import { ValidationError } from '@shared/validate'
import { NotFoundError } from './errors'

/** Já existe outra etiqueta com o nome pedido (sem diferenciar maiúsculas): renomear exige juntar. */
export class TagExistsError extends Error {
  constructor(public existing: string) {
    super(`Já existe a etiqueta “${existing}”`)
    this.name = 'TagExistsError'
  }
}

interface TagRow {
  id: number
  name: string
}

const lower = (s: string) => s.toLocaleLowerCase('pt-BR')

/** A etiqueta pelo nome, sem diferenciar maiúsculas (inclusive acentuadas), como no resto do app. */
function find(db: Db, name: string): TagRow | undefined {
  const key = lower(name.trim())
  return db.all<TagRow>('SELECT id, name FROM tags').find((t) => lower(t.name) === key)
}

/** Etiquetas em uso, em ordem alfabética, com quantos lançamentos cada uma tem. */
export function listTagsWithUsage(db: Db): { name: string; count: number }[] {
  return db.all<{ name: string; count: number }>(
    `SELECT g.name, COUNT(*) AS count FROM tags g JOIN transaction_tags tt ON tt.tag_id = g.id
     GROUP BY g.id ORDER BY g.name COLLATE NOCASE`
  )
}

/**
 * Renomeia em todos os lançamentos. Se o novo nome já é de outra etiqueta, só com `merge`: os
 * lançamentos passam para ela (sem repetir no mesmo lançamento) e a antiga some.
 */
export function renameTag(db: Db, from: string, to: string, merge = false): { merged: boolean } {
  return db.transaction(() => {
    const name = to.trim()
    if (name.length < 1 || name.length > TAG_MAX) throw new ValidationError(['nome'])
    const source = find(db, from)
    if (!source) throw new NotFoundError('Etiqueta')
    const target = find(db, name)
    if (!target || target.id === source.id) {
      db.run('UPDATE tags SET name = ? WHERE id = ?', name, source.id)
      return { merged: false }
    }
    if (!merge) throw new TagExistsError(target.name)
    db.run(
      `INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id)
       SELECT transaction_id, ? FROM transaction_tags WHERE tag_id = ?`,
      target.id,
      source.id
    )
    db.run('DELETE FROM transaction_tags WHERE tag_id = ?', source.id)
    db.run('DELETE FROM tags WHERE id = ?', source.id)
    return { merged: true }
  })
}

/** Tira a etiqueta de todos os lançamentos (que continuam lá) e a apaga. Devolve quantos eram. */
export function removeTag(db: Db, name: string): { count: number } {
  return db.transaction(() => {
    const tag = find(db, name)
    if (!tag) throw new NotFoundError('Etiqueta')
    const { changes } = db.run('DELETE FROM transaction_tags WHERE tag_id = ?', tag.id)
    db.run('DELETE FROM tags WHERE id = ?', tag.id)
    return { count: changes }
  })
}
