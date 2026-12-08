import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ReceiptText, Trash2, Wallet } from 'lucide-react'
import type { CardSummary, Result } from '@shared/api'
import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView, Transaction } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll, keys, queryClient, useAccounts, useCategories, useInvoices, useTransactions } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { RollingNumber } from '../../ui/RollingNumber'
import { useToast } from '../../ui/Toast'
import { openTransactionEditor } from '../transaction-form/QuickEntry'
import { GONE_MESSAGE, isGone } from '../transaction-form/stale'
import { dayLabel, groupByDay } from '../transaction-list/days'
import { TransactionRow, type RowActions } from '../transaction-list/TransactionRow'
import {
  dayMonth, dueMonthAbbr, invoiceDates, invoiceName, invoiceRole, invoiceStatement, invoiceTitle, payableInvoices,
  STATE_TEXT, type InvoiceRole
} from './invoiceText'
import { PayInvoice } from './PayInvoice'
import styles from './InvoiceView.module.css'

/** Aviso antes de mexer numa compra de fatura que já fechou (a Tarefa 12 usa o mesmo). */
export const CLOSED_INVOICE_WARNING =
  'Esta compra está numa fatura já fechada. O total dela muda e ela pode voltar a ficar em aberto.'

const TOAST_TEXT_MAX = 40
const clamp = (text: string) => (text.length > TOAST_TEXT_MAX ? `${text.slice(0, TOAST_TEXT_MAX - 1).trimEnd()}…` : text)

/**
 * Um "Desfazer" por vez: oferecer outro, ou fazer qualquer outra gravação na tela, tira o anterior do ar
 * (desfazer algo depois de outra mudança poderia duplicar linhas). Cada um roda uma vez só.
 */
function useUndo() {
  const toast = useToast()
  const current = useRef<number | null>(null)
  const settle = useCallback(() => {
    if (current.current !== null) toast.dismiss(current.current)
    current.current = null
  }, [toast])
  const offer = useCallback(
    (message: string, undo: () => Promise<void>) => {
      settle()
      let used = false
      const id = toast.showAction(message, {
        label: 'Desfazer',
        run() {
          if (used || current.current !== id) return
          used = true
          current.current = null
          void undo()
        }
      })
      current.current = id
    },
    [settle, toast]
  )
  return { offer, settle }
}

/** Fatura que pede atenção primeiro: a fechada que ainda deve, senão a aberta, senão a última. */
function firstInvoice(invoices: InvoiceView[], card: CardSummary): InvoiceView | undefined {
  const openMonth = card.position.openMonth
  const due = invoices.find((v) => invoiceRole(v, invoices, openMonth) === 'fechada' && v.dueCents > 0)
  return due ?? invoices.find((v) => v.closeMonth === openMonth) ?? invoices[invoices.length - 1]
}

/** Estado como a tela mostra: futura é "Prevista"; a que levou o saldo adiante nunca é "Vencida". */
function stateLabel(inv: InvoiceView, role: InvoiceRole): { key: string; text: string } {
  if (role === 'prevista') return { key: 'prevista', text: 'Prevista' }
  const state = inv.rolledOver && inv.state === 'vencida' ? 'fechada' : inv.state
  return { key: state, text: STATE_TEXT[state] }
}

type Confirm = { action: 'remove' | 'edit'; tx: Transaction; closed: boolean }

interface CardInvoicesProps {
  card: CardSummary
  /** Fatura pedida por outra tela (`openCard(cardId, invoiceId)`). */
  focusId?: number
}

