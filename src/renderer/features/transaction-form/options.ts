import { CreditCard, Shapes } from 'lucide-react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import type { Account, Card, Category, CategoryKind, Transaction, TxKind } from '@shared/types'
import type { PickerOption } from '../../ui/Picker'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'
import { accountArt, cardArt } from '../banks/bankArt'

/** Sem logos baixados (o padrão dos helpers: quem tem a lista passa `useAvailableBanks()`). */
const NO_BANKS: ReadonlySet<string> = new Set()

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
/**
 * Categorias de um tipo (ativas; a arquivada só se for `keepId`, a do lançamento em edição). Com `keepAnyKind`, a
 * de `keepId` aparece mesmo sendo do outro tipo (um estorno antigo gravado com uma categoria de receita).
 */
export function categoryOptions(categories: Category[], kind: CategoryKind, keepId?: number | null, keepAnyKind = false): PickerOption<number>[] {
  const visible = (c: Category) => (c.kind === kind && (!c.archived || c.id === keepId)) || (keepAnyKind && c.id === keepId)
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
export function accountOptions(
  accounts: Account[], keepIds: (number | null | undefined)[] = [], banks: ReadonlySet<string> = NO_BANKS
): PickerOption<number>[] {
  return accounts
    .filter((a) => !a.archived || keepIds.includes(a.id))
    .map((a) => ({
      value: a.id,
      label: a.name,
      art: accountArt(a, banks),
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

/** Pagamento de fatura (transferência da conta para o cartão): não se edita; exclui e paga de novo. */
export const isPayment = (tx: Pick<Transaction, 'destCardId'>): boolean => tx.destCardId != null

/** Aviso de quando se tenta editar um pagamento de fatura. */
export const PAYMENT_EDIT = 'Para mudar um pagamento de fatura, exclua e pague de novo.'

/** Onde fica um lançamento: numa conta ou num cartão (nunca nos dois). */
export type Where = { accountId: number; cardId: null } | { accountId: null; cardId: number }

export const ACCOUNTS_GROUP = 'Contas'
export const CARDS_GROUP = 'Cartões'

/** Valor do seletor "Onde": 'conta:<id>' ou 'cartao:<id>'. */
export const whereValue = (w: { accountId: number | null; cardId: number | null }): string | null =>
  w.cardId != null ? `cartao:${w.cardId}` : w.accountId != null ? `conta:${w.accountId}` : null

/** Lê 'conta:<id>' ou 'cartao:<id>'; qualquer outra coisa vira "nada escolhido" (`null`). */
export function parseWhere(value: string | null | undefined): Where | null {
  const m = /^(conta|cartao):(\d+)$/.exec(value ?? '')
  if (!m) return null
  const id = Number(m[2])
  return m[1] === 'conta' ? { accountId: id, cardId: null } : { accountId: null, cardId: id }
}

/**
 * O último "Onde": a configuração `ultimoOnde` ('conta:<id>' ou 'cartao:<id>'). Sem ela, vale `ultimaConta`,
 * que guarda o id da última conta (e, gravado por uma versão anterior, também 'cartao:<id>;<id da conta>').
 * A última conta (para as transferências) vem sempre de `ultimaConta`.
 */
export function readLastWhere(
  ultimoOnde: string | null | undefined, ultimaConta: string | null | undefined
): { cardId: number | null; accountId: number | null } {
  const [first = '', second = ''] = (ultimaConta ?? '').split(';')
  const legacyCard = parseWhere(first)
  const n = Number(legacyCard ? second : first)
  const accountId = Number.isInteger(n) && n > 0 ? n : null
  const chosen = parseWhere(ultimoOnde)
  if (chosen) return { cardId: chosen.cardId, accountId: chosen.accountId ?? accountId }
  return { cardId: legacyCard?.cardId ?? null, accountId }
}

/** O cartão com a arte dele (a escolhida ou a padrão) e o substituto do ícone de cartão. */
export function cardOption(c: Card, hint?: string, banks: ReadonlySet<string> = NO_BANKS): PickerOption<string> {
  return { value: `cartao:${c.id}`, label: c.name, art: cardArt(c.artKey, banks), icon: CreditCard, hint }
}

/**
 * Contas ativas e, em despesa e receita, cartões ativos num grupo "Cartões" (com o dia do fechamento);
 * valor 'conta:<id>' ou 'cartao:<id>'. Arquivados só se forem os que o lançamento em edição já usa.
 * Sem nenhum cartão para mostrar, a lista fica como antes, só de contas e sem títulos.
 */
export function whereOptions(
  accounts: Account[], cards: Card[], kind: TxKind, keep: { accountId: number | null; cardId: number | null },
  banks: ReadonlySet<string> = NO_BANKS
): PickerOption<string>[] {
  const shownCards = kind === 'transferencia' ? [] : cards.filter((c) => !c.archived || c.id === keep.cardId)
  const accountGroup = shownCards.length > 0 ? ACCOUNTS_GROUP : undefined
  return [
    ...accountOptions(accounts, [keep.accountId], banks).map((o) => ({ ...o, value: `conta:${o.value}`, group: accountGroup })),
    ...shownCards.map((c) => ({ ...cardOption(c, c.archived ? 'arquivado' : `fecha dia ${c.closingDay}`, banks), group: CARDS_GROUP }))
  ]
}
