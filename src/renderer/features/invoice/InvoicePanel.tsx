import { Check, ReceiptText, Wallet } from 'lucide-react'
import { addDays } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView, Transaction } from '@shared/types'
import { dueText } from '../../dueText'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { RollingNumber } from '../../ui/RollingNumber'
import { dayMonth, invoiceDates, invoiceName, invoiceTitle } from './invoiceText'
import { stateLabel } from './state'
import type { Statement } from './statement'
import styles from './InvoiceView.module.css'

interface PanelProps {
  invoice: InvoiceView
  statement: Statement
  /** Pagamentos lançados nesta fatura (para a data do último, numa fatura paga). */
  payments: Transaction[]
  empty: boolean
  canPay: boolean
  /** Outra fatura deve agora (a fechada): o botão desta fica em segundo plano. */
  otherDue: boolean
  onPay(): void
  onSelect(id: number): void
}

/** A fatura escolhida: título, estado, o número em destaque com a ação de pagar e o extrato. */
export function InvoicePanel({ invoice, statement, payments, empty, canPay, otherDue, onPay, onSelect }: PanelProps) {
  const today = useToday()
  const { result, role } = statement
  const state = stateLabel(invoice, statement)
  const due = dueText(invoice.dueDate, today)
  const lastPayment = payments.reduce<string | null>((last, p) => (!last || p.date > last ? p.date : last), null)

  return (
    <section className={styles.panel} aria-label={invoiceTitle(invoice, today)}>
      <header className={styles.head}>
        <div className={styles.titleBlock}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{invoiceTitle(invoice, today)}</h2>
            <span className={styles.state} data-state={state.key}>
              {state.text}
            </span>
          </div>
          {role !== 'aberta' && <p className={styles.dates}>{invoiceDates(invoice, today)}</p>}
        </div>

        <div className={styles.focal} data-kind={result.kind}>
          {result.kind === 'paga' ? (
            <p className={styles.paid}>
              <Check size={18} strokeWidth={2} aria-hidden />
              <span>
                Paga{lastPayment && <small> em {dayMonth(lastPayment)}</small>}
              </span>
            </p>
          ) : result.kind === 'passou' ? (
            <p className={styles.passed}>
              {result.label} · <span className={styles.amount}>{formatBRL(result.cents)}</span>
            </p>
          ) : !empty ? (
            <>
              <span className={styles.focalLabel}>{result.kind === 'credito' ? 'Crédito de' : result.label}</span>
              <RollingNumber cents={result.cents} className={styles.figure} />
              {result.kind === 'falta' && (
                <span className={styles.when} data-overdue={due.overdue || undefined}>
                  {due.text}
                </span>
              )}
              {role === 'aberta' && <span className={styles.when}>{invoiceDates(invoice, today)}</span>}
            </>
          ) : null}
          {canPay && (
            <Button
              variant={otherDue || result.kind !== 'falta' ? 'secondary' : 'primary'}
              icon={Wallet}
              onClick={onPay}
              className={styles.pay}
            >
              {role === 'aberta' ? 'Adiantar pagamento' : 'Pagar fatura'}
            </Button>
          )}
        </div>
      </header>

      {statement.separate && (
        <p className={styles.separate}>
          A {invoiceName(statement.separate.invoice, today)} ({formatBRL(statement.separate.cents)}) se paga separada.{' '}
          <button type="button" className={styles.link} onClick={() => onSelect(statement.separate!.invoice.id)}>
            Ver a fatura
          </button>
        </p>
      )}

      {empty ? (
        <div className={styles.calm}>
          <ReceiptText size={22} strokeWidth={1.5} aria-hidden />
          <p>
            {role === 'aberta' || role === 'prevista'
              ? `Nada nesta fatura por enquanto. Compras até ${dayMonth(addDays(invoice.closingDate, -1))} entram nela.`
              : 'Nenhuma compra nem pagamento nesta fatura.'}
          </p>
        </div>
      ) : (
        <dl className={styles.statement}>
          {statement.lines
            .filter((line) => line.cents !== 0 || line.key === 'compras')
            .map((line) => (
              <div key={line.key} className={styles.line} data-key={line.key}>
                <dt>
                  {line.label}
                  {line.sub && <small>{line.sub}</small>}
                </dt>
                <dd>{formatBRL(line.cents)}</dd>
              </div>
            ))}
          <div className={styles.result} data-kind={result.kind}>
            <dt>{result.kind === 'credito' ? 'Crédito para a próxima fatura' : result.label}</dt>
            <dd>{formatBRL(result.cents)}</dd>
          </div>
        </dl>
      )}
    </section>
  )
}
