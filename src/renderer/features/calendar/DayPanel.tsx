import { ArrowLeftRight, CreditCard, Plus, type LucideIcon } from 'lucide-react'
import type { CalendarItem, CardSummary } from '@shared/api'
import type { ArtKey } from '@shared/art-manifest'
import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Category } from '@shared/types'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { Drawer } from '../../ui/Drawer'
import { cardArt } from '../card-form/cardArt'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import { describeItem, itemCents, type ItemContext } from './items'
import styles from './DayPanel.module.css'

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' })

/** "sábado, 5 de dezembro" (com o ano quando não é o ano de hoje). */
export function dayWords(date: ISODate, today: ISODate): string {
  const local = localDate(date)
  const year = date.slice(0, 4) === today.slice(0, 4) ? '' : ` de ${date.slice(0, 4)}`
  return `${WEEKDAYS[local.getDay()]}, ${DAY_MONTH.format(local)}${year}`
}

/** O que a pessoa pode fazer com um item do painel; cada tela decide como (os fluxos de sempre). */
export interface DayActions {
  /** A fatura pode ser paga daqui (a fechada que deve ou a aberta). */
  canPay(item: Extract<CalendarItem, { type: 'fatura' }>): boolean
  payInvoice(item: Extract<CalendarItem, { type: 'fatura' }>): void
  markPaid(item: Extract<CalendarItem, { type: 'lancamento' }>): void
  payEarly(item: Extract<CalendarItem, { type: 'previsto' }>): void
  openTransaction(item: Extract<CalendarItem, { type: 'lancamento' }>): void
  openInvoice(cardId: number, invoiceId: number): void
  openBills(): void
  newEntry(date: ISODate): void
}

interface DayPanelProps {
  /** Dia aberto; `null` fecha a gaveta. */
  date: ISODate | null
  items: CalendarItem[]
  context: ItemContext
  cards: CardSummary[]
  categories: Category[]
  actions: DayActions
  onClose(): void
}

/** A gaveta de um dia: o que vence, cai ou fecha nele, cada item com a sua ação, e "Lançar neste dia". */
export function DayPanel({ date, items, context, cards, categories, actions, onClose }: DayPanelProps) {
  const title = date ? capitalize(dayWords(date, context.today)) : ''
  return (
    <Drawer
      open={date !== null}
      onClose={onClose}
      title={title}
      footer={
        date && (
          <div className={styles.footer}>
            <Button variant="secondary" icon={Plus} onClick={() => actions.newEntry(date)}>
              Lançar neste dia
            </Button>
          </div>
        )
      }
    >
      {date && (
        items.length === 0 ? (
          <p className={styles.quiet}>Nada marcado neste dia.</p>
        ) : (
          <ul className={styles.list} aria-label="Itens do dia">
            {items.map((item) => (
              <DayItem key={describeItem(item, context).key} item={item} context={context} cards={cards} categories={categories} actions={actions} />
            ))}
          </ul>
        )
      )}
    </Drawer>
  )
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function itemArt(item: CalendarItem, cards: CardSummary[], categories: Category[]): { art?: ArtKey; icon: LucideIcon } {
  if (item.type === 'fatura' || item.type === 'fechamento') {
    return { art: cardArt(cards.find((c) => c.id === item.cardId)?.artKey ?? null), icon: CreditCard }
  }
  const kind = item.type === 'lancamento' ? item.tx.kind : item.kind
  const categoryId = item.type === 'lancamento' ? item.tx.categoryId : item.categoryId
  if (kind === 'transferencia') return { icon: ArrowLeftRight }
  return { art: categoryArt(categories.find((c) => c.id === categoryId), categories), icon: CATEGORY_ICON }
}

function ItemArt({ art }: { art: { art?: ArtKey; icon: LucideIcon } }) {
  if (art.art) return <Art name={art.art} size={36} fallbackIcon={art.icon} label="" className={styles.art} />
  const Icon = art.icon
  return (
    <span className={styles.badge} aria-hidden>
      <Icon size={16} strokeWidth={1.75} />
    </span>
  )
}

interface DayItemProps {
  item: CalendarItem
  context: ItemContext
  cards: CardSummary[]
  categories: Category[]
  actions: DayActions
}

function DayItem({ item, context, cards, categories, actions }: DayItemProps) {
  const text = describeItem(item, context)
  const forecast = item.type === 'previsto'
  return (
    <li className={styles.item} aria-label={text.sentence} data-tone={text.tone}>
      <ItemArt art={itemArt(item, cards, categories)} />
      <div className={styles.main}>
        <span className={styles.titleLine}>
          <span className={styles.title}>{text.title}</span>
          {forecast && <span className={styles.badgeText}>Previsto</span>}
        </span>
        <span className={styles.status}>{item.type === 'previsto' ? forecastStatus(item, context) : text.status}</span>
        <ItemActions item={item} actions={actions} />
      </div>
      {text.cents !== null && (
        <span className={styles.amount} data-tone={text.tone} data-income={text.income || undefined}>
          {text.income ? formatBRL(text.cents, { sign: true }) : formatBRL(text.cents)}
        </span>
      )}
    </li>
  )
}

/** Linha da prevista no painel: onde, e como entra ("você confirma", ou o que acontece sozinho no dia). */
function forecastStatus(item: Extract<CalendarItem, { type: 'previsto' }>, context: ItemContext): string {
  const where = item.cardId !== null ? context.cards.get(item.cardId)?.name : item.accountId !== null ? context.accounts.get(item.accountId)?.name : null
  const how = item.cardId !== null ? 'entra na fatura sozinha no dia' : item.auto ? 'lançada automaticamente no dia' : 'você confirma'
  return [where, how].filter(Boolean).join(' · ')
}

/** Uma ação direta onde faz sentido, e o caminho para ver mais. */
function ItemActions({ item, actions }: { item: CalendarItem; actions: DayActions }) {
  if (item.type === 'fatura') {
    return (
      <div className={styles.actions}>
        {item.state !== 'paga' && (itemCents(item) ?? 0) > 0 && actions.canPay(item) && (
          <Button variant="secondary" className={styles.action} onClick={() => actions.payInvoice(item)}>
            Pagar fatura
          </Button>
        )}
        <button type="button" className={styles.link} onClick={() => actions.openInvoice(item.cardId, item.invoiceId)}>
          Ver fatura
        </button>
      </div>
    )
  }
  if (item.type === 'fechamento') {
    return (
      <div className={styles.actions}>
        <button type="button" className={styles.link} onClick={() => actions.openInvoice(item.cardId, item.invoiceId)}>
          Ver fatura
        </button>
      </div>
    )
  }
  if (item.type === 'lancamento') {
    return (
      <div className={styles.actions}>
        {item.tx.status === 'pendente' && (
          <Button variant="secondary" className={styles.action} onClick={() => actions.markPaid(item)}>
            Marcar como pago
          </Button>
        )}
        <button type="button" className={styles.link} onClick={() => actions.openTransaction(item)}>
          Abrir lançamento
        </button>
      </div>
    )
  }
  // Prevista: só a da conta que espera confirmação se paga antes do dia; as outras entram sozinhas.
  const manual = item.cardId === null && !item.auto
  return (
    <div className={styles.actions}>
      {manual && (
        <Button variant="secondary" className={styles.action} onClick={() => actions.payEarly(item)}>
          {item.kind === 'receita' ? 'Receber agora' : 'Pagar agora'}
        </Button>
      )}
      <button type="button" className={styles.link} onClick={actions.openBills}>
        Ver contas fixas
      </button>
    </div>
  )
}
