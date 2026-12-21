import { ArrowLeftRight, CreditCard, type LucideIcon } from 'lucide-react'
import type { ArtName } from '@shared/art-manifest'
import type { AgendaItem, CardSummary } from '@shared/api'
import { formatBRL } from '@shared/money'
import type { Account, Category } from '@shared/types'
import { dueText, relativeDay } from '../../dueText'
import { go } from '../../nav'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { markPaidLabel, useCardInvoices, useDayActions } from '../agenda/useDayActions'
import { isToPay } from '../calendar/items'
import { cardArt } from '../card-form/cardArt'
import { dayMonth } from '../../dateWords'
import { modeWords } from '../recurrence-form/billInfo'
import { termWords, type TermLookup } from '../recurrence-form/term'
import { useTerms } from '../recurrence-form/useTerms'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import { HomeBlock, MoreLink, type BlockState } from './HomeBlock'
import styles from './Home.module.css'
import { useAvailableBanks } from '../banks/useBanks'

type Fatura = Extract<AgendaItem, { type: 'fatura' }>

interface Props {
  agenda: AgendaItem[] | undefined
  state: BlockState
  cards: CardSummary[]
  accounts: Account[]
  categories: Category[]
  className?: string
}

/**
 * "Próximas contas": a agenda do painel (o que vence ou entra nos próximos 30 dias, e o que já venceu; a API
 * já deixa de fora a fatura aberta), cada um com uma ação direta pelos fluxos de sempre: pagar a fatura,
 * marcar o pendente como pago (ou recebido), abrir a conta fixa prevista.
 */
export function UpcomingBills({ agenda, state, cards, accounts, categories, className }: Props) {
  const banks = useAvailableBanks()
  const today = useToday()
  const invoices = useCardInvoices(cards)
  const { actions, dialogs } = useDayActions({ cards, accounts, invoices, closePanel: () => {} })
  const term = useTerms()
  const items = agenda ?? []
  const names = { accounts: new Map(accounts.map((a) => [a.id, a.name])), cards: new Map(cards.map((c) => [c.id, c.name])) }

  return (
    <>
      <HomeBlock
        title="Próximas contas"
        id={AGENDA_ID}
        className={className}
        state={state}
        action={<MoreLink onClick={() => go('calendario')}>Ver no calendário</MoreLink>}
      >
        {items.length > 0 ? (
          <ul className={styles.bills}>
            {items.map((item) => {
              const text = describe(item, today, names, term)
              return (
                <li key={text.key} className={styles.bill} aria-label={text.sentence} data-overdue={text.overdue || undefined}>
                  <ItemArt art={itemArt(item, cards, categories, banks)} />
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
                      {text.money}
                    </span>
                    <BillAction item={item} actions={actions} invoicesLoaded={item.type === 'fatura' && invoices.byCard.has(item.cardId)} />
                  </span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className={styles.quiet}>Nada a pagar nem a receber nos próximos 30 dias.</p>
        )}
      </HomeBlock>
      {dialogs}
    </>
  )
}

export interface Names {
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
  /** O valor como aparece ("R$ 99,90", "+ R$ 1.500,00"). */
  money: string
  /** Tudo junto, com o valor: o nome acessível da linha. */
  sentence: string
}

const join = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')
const txName = (description: string, kind: string) =>
  description || (kind === 'transferencia' ? 'Transferência' : kind === 'receita' ? 'Receita' : 'Despesa')

/** O id do bloco, para a linha "Próxima" do saldo levar até ele. */
export const AGENDA_ID = 'inicio-proximas-contas'

/** Quando: "vence em 5 dias", "venceu há 3 dias" (`dueText`); numa receita, "a receber em 14 dias" ou "a receber desde 5 de dezembro". */
function when(item: AgendaItem, income: boolean, today: string): { text: string; overdue: boolean } {
  if (!income) return dueText(item.date, today)
  return { text: item.date < today ? `a receber desde ${dayMonth(item.date)}` : `a receber ${relativeDay(item.date, today)}`, overdue: false }
}

const isIncome = (item: AgendaItem): boolean =>
  item.type === 'lancamento' ? item.tx.kind === 'receita' : item.type === 'previsto' ? item.kind === 'receita' : false

/**
 * "Próxima: Internet · venceu há 18 dias · R$ 99,90": o primeiro da agenda (vencidos primeiro) que é a pagar,
 * pela mesma regra do Calendário (`isToPay`: nunca uma receita), em uma linha; `overdue` para o vermelho.
 */
export function nextBill(
  agenda: AgendaItem[], today: string, names: Names, archivedAccounts: ReadonlySet<number>
): { text: string; overdue: boolean } | null {
  const item = agenda.find((i) => isToPay(i, archivedAccounts))
  if (!item) return null
  const text = describe(item, today, names)
  return { text: `Próxima: ${[text.title, text.due, text.money].join(' · ')}`, overdue: text.overdue }
}

/** `term`: conta fixa com fim, "2 de 3" nos detalhes. */
export function describe(item: AgendaItem, today: string, names: Names, term?: TermLookup): BillText {
  const mark = (id: number, date: string) => {
    const t = term?.(id, date)
    return t ? termWords(t) : null
  }
  const income = isIncome(item)
  const due = when(item, income, today)
  const cents = item.amountCents
  let key: string
  let title: string
  let details: string[] = []
  let seal: string | null = null
  if (item.type === 'lancamento') {
    const { tx } = item
    key = `t${tx.id}`
    title = txName(tx.description, tx.kind)
    const where = tx.cardId !== null ? names.cards.get(tx.cardId) : tx.accountId !== null ? names.accounts.get(tx.accountId) : undefined
    details = [where, tx.recurrence ? 'conta fixa' : null, tx.recurrence ? mark(tx.recurrence.id, tx.recurrence.date) : null].filter(
      (d): d is string => !!d
    )
  } else if (item.type === 'previsto') {
    key = `r${item.recurrenceId}-${item.date}`
    title = txName(item.description, item.kind)
    const where = item.cardId !== null ? names.cards.get(item.cardId) : item.accountId !== null ? names.accounts.get(item.accountId) : undefined
    details = [where, mark(item.recurrenceId, item.date)].filter((d): d is string => !!d)
    seal = modeWords(item)
  } else {
    key = `f${item.invoiceId}`
    title = `Fatura ${item.cardName}`
  }
  const money = income ? formatBRL(cents, { sign: true }) : formatBRL(cents)
  return {
    key, title, due: due.text, overdue: due.overdue, details, seal, cents, income, money,
    sentence: join([title, due.text, ...details, seal, money])
  }
}

function itemArt(item: AgendaItem, cards: CardSummary[], categories: Category[], banks: ReadonlySet<string>): { art?: ArtName; icon: LucideIcon } {
  if (item.type === 'fatura') return { art: cardArt(cards.find((c) => c.id === item.cardId)?.artKey ?? null, banks), icon: CreditCard }
  const kind = item.type === 'lancamento' ? item.tx.kind : item.kind
  const categoryId = item.type === 'lancamento' ? item.tx.categoryId : item.categoryId
  if (kind === 'transferencia') return { icon: ArrowLeftRight }
  return { art: categoryArt(categories.find((c) => c.id === categoryId), categories), icon: CATEGORY_ICON }
}

function ItemArt({ art }: { art: { art?: ArtName; icon: LucideIcon } }) {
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
        {markPaidLabel(item.tx.kind)}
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
