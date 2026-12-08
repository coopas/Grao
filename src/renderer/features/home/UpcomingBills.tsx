import { ArrowLeftRight, CreditCard, type LucideIcon } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import type { AgendaItem, CardSummary } from '@shared/api'
import { formatBRL } from '@shared/money'
import type { Account, Category } from '@shared/types'
import { dueText } from '../../dueText'
import { go } from '../../nav'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { useCardInvoices, useDayActions } from '../calendar/useDayActions'
import { cardArt } from '../card-form/cardArt'
import { modeWords } from '../recurrence-form/billInfo'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import { HomeBlock, MoreLink, type BlockState } from './HomeBlock'
import styles from './Home.module.css'

type Fatura = Extract<AgendaItem, { type: 'fatura' }>

/**
 * Contas a vencer na agenda do painel: tudo menos a fatura aberta de um cartão (ela ainda recebe compras; o
 * devido dela está no bloco dos cartões). A ordem é a da API: vencidos primeiro, depois por data.
 */
export function billsDue(agenda: AgendaItem[]): AgendaItem[] {
  return agenda.filter((i) => !(i.type === 'fatura' && (i.state === 'aberta' || i.state === 'paga')))
}

interface Props {
  agenda: AgendaItem[] | undefined
  state: BlockState
  cards: CardSummary[]
  accounts: Account[]
  categories: Category[]
  className?: string
}

/**
 * "Próximas contas": o que vence nos próximos 30 dias (e o que já venceu), cada um com uma ação direta pelos
 * fluxos de sempre: pagar a fatura, marcar o pendente como pago, abrir a conta fixa prevista.
 */