/** Detalhe do cartão: as faturas, uma por vez, com o extrato, as compras, os pagamentos e "Pagar fatura". */
export function CardInvoices({ card, focusId }: CardInvoicesProps) {
  const today = useToday()
  const toast = useToast()
  const undo = useUndo()
  const { data: invoices, isError } = useInvoices(card.id)
  const [selectedId, setSelectedId] = useState<number | null>(focusId ?? null)
  const [paying, setPaying] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const busy = useRef(false)
  const openMonth = card.position.openMonth

  useEffect(() => {
    if (focusId !== undefined) setSelectedId(focusId)
  }, [focusId])

  const selected = invoices?.find((v) => v.id === selectedId) ?? (invoices ? firstInvoice(invoices, card) : undefined)

  const failed = useCallback(
    async (result: Extract<Result<unknown>, { ok: false }>) => {
      if (isGone(result)) {
        await invalidateAll()
        toast.show(GONE_MESSAGE)
      } else {
        toast.show(result.error)
      }
    },
    [toast]
  )

  /** Uma gravação por vez; antes dela, o "Desfazer" anterior sai do ar. */
  const mutate = useCallback(
    async (work: () => Promise<void>) => {
      if (busy.current) return
      busy.current = true
      undo.settle()
      try {
        await work()
      } finally {
        busy.current = false
      }
    },
    [undo]
  )

  const restoreWith = useCallback(
    (call: () => Promise<Result<unknown>>, done: string) => async () => {
      const back = await callApi(call)
      await invalidateAll()
      toast.show(back.ok ? done : back.error)
    },
    [toast]
  )

  const removeOne = useCallback(
    (tx: Transaction) =>
      mutate(async () => {
        const result = await callApi(() => grao.transactions.remove(tx.id))
        if (!result.ok) return void (await failed(result))
        await invalidateAll()
        const removed = result.value
        undo.offer(
          removed.description ? `“${clamp(removed.description)}” foi excluída` : 'Compra excluída',
          restoreWith(() => grao.transactions.restore(removed), 'Compra restaurada')
        )
      }),
    [failed, mutate, restoreWith, undo]
  )

  const removeFollowing = useCallback(
    (tx: Transaction) =>
      mutate(async () => {
        const result = await callApi(() => grao.transactions.removeGroup(tx.id))
        if (!result.ok) return void (await failed(result))
        await invalidateAll()
        const rows = result.value
        undo.offer(
          rows.length === 1 ? '1 parcela excluída' : `${rows.length} parcelas excluídas`,
          restoreWith(() => grao.transactions.restoreMany(rows), rows.length === 1 ? 'Parcela restaurada' : 'Parcelas restauradas')
        )
      }),
    [failed, mutate, restoreWith, undo]
  )

  const removePayment = useCallback(
    (payment: Transaction) =>
      mutate(async () => {
        const result = await callApi(() => grao.transactions.remove(payment.id))
        if (!result.ok) return void (await failed(result))
        await invalidateAll()
        const removed = result.value
        undo.offer(
          `Pagamento de ${formatBRL(removed.amountCents)} excluído`,
          restoreWith(() => grao.transactions.restore(removed), 'Pagamento restaurado')
        )
      }),
    [failed, mutate, restoreWith, undo]
  )

  const move = useCallback(
    (tx: Transaction, direction: -1 | 1) =>
      mutate(async () => {
        const before = queryClient.getQueryData<InvoiceView[]>(keys.invoices(card.id)) ?? []
        const result = await callApi(() => grao.transactions.move(tx.id, direction))
        if (!result.ok) return void (await failed(result))
        await invalidateAll()
        const after = queryClient.getQueryData<InvoiceView[]>(keys.invoices(card.id)) ?? []
        const targetId = (result.value.find((r) => r.id === tx.id) ?? result.value[0])?.invoiceId
        const target = after.find((v) => v.id === targetId)
        const was = before.find((v) => v.id === targetId)
        const where = target ? invoiceName(target, today) : direction === 1 ? 'fatura seguinte' : 'fatura anterior'
        const what = result.value.length > 1 ? `Parcelas movidas para a ${where}` : `Movida para a ${where}`
        const owes = target && invoiceRole(target, after, openMonth) !== 'prevista' && target.remainingCents > 0
        const message =
          was?.state === 'paga' && owes
            ? `${what}, que estava paga: agora ela tem ${formatBRL(target.remainingCents)} em aberto`
            : what
        undo.offer(message, async () => {
          const back = await callApi(() => grao.transactions.move(tx.id, direction === 1 ? -1 : 1))
          await invalidateAll()
          toast.show(back.ok ? 'Voltou para a fatura de antes' : back.error)
        })
      }),
    [card.id, failed, mutate, openMonth, today, toast, undo]
  )

  const onPaid = useCallback(
    (payment: Transaction) => {
      setPaying(null)
      undo.offer(`Pagamento de ${formatBRL(payment.amountCents)} registrado`, async () => {
        const back = await callApi(() => grao.transactions.remove(payment.id))
        await invalidateAll()
        toast.show(back.ok ? 'Pagamento desfeito' : back.error)
      })
    },
    [toast, undo]
  )

  if (isError) return <p className={styles.notice}>Não foi possível carregar as faturas.</p>
  if (!invoices) return null
  if (!selected) {
    return (
      <div className={styles.calm}>
        <ReceiptText size={22} strokeWidth={1.5} aria-hidden />
        <p>Nenhuma fatura ainda. As compras neste cartão aparecem aqui, cada uma na fatura em que cai.</p>
      </div>
    )
  }

  const index = invoices.findIndex((v) => v.id === selected.id)
  const role = invoiceRole(selected, invoices, openMonth)
  const closed = role === 'fechada' || role === 'antiga'
  const payable = payableInvoices(invoices, openMonth)
  const payingInvoice = paying === null ? undefined : invoices.find((v) => v.id === paying)

  return (
    <div className={styles.view}>
      <InvoiceStrip invoices={invoices} selected={selected} openMonth={openMonth} today={today} onSelect={setSelectedId} index={index} />

      <InvoicePanel
        key={selected.id}
        card={card}
        invoice={selected}
        invoices={invoices}
        role={role}
        canPay={payable.some((v) => v.id === selected.id)}
        onPay={() => setPaying(selected.id)}
        actions={{
          edit: (tx) => (closed ? setConfirm({ action: 'edit', tx, closed }) : openTransactionEditor(tx)),
          remove: (tx) =>
            tx.installment || closed ? setConfirm({ action: 'remove', tx, closed }) : void removeOne(tx),
          move: (tx, direction) => void move(tx, direction)
        }}
        onRemovePayment={(p) => void removePayment(p)}
      />

      <Modal
        open={payingInvoice !== undefined}
        onClose={() => setPaying(null)}
        title={payingInvoice ? `Pagar ${invoiceName(payingInvoice, today)}` : 'Pagar fatura'}
      >
        {payingInvoice && (
          <PayInvoice
            card={card}
            invoices={invoices}
            invoiceId={payingInvoice.id}
            onInvoiceChange={setPaying}
            onDone={onPaid}
            onCancel={() => setPaying(null)}
          />
        )}
      </Modal>

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={
          confirm?.action === 'edit'
            ? 'Editar compra de fatura fechada?'
            : confirm?.tx.installment
              ? `Excluir a parcela ${confirm.tx.installment.number}/${confirm.tx.installment.count}?`
              : 'Excluir compra?'
        }
      >
        {confirm && (
          <ConfirmRow
            confirm={confirm}
            onCancel={() => setConfirm(null)}
            onEdit={() => {
              setConfirm(null)
              undo.settle()
              openTransactionEditor(confirm.tx)
            }}
            onRemove={(scope) => {
              setConfirm(null)
              void (scope === 'esta-e-proximas' ? removeFollowing(confirm.tx) : removeOne(confirm.tx))
            }}
          />
        )}
      </Modal>
    </div>
  )
}

