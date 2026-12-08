import { Shapes } from 'lucide-react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import type { Account, Category, CategoryKind, Transaction } from '@shared/types'
import type { PickerOption } from '../../ui/Picker'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'

const ART_SET = new Set<string>(ART_KEYS)

export function categoryArt(category: Category | undefined, all: Category[]): ArtKey | undefined {
  if (!category) return undefined
  if (category.artKey && ART_SET.has(category.artKey)) return category.artKey as ArtKey
  const parent = category.parentId == null ? undefined : all.find((c) => c.id === category.parentId)
  return parent?.artKey && ART_SET.has(parent.artKey) ? (parent.artKey as ArtKey) : undefined
}

export const CATEGORY_ICON = Shapes

/**
 * Categorias do tipo pedido, cada mãe seguida das suas subcategorias (recuadas).
 * Arquivadas ficam de fora, menos a que o lançamento em edição já usa.
 */
export function categoryOptions(categories: Category[], kind: CategoryKind, keepId?: number | null): PickerOption<number>[] {
  const visible = (c: Category) => c.kind === kind && (!c.archived || c.id === keepId)
  const option = (c: Category, depth: 0 | 1): PickerOption<number> => ({
    value: c.id,
    label: c.name,
    art: categoryArt(c, categories),
    icon: CATEGORY_ICON,
    depth,
    hint: c.archived ? 'arquivada' : undefined
  })
  const out: PickerOption<number>[] = []
  for (const parent of categories.filter((c) => c.parentId == null && visible(c))) {
    out.push(option(parent, 0))
    for (const child of categories.filter((c) => c.parentId === parent.id && visible(c))) out.push(option(child, 1))
  }
  // Subcategoria visível cuja mãe está arquivada: entra sozinha, sem recuo.
  for (const orphan of categories.filter((c) => c.parentId != null && visible(c) && !out.some((o) => o.value === c.id))) {
    out.push(option(orphan, 0))
  }
  return out
}

/** Contas ativas; uma arquivada só aparece se for a que o lançamento em edição já usa. */
export function accountOptions(accounts: Account[], keepIds: (number | null | undefined)[] = []): PickerOption<number>[] {
  return accounts
    .filter((a) => !a.archived || keepIds.includes(a.id))
    .map((a) => ({
      value: a.id,
      label: a.name,
      art: ACCOUNT_TYPE_INFO[a.type].art,
      icon: ACCOUNT_TYPE_INFO[a.type].icon,
      hint: a.archived ? 'arquivada' : undefined
    }))
}

/**
 * Categorias arquivadas (dos dois tipos), para filtrar lançamentos antigos. Subcategoria arquivada
 * fica recuada sob a mãe arquivada; com a mãe ainda ativa, entra sozinha como "Mãe › Filha".
 */
export function archivedCategoryOptions(categories: Category[]): PickerOption<number>[] {
  const option = (c: Category, depth: 0 | 1, label = c.name): PickerOption<number> => ({
    value: c.id,
    label,
    art: categoryArt(c, categories),
    icon: CATEGORY_ICON,
    depth
  })
  const archived = categories.filter((c) => c.archived)
  const out: PickerOption<number>[] = []
  for (const c of archived) {
    const parent = c.parentId == null ? undefined : categories.find((p) => p.id === c.parentId)
    if (!parent) {
      out.push(option(c, 0))
      for (const child of archived.filter((k) => k.parentId === c.id)) out.push(option(child, 1))
    } else if (!parent.archived) {
      out.push(option(c, 0, `${parent.name} › ${c.name}`))
    }
  }
  return out
}

/** Linha do cartão (compra, estorno ou pagamento de fatura): o formulário ainda não sabe editá-la. */
export const isCardRow = (tx: Pick<Transaction, 'cardId' | 'destCardId'>): boolean => tx.cardId != null || tx.destCardId != null

/** Aviso de quando se tenta editar uma linha do cartão. */
export const CARD_EDIT_SOON = 'Editar compras do cartão chega em breve'
