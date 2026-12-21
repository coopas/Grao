import { ArrowLeftRight, CreditCard, type LucideIcon } from 'lucide-react'
import type { ArtName } from '@shared/art-manifest'
import type { CardSummary, RecurrenceSummary } from '@shared/api'
import type { Account, Category } from '@shared/types'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'
import { accountArt, cardArt } from '../banks/bankArt'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import { dateWords } from './recurrenceText'
import { isTerm } from './term'

/** Onde a conta fixa cobra: a conta ou o cartão, com a arte (transferência: "Nubank → Reserva"). */
export function whereInfo(
  r: Pick<RecurrenceSummary, 'kind' | 'accountId' | 'cardId' | 'destAccountId'>, accounts: Account[], cards: CardSummary[],
  banks: ReadonlySet<string>
): { name: string; art?: ArtName; icon: LucideIcon } {
  if (r.cardId != null) {
    const card = cards.find((c) => c.id === r.cardId)
    return { name: card?.name ?? 'Cartão', art: cardArt(card?.artKey ?? null, banks), icon: CreditCard }
  }
  const account = accounts.find((a) => a.id === r.accountId)
  const info = account ? ACCOUNT_TYPE_INFO[account.type] : undefined
  const art = account ? accountArt(account, banks) : undefined
  const name = account?.name ?? 'Conta'
  if (r.kind === 'transferencia') {
    const dest = accounts.find((a) => a.id === r.destAccountId)
    return { name: `${name} → ${dest?.name ?? 'conta'}`, art, icon: ArrowLeftRight }
  }
  return { name, art, icon: info?.icon ?? CreditCard }
}

/** A arte da linha: a da categoria (ou o ícone de transferência). */
export function billArt(r: Pick<RecurrenceSummary, 'kind' | 'categoryId'>, categories: Category[]): { art?: ArtName; icon: LucideIcon } {
  if (r.kind === 'transferencia') return { icon: ArrowLeftRight }
  return { art: categoryArt(categories.find((c) => c.id === r.categoryId), categories), icon: CATEGORY_ICON }
}

/** Como cada cobrança entra: na fatura (cartão), paga sozinha (automática) ou pendente para confirmar. */
export function modeWords(r: Pick<RecurrenceSummary, 'cardId' | 'auto'>): string {
  if (r.cardId != null) return 'entra na fatura'
  return r.auto ? 'automática' : 'você confirma'
}

/**
 * Texto do estado "precisa de atenção", sem termos técnicos: ele some sozinho quando a data alcança a última
 * cobrança feita; o botão "Voltar a cobrar a partir de hoje" sai antes.
 */
export const ATTENTION_TEXT =
  'O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal. Se preferir, volte a cobrar a partir de hoje.'

/**
 * Já não cobra mais: encerrada, ou com a última cobrança hoje e nada pela frente (a api só a chama de
 * "encerrada" amanhã). Fica com as encerradas, com "Reativar".
 */
export function isEnded(r: Pick<RecurrenceSummary, 'state' | 'endDate' | 'nextDate'>, today: string): boolean {
  return r.state === 'encerrada' || (r.endDate !== null && r.endDate <= today && r.nextDate === null)
}

/**
 * Selo do estado: com prazo (o fim é uma cobrança dela), "Termina hoje" / "Termina em <data>"; com um limite de
 * data, "Encerra hoje" / "Encerra em <data>"; senão o do estado ("Pausada", "Encerrada").
 */
export function stateSeal(
  r: Pick<RecurrenceSummary, 'state' | 'endDate' | 'nextDate' | 'unit' | 'every' | 'startDate'>, today: string
): string | null {
  const verb = isTerm(r) ? 'Termina' : 'Encerra'
  if (r.state !== 'encerrada' && r.endDate === today && r.nextDate === null) return `${verb} hoje`
  // Com data final pela frente (por exemplo, a antiga de "mudar o dia" que ainda faz uma cobrança).
  if (r.state === 'ativa' && r.endDate !== null && r.endDate >= today) return `${verb} em ${dateWords(r.endDate, today)}`
  if (r.state === 'pausada') return 'Pausada'
  if (r.state === 'encerrada') return 'Encerrada'
  return null
}
