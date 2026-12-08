import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ReceiptText } from 'lucide-react'
import type { CardSummary, Result } from '@shared/api'
import { formatBRL } from '@shared/money'
import type { InvoiceView, Transaction } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll, useInvoices, useTransactions } from '../../queries'
import { useToday } from '../../today'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import { openTransactionEditor } from '../transaction-form/QuickEntry'
import { GONE_MESSAGE, isGone } from '../transaction-form/stale'
import type { RowActions } from '../transaction-list/TransactionRow'
import { InvoicePanel } from './InvoicePanel'
import { InvoicePayments, InvoicePurchases, useInvoicePayments } from './InvoiceRows'
import { InvoiceStrip } from './InvoiceStrip'
import { invoiceName, invoiceRole, payableInvoices } from './invoiceText'
import { PayInvoice } from './PayInvoice'
import { ScopeConfirm, type Scope } from './ScopeConfirm'
import { invoiceStatement } from './statement'
import styles from './InvoiceView.module.css'

export { CLOSED_INVOICE_WARNING } from './ScopeConfirm'

const TOAST_TEXT_MAX = 40
const clamp = (text: string) => (text.length > TOAST_TEXT_MAX ? `${text.slice(0, TOAST_TEXT_MAX - 1).trimEnd()}…` : text)

/** Fatura que pede atenção primeiro: a fechada que ainda deve, senão a aberta, senão a última. */
function firstInvoice(invoices: InvoiceView[], openMonth: string): InvoiceView | undefined {
  const due = invoices.find((v) => invoiceRole(v, invoices, openMonth) === 'fechada' && v.dueCents > 0)
  return due ?? invoices.find((v) => v.closeMonth === openMonth) ?? invoices[invoices.length - 1]
}

/** Um "mover" para uma fatura que estava paga: espera as faturas relidas para dizer quanto ela voltou a dever. */
interface PendingMove {
  tx: Transaction
  rows: Transaction[]
}

type Confirm = { tx: Transaction; closed: boolean }

interface CardInvoicesProps {
  card: CardSummary
  /** Fatura pedida por outra tela (`openCard(cardId, invoiceId)`). */
  focusId?: number
}

