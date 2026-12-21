import { memo } from 'react'
import { ArrowLeftRight, Check, ChevronLeft, ChevronRight, Copy, CreditCard, Pencil, Trash2, UserRound } from 'lucide-react'
import type { Account, Card, Category, Invoice, Transaction } from '@shared/types'
import { Art } from '../../ui/Art'
import { cardArt } from '../card-form/cardArt'
import { dueMonthAbbr } from '../invoice/invoiceText'
import { CATEGORY_ICON, categoryArt, isPayment } from '../transaction-form/options'
import { termWords, type TermLookup } from '../recurrence-form/term'
import { amountText } from './amount'
import { markPaidLabel, markPaidShort } from './paidWords'
import styles from './TransactionRow.module.css'
import { useAvailableBanks } from '../banks/useBanks'

export interface RowActions {
  edit(tx: Transaction): void
  /** Sem ela, a linha não oferece "Duplicar". */
  duplicate?(tx: Transaction): void
  /** Sem ela, a linha não oferece "Excluir" (o painel do dia do calendário só abre o lançamento). */
  remove?(tx: Transaction): void
  markPaid?(tx: Transaction): void
  /** Compra no cartão: para a fatura anterior (-1) ou seguinte (1). */
  move?(tx: Transaction, direction: -1 | 1): void
}

interface TransactionRowProps {
  tx: Transaction
  accounts: Map<number, Account>
  categories: Category[]
  actions: RowActions
  /** Nome do cartão de uma compra no cartão; `null` esconde o "onde" (dentro da própria fatura). */
  cardName?: string | null
  /** Cartões por id: nome e arte do cartão no lugar da conta (compra, estorno e pagamento). */
  cards?: Map<number, Card>
  /** Faturas por id: a compra diz em que fatura está ("fatura de jan"). */
  invoices?: Map<number, Pick<Invoice, 'dueDate'>>
  /** Selo quieto ao lado da parcela (ex.: "ainda não abate", num estorno com data futura). */
  note?: string
  /** Na lista de uma fatura: compra sem sinal (o que a fatura soma), estorno com "+". */
  onInvoice?: boolean
  /** Cobrança de conta fixa com fim: o selo "2 de 3" ao lado (como o da parcela). */
  terms?: TermLookup
  /** Nomes das pessoas por id: o selo com o nome de quem é o lançamento. */
  people?: Map<number, string>
}

/** Nome do cartão com a arte dele, pequena, onde estaria o nome da conta. */
function CardName({ card, prefix }: { card: Card | undefined; prefix?: string }) {
  const banks = useAvailableBanks()
  return (
    <span className={styles.where}>
      {prefix && <span className={styles.whereText}>{prefix}</span>}
      <Art name={cardArt(card?.artKey ?? null, banks)} size={16} fallbackIcon={CreditCard} label="" />
      <span className={styles.whereText}>{card?.name ?? 'Cartão'}</span>
    </span>
  )
}

const MAX_TAGS = 3