export function UpcomingBills({ agenda, state, cards, accounts, categories, className }: Props) {
  const today = useToday()
  const invoices = useCardInvoices(cards)
  const { actions, dialogs } = useDayActions({ cards, accounts, invoices, closePanel: () => {} })
  const items = billsDue(agenda ?? [])
  const names = { accounts: new Map(accounts.map((a) => [a.id, a.name])), cards: new Map(cards.map((c) => [c.id, c.name])) }

  return (
    <>
      <HomeBlock
        title="Próximas contas"
        className={className}
        state={state}
        action={<MoreLink onClick={() => go('calendario')}>Ver no calendário</MoreLink>}
      >
        {items.length > 0 ? (
          <ul className={styles.bills}>
            {items.map((item) => {
              const text = describe(item, today, names)
              return (
                <li key={text.key} className={styles.bill} aria-label={text.sentence} data-overdue={text.overdue || undefined}>
                  <ItemArt art={itemArt(item, cards, categories)} />
                  <span className={styles.billMain}>
                    <span className={styles.billTitleLine}>
                      <span className={styles.rowTitle}>{text.title}</span>
                      {text.seal && <span className={styles.seal}>{text.seal}</span>}
                    </span>
                    <span className={styles.due} data-overdue={text.overdue || undefined}>
                      {text.due}
                    </span>
                    {text.details.length > 0 && <span className={styles.billDetails}>{text.details.join(' · ')}</span>}
                  </span>
                  <span className={styles.billSide}>
                    <span className={styles.amount} data-income={text.income || undefined}>
                      {text.income ? formatBRL(text.cents, { sign: true }) : formatBRL(text.cents)}
                    </span>
                    <BillAction item={item} actions={actions} invoicesLoaded={item.type === 'fatura' && invoices.byCard.has(item.cardId)} />
                  </span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className={styles.quiet}>Nada a pagar nos próximos 30 dias.</p>
        )}
      </HomeBlock>
      {dialogs}
    </>
  )
}

interface Names {
  accounts: ReadonlyMap<number, string>
  cards: ReadonlyMap<number, string>
}

interface BillText {
  key: string
  title: string
  /** "vence em 5 dias", "venceu há 3 dias" (`dueText`, a mesma forma do app inteiro). */
  due: string
  overdue: boolean
  /** Onde, e se é conta fixa. */
  details: string[]
  /** Como a conta fixa prevista entra: "automática", "você confirma", "entra na fatura". */
  seal: string | null
  cents: number
  income: boolean
  /** Tudo junto, com o valor: o nome acessível da linha. */
  sentence: string
}

const join = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')
const txName = (description: string, kind: string) =>
  description || (kind === 'transferencia' ? 'Transferência' : kind === 'receita' ? 'Receita' : 'Despesa')

function describe(item: AgendaItem, today: string, names: Names): BillText {
  const when = dueText(item.date, today)
  const cents = item.amountCents
  let key: string
  let title: string
  let details: string[] = []
  let seal: string | null = null
  let income = false
  if (item.type === 'lancamento') {
    const { tx } = item
    key = `t${tx.id}`
    title = txName(tx.description, tx.kind)
    const where = tx.cardId !== null ? names.cards.get(tx.cardId) : tx.accountId !== null ? names.accounts.get(tx.accountId) : undefined
    details = [where, tx.recurrence ? 'conta fixa' : null].filter((d): d is string => !!d)
    income = tx.kind === 'receita'
  } else if (item.type === 'previsto') {
    key = `r${item.recurrenceId}-${item.date}`
    title = txName(item.description, item.kind)
    const where = item.cardId !== null ? names.cards.get(item.cardId) : item.accountId !== null ? names.accounts.get(item.accountId) : undefined
    details = where ? [where] : []
    seal = modeWords(item)
    income = item.kind === 'receita'
  } else {
    key = `f${item.invoiceId}`
    title = `Fatura ${item.cardName}`
  }
  const money = income ? formatBRL(cents, { sign: true }) : formatBRL(cents)
  return {
    key, title, due: when.text, overdue: when.overdue, details, seal, cents, income,
    sentence: join([title, when.text, ...details, seal, money])
  }
}

function itemArt(item: AgendaItem, cards: CardSummary[], categories: Category[]): { art?: ArtKey; icon: LucideIcon } {
  if (item.type === 'fatura') return { art: cardArt(cards.find((c) => c.id === item.cardId)?.artKey ?? null), icon: CreditCard }
  const kind = item.type === 'lancamento' ? item.tx.kind : item.kind
  const categoryId = item.type === 'lancamento' ? item.tx.categoryId : item.categoryId
  if (kind === 'transferencia') return { icon: ArrowLeftRight }
  return { art: categoryArt(categories.find((c) => c.id === categoryId), categories), icon: CATEGORY_ICON }
}

function ItemArt({ art }: { art: { art?: ArtKey; icon: LucideIcon } }) {
  if (art.art) return <Art name={art.art} size={36} fallbackIcon={art.icon} label="" />
  const Icon = art.icon
  return (
    <span className={styles.badge} aria-hidden>
      <Icon size={16} strokeWidth={1.75} />
    </span>
  )
}

type Actions = ReturnType<typeof useDayActions>['actions']

/** A única ação de cada item: pagar a fatura, marcar o pendente como pago, abrir a conta fixa. */
function BillAction({ item, actions, invoicesLoaded }: { item: AgendaItem; actions: Actions; invoicesLoaded: boolean }) {
  if (item.type === 'lancamento') {
    return (
      <Button variant="secondary" className={styles.action} onClick={() => actions.markPaid(item)}>
        Marcar como pago
      </Button>
    )
  }
  if (item.type === 'previsto') {
    return (
      <Button variant="ghost" className={styles.action} onClick={() => actions.openBill(item.recurrenceId)}>
        Ver conta fixa
      </Button>
    )
  }
  return <PayAction item={item} actions={actions} loaded={invoicesLoaded} />
}

function PayAction({ item, actions, loaded }: { item: Fatura; actions: Actions; loaded: boolean }) {
  if (actions.invoicesFailed(item.cardId)) {
    return (
      <Button variant="ghost" className={styles.action} onClick={actions.retryInvoices}>
        Tentar de novo
      </Button>
    )
  }
  if (actions.canPay(item)) {
    return (
      <Button variant="secondary" className={styles.action} onClick={() => actions.payInvoice(item)}>
        Pagar fatura
      </Button>
    )
  }
  // Já não se paga daqui (paga em outra tela, a releitura chegando): a fatura.
  if (loaded) {
    return (
      <Button variant="ghost" className={styles.action} onClick={() => actions.openInvoice(item.cardId, item.invoiceId)}>
        Ver fatura
      </Button>
    )
  }
  // As faturas ainda chegando: o lugar do botão fica guardado.
  return <span className={styles.actionSlot} aria-hidden />
}