/** Detalhe do cartão: as faturas, uma por vez, com o extrato, as compras, os pagamentos e "Pagar fatura". */
export function CardInvoices({ card, focusId }: CardInvoicesProps) {
  const today = useToday()
  const toast = useToast()
  const invoicesQuery = useInvoices(card.id)
  const invoices = invoicesQuery.data
  const openMonth = card.position.openMonth
  const [selectedId, setSelectedId] = useState<number | null>(focusId ?? null)
  const [paying, setPaying] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null)
  const busy = useRef(false)

  useEffect(() => {
    if (focusId !== undefined) setSelectedId(focusId)
  }, [focusId])

  // A fatura escolhida fica presa: uma gravação (pagar, mover) não leva a tela para outra.
  useEffect(() => {
    if (!invoices) return
    if (selectedId === null || !invoices.some((v) => v.id === selectedId)) {
      const first = firstInvoice(invoices, openMonth)
      if (first) setSelectedId(first.id)
    }
  }, [invoices, selectedId, openMonth])

  const selected = invoices?.find((v) => v.id === selectedId) ?? (invoices ? firstInvoice(invoices, openMonth) : undefined)
  const payable = useMemo(() => (invoices ? payableInvoices(invoices, openMonth) : []), [invoices, openMonth])

  // A fatura do modal de pagar deixou de se pagar (outra tela pagou, por exemplo): fecha com um aviso.
  useEffect(() => {
    if (paying === null || !invoices) return
    if (payable.some((v) => v.id === paying)) return
    const gone = invoices.find((v) => v.id === paying)
    setPaying(null)
    toast.show(gone ? `A ${invoiceName(gone, today)} não tem mais o que pagar` : 'Essa fatura não existe mais')
  }, [paying, payable, invoices, toast, today])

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

  /** Uma gravação por vez nesta tela. */
  const mutate = useCallback(async (work: () => Promise<void>) => {
    if (busy.current) return
    busy.current = true
    try {
      await work()
    } finally {
      busy.current = false
    }
  }, [])

  /** Aviso com "Desfazer" (a vaga única do app: ver `undoSlot`). */
  const offerUndo = useCallback(
    (message: string, undo: () => Promise<Result<unknown>>, done: string) =>
      toast.show(message, {
        label: 'Desfazer',
        run() {
          void (async () => {
            const back = await callApi(undo)
            await invalidateAll()
            toast.show(back.ok ? done : back.error)
          })()
        }
      }),
    [toast]
  )

  const remove = useCallback(
    (tx: Transaction, scope: Scope) =>
      mutate(async () => {
        if (scope === 'esta-e-proximas') {
          const result = await callApi(() => grao.transactions.removeGroup(tx.id))
          if (!result.ok) return void (await failed(result))
          const rows = result.value
          const plural = rows.length !== 1
          // O "Desfazer" vem antes da releitura: uma gravação feita enquanto ela corre o tira do ar, e não
          // o contrário (um "Desfazer" velho aparecendo depois de uma gravação nova).
          offerUndo(
            plural ? `${rows.length} parcelas de “${clamp(tx.description || 'Compra')}” excluídas` : `“${clamp(tx.description || 'Compra')}” foi excluída`,
            () => grao.transactions.restoreMany(rows),
            plural ? 'Parcelas restauradas' : 'Parcela restaurada'
          )
          await invalidateAll()
          return
        }
        const result = await callApi(() => grao.transactions.remove(tx.id))
        if (!result.ok) return void (await failed(result))
        const removed = result.value
        const payment = removed.destCardId !== null
        offerUndo(
          payment
            ? `Pagamento de ${formatBRL(removed.amountCents)} excluído`
            : removed.description ? `“${clamp(removed.description)}” foi excluída` : 'Compra excluída',
          () => grao.transactions.restore(removed),
          payment ? 'Pagamento restaurado' : 'Compra restaurada'
        )
        await invalidateAll()
      }),
    [failed, mutate, offerUndo]
  )

  const move = useCallback(
    (tx: Transaction, direction: -1 | 1) =>
      mutate(async () => {
        const result = await callApi(() => grao.transactions.move(tx.id, direction))
        if (!result.ok) return void (await failed(result))
        const targetId = (result.value.find((r) => r.id === tx.id) ?? result.value[0])?.invoiceId
        const target = invoices?.find((v) => v.id === targetId)
        const wasPaid = !!target && invoices !== undefined && invoiceStatement(target, invoices, openMonth, today).result.kind === 'paga'
        const where = target ? invoiceName(target, today) : direction === 1 ? 'fatura seguinte' : 'fatura anterior'
        offerUndo(
          result.value.length > 1 ? `Parcelas movidas para a ${where}` : `Movida para a ${where}`,
          () => grao.transactions.move(tx.id, direction === 1 ? -1 : 1),
          'Voltou para a fatura de antes'
        )
        await invalidateAll()
        // Se o destino estava pago, um segundo aviso (sem ação: não tira o "Desfazer" do ar) diz quanto ele
        // voltou a dever, com as faturas já relidas pelo hook.
        if (wasPaid) setPendingMove({ tx, rows: result.value })
      }),
    [failed, invoices, mutate, offerUndo, openMonth, today]
  )

  // Depois de mover, com as faturas relidas: o aviso diz para onde foi e se o destino voltou a dever.
  useEffect(() => {
    if (!pendingMove || !invoices) return
    const { tx, rows } = pendingMove
    setPendingMove(null)
    const targetId = (rows.find((r) => r.id === tx.id) ?? rows[0])?.invoiceId
    const target = invoices.find((v) => v.id === targetId)
    if (!target) return
    const name = invoiceName(target, today).replace(/^f/, 'F')
    const after = invoiceStatement(target, invoices, openMonth, today).result
    if (after.kind === 'falta') toast.show(`${name} voltou a ter ${formatBRL(after.cents)} a pagar`)
    else if (after.kind === 'passou') toast.show(`${name} voltou a ficar em aberto: ${formatBRL(after.cents)} entram na fatura a pagar`)
  }, [pendingMove, invoices, openMonth, today, toast])

  const onPaid = useCallback(
    (payment: Transaction) => {
      setPaying(null)
      offerUndo(
        `Pagamento de ${formatBRL(payment.amountCents)} registrado`,
        () => grao.transactions.remove(payment.id),
        'Pagamento desfeito'
      )
    },
    [offerUndo]
  )

  if (invoicesQuery.isError) return <p className={styles.notice}>Não foi possível carregar as faturas.</p>
  if (!invoices) return null
  if (!selected) {
    return (
      <div className={styles.calm}>
        <ReceiptText size={22} strokeWidth={1.5} aria-hidden />
        <p>Nenhuma fatura ainda. As compras neste cartão aparecem aqui, cada uma na fatura em que cai.</p>
      </div>
    )
  }

  const payingInvoice = paying === null ? undefined : payable.find((v) => v.id === paying)

  return (
    <div className={styles.view}>
      <InvoiceStrip invoices={invoices} selectedId={selected.id} openMonth={openMonth} today={today} onSelect={setSelectedId} />

      <SelectedInvoice
        key={selected.id}
        invoice={selected}
        invoices={invoices}
        openMonth={openMonth}
        canPay={payable.some((v) => v.id === selected.id)}
        onPay={() => setPaying(selected.id)}
        onSelect={setSelectedId}
        actions={{
          edit: (tx) => openTransactionEditor(tx),
          remove: (tx) => {
            const role = invoiceRole(selected, invoices, openMonth)
            const closed = role === 'fechada' || role === 'antiga'
            if (tx.installment || closed) setConfirm({ tx, closed })
            else void remove(tx, 'so-esta')
          },
          move: (tx, direction) => void move(tx, direction)
        }}
        onRemovePayment={(p) => void remove(p, 'so-esta')}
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
        title={confirm?.tx.installment ? `Excluir a parcela ${confirm.tx.installment.number}/${confirm.tx.installment.count}?` : 'Excluir compra?'}
      >
        {confirm && (
          <ScopeConfirm
            tx={confirm.tx}
            closed={confirm.closed}
            onCancel={() => setConfirm(null)}
            onRemove={(scope) => {
              setConfirm(null)
              void remove(confirm.tx, scope)
            }}
          />
        )}
      </Modal>
    </div>
  )
}

