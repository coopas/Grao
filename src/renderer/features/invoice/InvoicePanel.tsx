import { Check, ReceiptText, Wallet } from 'lucide-react'
import { addDays } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView } from '@shared/types'
import { dueText } from '../../dueText'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { RollingNumber } from '../../ui/RollingNumber'
import { dayMonth } from '../../dateWords'
import { invoiceDates, invoiceName, invoiceTitle } from './invoiceText'
import { stateLabel } from './state'
import type { Statement } from './statement'
import styles from './InvoiceView.module.css'

interface PanelProps {
  invoice: InvoiceView
  statement: Statement
  empty: boolean
  canPay: boolean
  /** Outra fatura deve agora (a fechada): o botão desta fica em segundo plano. */
  otherDue: boolean
  onPay(): void
  onSelect(id: number): void
  /**
   * As outras faturas do cartão com crédito lançado nelas (`unallocatedCents` > 0): o crédito do cartão dito em
   * toda fatura, com o atalho para a fatura onde ele está.
   */
  creditElsewhere?: InvoiceView[]
}

/** A fatura escolhida: título, estado, o número em destaque com a ação de pagar e o extrato. */
export function InvoicePanel({ invoice, statement, empty, canPay, otherDue, onPay, onSelect, creditElsewhere = [] }: PanelProps) {
  const today = useToday()
  const { result, role } = statement
  const state = stateLabel(invoice, statement)
  const due = dueText(invoice.dueDate, today)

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
                Paga{result.date && <small> em {dayMonth(result.date)}</small>}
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
              {result.kind === 'credito' && <span className={styles.when}>abate as próximas compras</span>}
              {role === 'aberta' && <span className={styles.when}>{invoiceDates(invoice, today)}</span>}
            </>
          ) : null}
          {/* Só crédito: não há o que adiantar (o crédito já abate as próximas compras). */}
          {canPay && result.kind !== 'credito' && (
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
          A {invoiceName(statement.separate.invoice, today)} ({formatBRL(statement.separate.cents)}) é paga à parte.{' '}
          <button type="button" className={styles.link} onClick={() => onSelect(statement.separate!.invoice.id)}>
            Ver a fatura
          </button>
        </p>
      )}

      {creditElsewhere.map((v) => (
        <p key={v.id} className={styles.separate} data-key="credito-cartao">
          Este cartão tem <span className={styles.amount}>{formatBRL(v.unallocatedCents)}</span> de crédito (lançado na{' '}
          {invoiceName(v, today)}) — abate as próximas compras.{' '}
          <button type="button" className={styles.link} onClick={() => onSelect(v.id)}>
            Ver a fatura
          </button>
        </p>
      ))}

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
          {result.kind !== 'credito' && (
            <div className={styles.result} data-kind={result.kind}>
              <dt>{result.label}</dt>
              <dd>{formatBRL(result.cents)}</dd>
            </div>
          )}
        </dl>
      )}

      {!empty && (statement.laterPurchasesCents > 0 || statement.laterCreditsCents > 0) && (
        <ul className={styles.later}>
          {statement.laterPurchasesCents > 0 && (
            <li>
              Compras com data depois de hoje · <span className={styles.amount}>{formatBRL(statement.laterPurchasesCents)}</span> · ainda não
              contam
            </li>
          )}
          {statement.laterCreditsCents > 0 && (
            <li>
              Estornos e pagamentos com data depois de hoje ·{' '}
              <span className={styles.amount}>{formatBRL(-statement.laterCreditsCents)}</span> · ainda não abatem
            </li>
          )}
        </ul>
      )}

      {/* Só com o crédito que o destaque já diz, o bloco repetiria o mesmo valor duas vezes: fica de fora. */}
      {!empty && statement.sent && !(result.kind === 'credito' && statement.sent.lines.every((l) => l.key === 'credito')) && (
        <dl className={styles.sent} aria-label="Estornos e pagamentos lançados nesta fatura">
          <div className={styles.sentHead}>
            <dt>Estornos e pagamentos lançados nesta fatura</dt>
            <dd>{formatBRL(statement.sent.total)}</dd>
          </div>
          {statement.sent.lines.map((line) => (
            <div key={line.key} className={styles.line} data-key={line.key}>
              <dt>
                {line.label}
                {line.sub && <small>{line.sub}</small>}
              </dt>
              <dd>{formatBRL(line.cents)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