/** Uma linha da lista. Leve de propósito: sem animação por linha, só CSS. */
export const TransactionRow = memo(function TransactionRow({ tx, accounts, categories, actions, cardName, cards, invoices, note, onInvoice = false, terms, people }: TransactionRowProps) {
  const category = tx.categoryId == null ? undefined : categories.find((c) => c.id === tx.categoryId)
  const parent = category?.parentId == null ? undefined : categories.find((c) => c.id === category.parentId)
  const account = accounts.get(tx.accountId ?? -1)?.name ?? 'Conta'
  const isTransfer = tx.kind === 'transferencia'
  const card = cards?.get(tx.cardId ?? tx.destCardId ?? -1)
  const where =
    tx.cardId != null ? (cardName === null ? null : cardName !== undefined ? cardName : <CardName card={card} />)
    : tx.destCardId != null ? <CardName card={card} prefix={`${account} → `} />
    : isTransfer ? `${account} → ${accounts.get(tx.destAccountId ?? -1)?.name ?? 'Conta'}`
    : account
  const invoice = tx.cardId != null && cardName !== null ? invoices?.get(tx.invoiceId ?? -1) : undefined
  const categoryName = category ? (parent ? `${parent.name} › ${category.name}` : category.name) : ''
  const title = tx.description || (isTransfer ? 'Transferência' : (category?.name ?? 'Lançamento'))
  const pending = tx.status === 'pendente'
  const art = categoryArt(category, categories)
  const term = tx.recurrence && terms ? terms(tx.recurrence.id, tx.recurrence.date) : null
  const person = tx.personId != null ? people?.get(tx.personId) : undefined
  const personTitle = person && (tx.kind === 'receita' && tx.cardId == null ? `Pagamento de ${person}` : `De ${person}`)
  // Pagamento de fatura não se edita nem se duplica: exclui e paga de novo.
  const editable = !isPayment(tx)
  const Main = editable ? 'button' : 'div'

  return (
    <li className={styles.row} data-kind={tx.kind} data-pending={pending || undefined}>
      <span className={styles.art}>
        {art ? (
          <Art name={art} size={40} fallbackIcon={CATEGORY_ICON} label="" />
        ) : (
          <span className={styles.badgeIcon} aria-hidden>
            {isTransfer ? <ArrowLeftRight size={18} strokeWidth={1.75} /> : <CATEGORY_ICON size={18} strokeWidth={1.75} />}
          </span>
        )}
      </span>

      <Main
        {...(editable ? { type: 'button' as const, tabIndex: -1, onClick: () => actions.edit(tx) } : { 'data-inert': true })}
        className={styles.main}
      >
        <span className={styles.title}>{title}</span>
        <span className={styles.meta}>
          {!isTransfer && categoryName && tx.description && <span>{categoryName}</span>}
          {where && (typeof where === 'string' ? <span>{where}</span> : where)}
          {invoice && <span className={styles.invoice}>fatura de {dueMonthAbbr(invoice)}</span>}
          {tx.installment && (
            <span className={styles.badge} title={`Parcela ${tx.installment.number} de ${tx.installment.count}`}>
              {tx.installment.number}/{tx.installment.count}
            </span>
          )}
          {note && <span className={`${styles.badge} ${styles.note}`}>{note}</span>}
          {person && (
            <span className={`${styles.badge} ${styles.person}`} title={personTitle}>
              <UserRound size={11} strokeWidth={2} aria-hidden />
              <span className={styles.visuallyHidden}>{tx.kind === 'receita' && tx.cardId == null ? 'Pagamento de ' : 'De '}</span>
              {person}
            </span>
          )}
          {term && (
            <span className={styles.badge} title={`Cobrança ${termWords(term)} da conta fixa`}>
              {termWords(term)}
            </span>
          )}
          {tx.invoiceMoved && (
            <span className={styles.badge} title="Movida à mão para outra fatura">
              movida
            </span>
          )}
          {tx.tags.slice(0, MAX_TAGS).map((tag) => (
            <span key={tag} className={styles.tag}>
              {tag}
            </span>
          ))}
          {tx.tags.length > MAX_TAGS && <span className={styles.tag}>+{tx.tags.length - MAX_TAGS}</span>}
        </span>
      </Main>

      {/* Fim da linha: selo e "Pagar" (pendentes) e o valor, sempre à vista. As ferramentas
          flutuam logo à esquerda deste bloco, sobre o espaço vazio do meio. */}
      <span className={styles.end}>
        <span className={styles.tools}>
          {editable && (
            <button type="button" className={styles.tool} aria-label={`Editar ${title}`} title="Editar" onClick={() => actions.edit(tx)}>
              <Pencil size={15} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          {actions.move && tx.cardId != null && (
            <>
              <button type="button" className={styles.tool} aria-label={`Mover ${title} para a fatura anterior`} title="Mover para a fatura anterior" onClick={() => actions.move?.(tx, -1)}>
                <ChevronLeft size={16} strokeWidth={1.75} aria-hidden />
              </button>
              <button type="button" className={styles.tool} aria-label={`Mover ${title} para a fatura seguinte`} title="Mover para a fatura seguinte" onClick={() => actions.move?.(tx, 1)}>
                <ChevronRight size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </>
          )}
          {actions.duplicate && editable && (
            <button type="button" className={styles.tool} aria-label={`Duplicar ${title}`} title="Duplicar" onClick={() => actions.duplicate?.(tx)}>
              <Copy size={15} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          {actions.remove && (
            <button type="button" className={styles.tool} aria-label={`Excluir ${title}`} title="Excluir" onClick={() => actions.remove?.(tx)}>
              <Trash2 size={15} strokeWidth={1.75} aria-hidden />
            </button>
          )}
        </span>

        {pending && actions.markPaid && (
          <>
            <span className={styles.seal}>Pendente</span>
            <button type="button" className={styles.pay} aria-label={markPaidLabel(tx.kind)} onClick={() => actions.markPaid?.(tx)}>
              <Check size={14} strokeWidth={2} aria-hidden />
              <span className={styles.payLong} aria-hidden>
                {markPaidLabel(tx.kind)}
              </span>
              <span className={styles.payShort} aria-hidden>
                {markPaidShort(tx.kind)}
              </span>
            </button>
          </>
        )}

        <span className={styles.amount}>{amountText(tx, { onInvoice })}</span>
      </span>
    </li>
  )
})