interface SelectedProps {
  invoice: InvoiceView
  invoices: InvoiceView[]
  openMonth: string
  canPay: boolean
  onPay(): void
  onSelect(id: number): void
  actions: RowActions
  onRemovePayment(p: Transaction): void
}

/** A fatura escolhida com as compras e os pagamentos dela. */
function SelectedInvoice({ invoice, invoices, openMonth, canPay, onPay, onSelect, actions, onRemovePayment }: SelectedProps) {
  const today = useToday()
  const statement = invoiceStatement(invoice, invoices, openMonth, today)
  const payments = useInvoicePayments(invoice.id)
  const all = useTransactions({ invoiceId: invoice.id })
  const empty =
    invoice.purchasesCents === 0 && invoice.creditsCents === 0 && invoice.paymentsCents === 0 && invoice.previousCents === 0 &&
    all.isSuccess && all.rows.length === 0
  const otherDue = statement.role === 'aberta' && statement.separate !== null
  return (
    <>
      <InvoicePanel
        invoice={invoice}
        statement={statement}
        empty={empty}
        canPay={canPay}
        otherDue={otherDue}
        onPay={onPay}
        onSelect={onSelect}
      />
      <InvoicePurchases invoiceId={invoice.id} future={statement.role === 'prevista'} actions={actions} />
      <InvoicePayments payments={payments} onRemove={onRemovePayment} />
    </>
  )
}
