import type { Db } from '../db/connection'
import type { Category } from '@shared/types'
import { InvalidDestinationError, NotFoundError } from './errors'
import { CATEGORY_KINDS, ValidationError, validateCategoryName, type CategoryError } from '@shared/validate'

interface CategoryRow { id: number; name: string; kind: Category['kind']; parent_id: number | null; art_key: string | null; archived: number }

const toCategory = (r: CategoryRow): Category => ({
  id: r.id, name: r.name, kind: r.kind, parentId: r.parent_id, artKey: r.art_key, archived: r.archived === 1
})

const COLUMNS = 'id, name, kind, parent_id, art_key, archived'

/** O que depende de uma categoria: lançamentos, subcategorias e contas fixas (recorrências, encerradas inclusive). */
export interface CategoryUsage { transactions: number; children: number; recurrences: number }

export class CategoryInUseError extends Error {
  constructor(public usage: CategoryUsage) {
    super(`Categoria em uso por ${usage.transactions + usage.children + usage.recurrences} item(ns)`)
    this.name = 'CategoryInUseError'
  }
}

export function listCategories(db: Db): Category[] {
  return db.all<CategoryRow>(`SELECT ${COLUMNS} FROM categories ORDER BY id`).map(toCategory)
}

function getCategory(db: Db, id: number): Category {
  const r = db.get<CategoryRow>(`SELECT ${COLUMNS} FROM categories WHERE id = ?`, id)
  if (!r) throw new NotFoundError('Categoria')
  return toCategory(r)
}

/** Sobe a cadeia de mães de `start` (inclusive) e diz se passa por `ancestorId`. */
function isSelfOrDescendantOf(db: Db, start: CategoryRow, ancestorId: number): boolean {
  const seen = new Set<number>()
  let cur: CategoryRow | undefined = start
  while (cur && !seen.has(cur.id)) {
    if (cur.id === ancestorId) return true
    seen.add(cur.id)
    cur = cur.parent_id == null ? undefined : db.get<CategoryRow>(`SELECT ${COLUMNS} FROM categories WHERE id = ?`, cur.parent_id)
  }
  return false
}

/**
 * A mãe precisa existir, ser do mesmo tipo e não pode ser a própria categoria nem uma descendente
 * dela. A árvore tem dois níveis: a mãe é uma categoria principal, e quem já tem filhas não ganha mãe.
 */
function parentErrors(db: Db, kind: string, parentId: number | null, selfId?: number): CategoryError[] {
  if (parentId == null) return []
  if (!Number.isInteger(parentId)) return ['pai']
  const parent = db.get<CategoryRow>(`SELECT ${COLUMNS} FROM categories WHERE id = ?`, parentId)
  if (!parent || parent.kind !== kind) return ['pai']
  if (selfId !== undefined && isSelfOrDescendantOf(db, parent, selfId)) return ['pai']
  if (parent.parent_id !== null) return ['pai']
  if (selfId !== undefined && db.get('SELECT 1 FROM categories WHERE parent_id = ? LIMIT 1', selfId) !== undefined) return ['pai']
  return []
}

export function createCategory(db: Db, i: Omit<Category, 'id' | 'archived'>): Category {
  const errors: CategoryError[] = [...validateCategoryName(i.name)]
  if (!(CATEGORY_KINDS as readonly string[]).includes(i.kind)) errors.push('pai')
  else errors.push(...parentErrors(db, i.kind, i.parentId ?? null))
  if (errors.length) throw new ValidationError(errors)
  const r = db.run(
    'INSERT INTO categories (name, kind, parent_id, art_key) VALUES (?, ?, ?, ?)',
    i.name.trim(), i.kind, i.parentId ?? null, i.artKey ?? null
  )
  return getCategory(db, r.lastInsertRowid)
}

/** Só `name`, `parentId`, `artKey` e `archived` são aceitos; outras chaves (inclusive `kind`) são ignoradas. */
export function updateCategory(db: Db, id: number, patch: Partial<Omit<Category, 'id' | 'kind'>>): Category {
  const current = getCategory(db, id)
  const next = {
    name: patch.name !== undefined ? patch.name : current.name,
    parentId: patch.parentId !== undefined ? patch.parentId : current.parentId,
    artKey: patch.artKey !== undefined ? patch.artKey : current.artKey,
    archived: patch.archived !== undefined ? Boolean(patch.archived) : current.archived
  }
  // A mãe só é conferida quando muda: um dado antigo fora da regra ainda pode ser renomeado ou arquivado.
  const parentChanged = next.parentId !== current.parentId
  const errors = [...validateCategoryName(next.name), ...(parentChanged ? parentErrors(db, current.kind, next.parentId, id) : [])]
  if (errors.length) throw new ValidationError(errors)
  db.run(
    'UPDATE categories SET name = ?, parent_id = ?, art_key = ?, archived = ? WHERE id = ?',
    next.name.trim(), next.parentId, next.artKey, next.archived ? 1 : 0, id
  )
  return getCategory(db, id)
}

/**
 * Arquiva ou restaura numa transação só. Arquivar uma mãe leva as subcategorias ativas junto;
 * restaurar uma subcategoria cuja mãe está arquivada restaura a mãe também.
 */
export function setCategoryArchived(db: Db, id: number, archived: boolean): void {
  db.transaction(() => {
    const cat = getCategory(db, id)
    db.run('UPDATE categories SET archived = ? WHERE id = ?', archived ? 1 : 0, id)
    if (archived) db.run('UPDATE categories SET archived = 1 WHERE parent_id = ?', id)
    else if (cat.parentId !== null) db.run('UPDATE categories SET archived = 0 WHERE id = ?', cat.parentId)
  })
}

const count = (db: Db, sql: string, id: number) => db.get<{ n: number }>(sql, id)!.n

/** Quantos lançamentos, subcategorias e contas fixas dependem da categoria (o que a exclusão precisaria mover). */
export function categoryUsage(db: Db, id: number): CategoryUsage {
  getCategory(db, id)
  return usageOf(db, id)
}

function usageOf(db: Db, id: number): CategoryUsage {
  return {
    transactions: count(db, 'SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?', id),
    children: count(db, 'SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?', id),
    recurrences: count(db, 'SELECT COUNT(*) AS n FROM recurrences WHERE category_id = ?', id)
  }
}

export function removeCategory(db: Db, id: number, moveToId?: number): void {
  db.transaction(() => {
    const cat = getCategory(db, id)
    const usage = usageOf(db, id)
    const childCount = usage.children
    if (moveToId === undefined) {
      if (usage.transactions + usage.children + usage.recurrences > 0) throw new CategoryInUseError(usage)
    } else {
      const targetRow = db.get<CategoryRow>(`SELECT ${COLUMNS} FROM categories WHERE id = ?`, moveToId)
      // o destino não pode ser a própria categoria nem descendente dela (as filhas passariam a ficar sob si mesmas)
      if (!targetRow || targetRow.kind !== cat.kind || isSelfOrDescendantOf(db, targetRow, id)) throw new InvalidDestinationError()
      // a árvore tem dois níveis: filhas só podem passar para uma categoria principal
      if (childCount > 0 && targetRow.parent_id !== null) throw new InvalidDestinationError()
      db.run('UPDATE transactions SET category_id = ? WHERE category_id = ?', moveToId, id)
      db.run('UPDATE categories SET parent_id = ? WHERE parent_id = ?', moveToId, id)
      db.run('UPDATE recurrences SET category_id = ? WHERE category_id = ?', moveToId, id)
    }
    db.run('DELETE FROM categories WHERE id = ?', id)
  })
}
