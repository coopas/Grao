import { useMemo } from 'react'
import { ArrowLeftRight, CreditCard, Lock, Plus, type LucideIcon } from 'lucide-react'
import type { CalendarItem, CardSummary, DayItem } from '@shared/api'
import type { ArtName } from '@shared/art-manifest'
import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, Category, InvoiceView, Transaction } from '@shared/types'
import { dayMonthNear } from '../../dateWords'
import { useTransactions } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { Drawer } from '../../ui/Drawer'
import { cardArt } from '../card-form/cardArt'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import { TransactionRow, type RowActions } from '../transaction-list/TransactionRow'
import type { TermLookup } from '../recurrence-form/term'
import { markPaidLabel, type DayActions } from '../agenda/useDayActions'
import { describeItem, inDayTotal, itemCents, termMark, type ItemContext } from './items'
import styles from './DayPanel.module.css'
import { useAvailableBanks } from '../banks/useBanks'

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
/** "sábado, 5 de dezembro" (com o ano quando não é o ano de hoje). */
export function dayWords(date: ISODate, today: ISODate): string {
  return `${WEEKDAYS[localDate(date).getDay()]}, ${dayMonthNear(date, today)}`
}

interface DayPanelProps {
  /** Dia aberto; `null` fecha a gaveta. */
  date: ISODate | null
  items: CalendarItem[]
  /** O total do dia, da API (só até hoje e só com movimento). */
  dayTotal: DayItem | undefined
  context: ItemContext
  cards: CardSummary[]
  accounts: Account[]
  categories: Category[]
  invoices: Map<number, InvoiceView[]>
  actions: DayActions
  onClose(): void
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * A gaveta de um dia: o que vence, cai ou fecha nele, cada item com a sua ação; num dia até hoje, "O que
 * aconteceu neste dia" com os lançamentos pagos e o total da API; e "Lançar neste dia".
 */
export function DayPanel({ date, items, dayTotal, context, cards, accounts, categories, invoices, actions, onClose }: DayPanelProps) {
  const title = date ? capitalize(dayWords(date, context.today)) : ''
  const past = date !== null && date <= context.today
  // Pagos do dia já estão no total e na lista do que aconteceu: não aparecem de novo entre os itens.
  const open = items.filter((i) => !inDayTotal(i))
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
        <div className={styles.body}>
          {open.length > 0 && (
            <ul className={styles.list} aria-label="Itens do dia">
              {open.map((item) => (
                <DayItemRow key={describeItem(item, context).key} item={item} context={context} cards={cards} categories={categories} actions={actions} />
              ))}
            </ul>
          )}
          {past && (
            <Happened
              date={date}
              total={dayTotal}
              accounts={accounts}
              categories={categories}
              cards={cards}
              invoices={invoices}
              onOpen={actions.openTransaction}
              alone={open.length === 0}
              term={context.term}
            />
          )}
          {!past && open.length === 0 && <p className={styles.quiet}>Nada marcado para este dia.</p>}
        </div>
      )}
    </Drawer>
  )
}

interface HappenedProps {
  date: ISODate
  total: DayItem | undefined
  accounts: Account[]
  categories: Category[]
  cards: CardSummary[]
  invoices: Map<number, InvoiceView[]>
  onOpen(tx: Transaction): void
  /** Sem nenhum item no dia: o vazio diz "Nada foi lançado neste dia." */
  alone: boolean
  term?: TermLookup
}

