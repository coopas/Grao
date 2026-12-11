import { useEffect, useMemo } from 'react'
import { Trash2 } from 'lucide-react'
import { localDate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'
import { useAccounts, useCategories, usePeople, useTransactions } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { dayLabel, groupByDay } from '../transaction-list/days'
import { TransactionRow, type RowActions } from '../transaction-list/TransactionRow'
import { dayMonth } from '../../dateWords'
import { useTerms } from '../recurrence-form/useTerms'
import styles from './InvoiceView.module.css'

/** Pagamentos de uma fatura, todos (são poucos), à parte da paginação das compras. */
export function useInvoicePayments(invoiceId: number): Transaction[] {
  const list = useTransactions({ invoiceId, kind: 'transferencia' })
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list
  // `rows.length` também: uma página que chega de uma vez pode não deixar ver `isFetchingNextPage` mudar.
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, list.rows.length])
  return useMemo(() => list.rows.filter((t) => t.destCardId !== null), [list.rows])
}

/** Compras e estornos da fatura por dia, com as ações de cada linha (mover, excluir). */
export function InvoicePurchases({ invoiceId, future, actions, peopleCents = 0, purchasesCents = 0 }: {
  invoiceId: number; future: boolean; actions: RowActions
  /** A parte das compras que é de outras pessoas (o "de terceiros" da fatura). */
  peopleCents?: number
  /** As compras menos os estornos da fatura, para dizer quanto é seu. */
  purchasesCents?: number
}) {
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data: categories } = useCategories()
  const list = useTransactions({ invoiceId })
  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const purchases = useMemo(() => list.rows.filter((t) => t.destCardId === null), [list.rows])
  const groups = useMemo(() => groupByDay(purchases), [purchases])
  const terms = useTerms()
  const { data: people = [] } = usePeople()
  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people])
  if (groups.length === 0) return null

  return (
    <section className={styles.list} aria-label="Compras desta fatura">
      <header className={styles.listHeader}>
        <h3>{future ? 'Compras previstas' : 'Compras'}</h3>
        <span>{purchases.length === 1 ? '1 lançamento' : `${purchases.length} lançamentos`}</span>
      </header>
      {peopleCents !== 0 && (
        <p className={styles.peopleShare}>
          De outras pessoas: <strong>{formatBRL(peopleCents)}</strong>
          {purchasesCents > peopleCents && <> · seu: {formatBRL(purchasesCents - peopleCents)}</>}
        </p>
      )}
      {groups.map((group) => (
        <div key={group.date}>
          <h4 className={styles.day}>{dayLabel(group.date, localDate(today))}</h4>
          <ul className={styles.rows}>
            {group.rows.map((tx) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                accounts={accountMap}
                categories={categories ?? []}
                actions={actions}
                cardName={null}
                onInvoice
                note={tx.kind === 'receita' && tx.date > today ? 'ainda não abate' : undefined}
                terms={terms}
                people={peopleMap}
              />
            ))}
          </ul>
        </div>
      ))}
      {list.hasNextPage && (
        <div className={styles.more}>
          <Button variant="ghost" onClick={() => void list.fetchNextPage()}>
            Mostrar mais
          </Button>
        </div>
      )}
    </section>
  )
}

/** Pagamentos lançados na fatura: data, conta e valor, com "Excluir". Editar não existe: exclui e paga de novo. */
export function InvoicePayments({ payments, onRemove }: { payments: Transaction[]; onRemove(p: Transaction): void }) {
  const { data: accounts } = useAccounts()
  if (payments.length === 0) return null
  const name = (id: number | null) => accounts?.find((a) => a.id === id)?.name ?? 'Conta'
  return (
    <section className={styles.list} aria-label="Pagamentos">
      <header className={styles.listHeader}>
        <h3>Pagamentos</h3>
        <span>Para mudar um pagamento, exclua e pague de novo.</span>
      </header>
      <ul className={styles.rows}>
        {payments.map((p) => (
          <li key={p.id} className={styles.payment}>
            <span className={styles.paymentText}>
              <span>{dayMonth(p.date)}</span>
              <small>de {name(p.accountId)}</small>
            </span>
            <span className={styles.paymentAmount}>{formatBRL(p.amountCents)}</span>
            <button
              type="button"
              className={styles.tool}
              aria-label={`Excluir pagamento de ${formatBRL(p.amountCents)} de ${dayMonth(p.date)}`}
              title="Excluir"
              onClick={() => onRemove(p)}
            >
              <Trash2 size={15} strokeWidth={1.75} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