interface StripProps {
  invoices: InvoiceView[]
  selected: InvoiceView
  index: number
  openMonth: string
  today: ISODate
  onSelect(id: number): void
}

/** Anterior, a faixa compacta dos meses (pelo mês do vencimento) e a seguinte. */
function InvoiceStrip({ invoices, selected, index, openMonth, today, onSelect }: StripProps) {
  const listRef = useRef<HTMLDivElement>(null)

  // A escolhida sempre à vista na faixa.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')
    el?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [selected.id])

  const step = (n: number) => {
    const next = invoices[index + n]
    if (next) onSelect(next.id)
  }

  return (
    <nav className={styles.strip} aria-label="Faturas do cartão">
      <button type="button" className={styles.step} aria-label="Fatura anterior" disabled={index <= 0} onClick={() => step(-1)}>
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
      </button>
      <div className={styles.months} ref={listRef}>
        {invoices.map((v, k) => {
          const role = invoiceRole(v, invoices, openMonth)
          const state = stateLabel(v, role)
          const year = v.dueDate.slice(0, 4)
          const showYear = year !== today.slice(0, 4) && (k === 0 || invoices[k - 1].dueDate.slice(0, 4) !== year)
          const attention = role === 'fechada' && v.dueCents > 0
          return (
            <button
              key={v.id}
              type="button"
              className={styles.month}
              aria-current={v.id === selected.id ? 'true' : undefined}
              aria-label={`${invoiceTitle(v, today)}, ${state.text.toLowerCase()}`}
              data-role={role}
              data-state={state.key}
              onClick={() => onSelect(v.id)}
            >
              <span className={styles.monthName}>
                {dueMonthAbbr(v)}
                {showYear && <small> {year}</small>}
              </span>
              <span className={styles.dot} data-mark={state.key === 'vencida' ? 'vencida' : attention ? 'deve' : role === 'aberta' ? 'aberta' : undefined} aria-hidden />
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className={styles.step}
        aria-label="Próxima fatura"
        disabled={index >= invoices.length - 1}
        onClick={() => step(1)}
      >
        <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
      </button>
    </nav>
  )
}

interface PanelProps {
  card: CardSummary
  invoice: InvoiceView
  invoices: InvoiceView[]
  role: InvoiceRole
  canPay: boolean
  onPay(): void
  actions: RowActions
  onRemovePayment(p: Transaction): void
}

/** A fatura escolhida: título, datas, estado, o que falta em destaque, o extrato e as linhas dela. */
function InvoicePanel({ card, invoice, invoices, role, canPay, onPay, actions, onRemovePayment }: PanelProps) {
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data: categories } = useCategories()
  const list = useTransactions({ invoiceId: invoice.id })
  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const statement = invoiceStatement(invoice, invoices, card.position.openMonth, today)
  const state = stateLabel(invoice, role)
  const purchases = useMemo(() => list.rows.filter((t) => t.destCardId === null), [list.rows])
  const payments = useMemo(() => list.rows.filter((t) => t.destCardId !== null), [list.rows])
  const groups = useMemo(() => groupByDay(purchases), [purchases])
  const { result } = statement
  const empty =
    invoice.purchasesCents === 0 && invoice.creditsCents === 0 && invoice.paymentsCents === 0 && invoice.previousCents === 0 &&
    list.isSuccess && list.rows.length === 0
  // A fechada que deve é a mais urgente: o botão dela é o primário; a aberta, com outra a pagar, fica em segundo.
  const otherDue = role === 'aberta' && invoices.some((v) => v.id !== invoice.id && invoiceRole(v, invoices, card.position.openMonth) === 'fechada' && v.dueCents > 0)

  return (
    <>
      <section className={styles.panel} aria-label={invoiceTitle(invoice, today)}>
        <header className={styles.head}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h2 className={styles.title}>{invoiceTitle(invoice, today)}</h2>
              <span className={styles.state} data-state={state.key}>
                {state.text}
              </span>
            </div>
            <p className={styles.dates}>{invoiceDates(invoice, today)}</p>
          </div>

          {(!empty || canPay) && (
            <div className={styles.focal} data-kind={result.kind}>
              {!empty && (
                <>
                  <span className={styles.focalLabel}>{result.kind === 'credito' ? 'Crédito de' : result.label}</span>
                  <RollingNumber cents={result.cents} className={styles.figure} />
                </>
              )}
              {canPay && (
                <Button
                  variant={otherDue || result.kind !== 'falta' ? 'secondary' : 'primary'}
                  icon={Wallet}
                  onClick={onPay}
                  className={styles.pay}
                >
                  {role === 'aberta' && result.kind !== 'falta' ? 'Adiantar pagamento' : 'Pagar fatura'}
                </Button>
              )}
            </div>
          )}
        </header>

        {empty ? (
          <div className={styles.calm}>
            <ReceiptText size={22} strokeWidth={1.5} aria-hidden />
            <p>
              {role === 'aberta' || role === 'prevista'
                ? `Nada nesta fatura por enquanto. Compras até ${dayMonth(addDaysBefore(invoice.closingDate))} entram nela.`
                : 'Nenhuma compra nem pagamento nesta fatura.'}
            </p>
          </div>
        ) : (
          <>
            <dl className={styles.statement}>
              {statement.lines.map((line) => (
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
            {statement.notes.map((note) => (
              <p key={note} className={styles.note}>
                {note}
              </p>
            ))}
          </>
        )}

      </section>

      {groups.length > 0 && (
        <section className={styles.list} aria-label="Compras desta fatura">
          <header className={styles.listHeader}>
            <h3>{role === 'prevista' ? 'Compras previstas' : 'Compras'}</h3>
            <span>{purchases.length === 1 ? '1 lançamento' : `${purchases.length} lançamentos`}</span>
          </header>
          {groups.map((group) => (
            <div key={group.date}>
              <h4 className={styles.day}>{dayLabel(group.date, localDate(today))}</h4>
              <ul className={styles.rows}>
                {group.rows.map((tx) => (
                  <TransactionRow key={tx.id} tx={tx} accounts={accountMap} categories={categories ?? []} actions={actions} cardName={null} />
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
      )}

      {payments.length > 0 && (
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
                  <small>de {accountMap.get(p.accountId ?? -1)?.name ?? 'Conta'}</small>
                </span>
                <span className={styles.paymentAmount}>{formatBRL(p.amountCents)}</span>
                <button
                  type="button"
                  className={styles.tool}
                  aria-label={`Excluir pagamento de ${formatBRL(p.amountCents)} de ${dayMonth(p.date)}`}
                  title="Excluir"
                  onClick={() => onRemovePayment(p)}
                >
                  <Trash2 size={15} strokeWidth={1.75} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** Véspera do fechamento: o último dia de compras que caem na fatura. */
function addDaysBefore(d: ISODate): ISODate {
  const x = localDate(d)
  x.setDate(x.getDate() - 1)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`
}

type Scope = 'so-esta' | 'esta-e-proximas'

/** Confirmação antes de excluir (parcela: "só esta" ou "esta e as próximas") ou de editar em fatura fechada. */
function ConfirmRow({
  confirm,
  onCancel,
  onEdit,
  onRemove
}: {
  confirm: Confirm
  onCancel(): void
  onEdit(): void
  onRemove(scope: Scope): void
}) {
  const { tx, closed } = confirm
  const n = tx.installment
  const what = tx.description || 'Compra'
  return (
    <div className={styles.confirm}>
      <p className={styles.confirmText}>
        {what} · <span className={styles.confirmAmount}>{formatBRL(tx.amountCents)}</span>
      </p>
      {closed && <p className={styles.confirmText}>{CLOSED_INVOICE_WARNING}</p>}
      {confirm.action === 'edit' ? (
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={onEdit}>
            Editar
          </Button>
        </div>
      ) : n ? (
        <>
          <div className={styles.scopes}>
            <button type="button" className={styles.scope} onClick={() => onRemove('so-esta')}>
              <span>Só esta</span>
              <small>
                a parcela {n.number}/{n.count}
              </small>
            </button>
            <button type="button" className={styles.scope} onClick={() => onRemove('esta-e-proximas')}>
              <span>Esta e as próximas</span>
              <small>{n.number === n.count ? 'só resta esta' : `da ${n.number}/${n.count} em diante`}</small>
            </button>
          </div>
          <div className={styles.confirmActions}>
            <Button variant="ghost" onClick={onCancel}>
              Cancelar
            </Button>
          </div>
        </>
      ) : (
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={() => onRemove('so-esta')}>
            Excluir
          </Button>
        </div>
      )}
    </div>
  )
}