/** O que aconteceu no dia: os lançamentos pagos (a linha de sempre; abre o editor) com o total da API no título. */
function Happened({ date, total, accounts, categories, cards, invoices, onOpen, alone, term }: HappenedProps) {
  const list = useTransactions({ from: date, to: date, status: 'pago' })
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const cardMap = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const invoiceMap = useMemo(() => {
    const map = new Map<number, InvoiceView>()
    for (const l of invoices.values()) for (const v of l) map.set(v.id, v)
    return map
  }, [invoices])
  const rowActions = useMemo<RowActions>(() => ({ edit: onOpen }), [onOpen])

  if (list.isSuccess && list.rows.length === 0) {
    return alone ? <p className={styles.quiet}>Nada foi lançado neste dia.</p> : null
  }
  // Transferências e pagamentos de fatura não entram nos gastos nem no recebido do dia: ficam à parte.
  const counted = list.rows.filter((tx) => tx.kind !== 'transferencia')
  const moves = list.rows.filter((tx) => tx.kind === 'transferencia')
  const rows = (txs: Transaction[]) => (
    <ul className={styles.rows}>
      {txs.map((tx) => (
        <TransactionRow
          key={tx.id}
          tx={tx}
          accounts={accountMap}
          categories={categories}
          actions={rowActions}
          cards={cardMap}
          invoices={invoiceMap}
          note={tx.recurrence ? 'conta fixa' : undefined}
          terms={term}
        />
      ))}
    </ul>
  )
  return (
    <section className={styles.happened} aria-label="O que aconteceu neste dia">
      <header className={styles.happenedHead}>
        <h3 className={styles.happenedTitle}>O que aconteceu neste dia</h3>
        {total && (
          <span className={styles.happenedTotal}>
            {total.spentCents > 0 && <span>Gastos {formatBRL(total.spentCents)}</span>}
            {total.spentCents < 0 && <span className={styles.received}>Estornos {formatBRL(-total.spentCents, { sign: true })}</span>}
            {total.receivedCents > 0 && <span className={styles.received}>Recebido {formatBRL(total.receivedCents, { sign: true })}</span>}
          </span>
        )}
      </header>
      {list.isError ? (
        <p className={styles.quiet}>
          Não foi possível carregar os lançamentos do dia.{' '}
          <button type="button" className={styles.link} onClick={() => void list.refetch()}>
            Tentar de novo
          </button>
        </p>
      ) : (
        <>
          {counted.length > 0 && rows(counted)}
          {moves.length > 0 && (
            <section className={styles.moves} aria-label="Transferências e pagamentos de fatura">
              <h4 className={styles.movesTitle}>Transferências e pagamentos de fatura (não entram nos gastos)</h4>
              {rows(moves)}
            </section>
          )}
        </>
      )}
    </section>
  )
}

function itemArt(item: CalendarItem, cards: CardSummary[], categories: Category[], banks: ReadonlySet<string>): { art?: ArtName; icon: LucideIcon } {
  if (item.type === 'fatura' || item.type === 'fechamento') {
    return { art: cardArt(cards.find((c) => c.id === item.cardId)?.artKey ?? null, banks), icon: CreditCard }
  }
  const kind = item.type === 'lancamento' ? item.tx.kind : item.kind
  const categoryId = item.type === 'lancamento' ? item.tx.categoryId : item.categoryId
  if (kind === 'transferencia') return { icon: ArrowLeftRight }
  return { art: categoryArt(categories.find((c) => c.id === categoryId), categories), icon: CATEGORY_ICON }
}

function ItemArt({ art }: { art: { art?: ArtName; icon: LucideIcon } }) {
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

function DayItemRow({ item, context, cards, categories, actions }: DayItemProps) {
  const banks = useAvailableBanks()
  const text = describeItem(item, context)
  return (
    <li className={styles.item} aria-label={text.sentence} data-tone={text.tone}>
      <ItemArt art={itemArt(item, cards, categories, banks)} />
      <div className={styles.main}>
        <span className={styles.titleLine}>
          <span className={styles.title}>{text.title}</span>
          {item.type === 'previsto' && <span className={styles.badgeText}>Previsto</span>}
          {item.type === 'fechamento' && (
            <span className={styles.badgeText}>
              <Lock size={10} strokeWidth={2.25} aria-hidden /> Fechamento
            </span>
          )}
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
  return [where, how, termMark(item.recurrenceId, item.date, context)].filter(Boolean).join(' · ')
}

/** Uma ação direta onde faz sentido, e o caminho para ver mais. */
function ItemActions({ item, actions }: { item: CalendarItem; actions: DayActions }) {
  if (item.type === 'fatura') {
    const toPay = item.state !== 'paga' && (itemCents(item) ?? 0) > 0
    return (
      <div className={styles.actions}>
        {toPay && actions.canPay(item) && (
          <Button variant="secondary" className={styles.action} onClick={() => actions.payInvoice(item)}>
            Pagar fatura
          </Button>
        )}
        {toPay && actions.invoicesFailed(item.cardId) && (
          <button type="button" className={styles.link} onClick={actions.retryInvoices}>
            Não deu para ler a fatura · Tentar de novo
          </button>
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
            {markPaidLabel(item.tx.kind)}
          </Button>
        )}
        <button type="button" className={styles.link} onClick={() => actions.openTransaction(item.tx)}>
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
      <button type="button" className={styles.link} onClick={() => actions.openBill(item.recurrenceId)}>
        Ver conta fixa
      </button>
    </div>
  )
}
