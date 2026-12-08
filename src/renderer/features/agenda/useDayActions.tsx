import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { CalendarItem, CardSummary } from '@shared/api'
import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, InvoiceView, Transaction, TransactionInput, TxKind } from '@shared/types'
import { callApi, grao } from '../../api'
import { useFailureToast, useUndoToast } from '../../feedback'
import { go, openBill, openCard } from '../../nav'
import { invalidateAll, keys } from '../../queries'
import { useToday } from '../../today'
import { Modal } from '../../ui/Modal'
import { invoiceName, payableInvoices } from '../invoice/invoiceText'
import { PayInvoice } from '../invoice/PayInvoice'
import { useStalePayGuard } from '../invoice/useStalePayGuard'
import { openQuickEntry, openTransactionEditor } from '../transaction-form/QuickEntry'
import { MarkPaid, type PayableItem, type Payment } from '../transaction-list/MarkPaid'

type Payable = Extract<CalendarItem, { type: 'lancamento' | 'previsto' }>

const toInput = ({ id: _id, ...rest }: Transaction): TransactionInput => rest

const payableOf = (item: Payable): PayableItem =>
  item.type === 'lancamento'
    ? item.tx
    : {
        kind: item.kind, date: item.date, amountCents: item.amountCents, accountId: item.accountId,
        destAccountId: item.destAccountId, description: item.description
      }

/** "Marcar como pago", ou "Marcar como recebido" numa receita pendente: o botão e o título do modal. */
export const markPaidLabel = (kind: TxKind): string => (kind === 'receita' ? 'Marcar como recebido' : 'Marcar como pago')

/** O título do modal é a ação que a pessoa escolheu. */
const markTitle = (item: Payable): string =>
  item.type === 'lancamento' ? markPaidLabel(item.tx.kind) : item.kind === 'receita' ? 'Receber agora' : 'Pagar agora'

// O que se faz com um item da agenda (o painel do dia do Calendário e as Próximas contas do Início), pelos
// fluxos de sempre. Fica fora das duas telas porque as duas usam.

/** O que a pessoa pode fazer com um item da agenda; cada tela decide como (os fluxos de sempre). */
export interface DayActions {
  /** A fatura pode ser paga daqui (a fechada que deve ou a aberta). */
  canPay(item: Extract<CalendarItem, { type: 'fatura' }>): boolean
  /** As faturas do cartão não carregaram: sem elas não dá para pagar daqui. */
  invoicesFailed(cardId: number): boolean
  retryInvoices(): void
  payInvoice(item: Extract<CalendarItem, { type: 'fatura' }>): void
  markPaid(item: Extract<CalendarItem, { type: 'lancamento' }>): void
  payEarly(item: Extract<CalendarItem, { type: 'previsto' }>): void
  openTransaction(tx: Transaction): void
  openInvoice(cardId: number, invoiceId: number): void
  /** A conta fixa (ou, sem ela, a tela de contas fixas). */
  openBill(recurrenceId: number | null): void
  newEntry(date: ISODate): void
}

/** Faturas de cada cartão ativo: para saber quais se pagam daqui e para o modal de pagar. */
export function useCardInvoices(cards: CardSummary[]) {
  const active = useMemo(() => cards.filter((c) => !c.archived), [cards])
  // Juntadas num mapa só quando alguma consulta muda (o `combine` estável é memorizado pela biblioteca).
  const combine = useCallback(
    (results: { data?: InvoiceView[]; isError: boolean }[]) => {
      const byCard = new Map<number, InvoiceView[]>()
      const failed = new Set<number>()
      active.forEach((c, i) => {
        const r = results[i]
        if (r?.data) byCard.set(c.id, r.data)
        else if (r?.isError) failed.add(c.id)
      })
      return { byCard, failed }
    },
    [active]
  )
  return useQueries({
    queries: active.map((c) => ({
      queryKey: keys.invoices(c.id),
      queryFn: async () => {
        const result = await grao.cards.invoices(c.id)
        if (!result.ok) throw new Error(result.error)
        return result.value
      }
    })),
    combine
  })
}

interface Options {
  cards: CardSummary[]
  accounts: Account[]
  invoices: { byCard: Map<number, InvoiceView[]>; failed: Set<number> }
  /** Fecha o painel do dia (antes de ir para outra tela ou abrir outra gaveta). */
  closePanel(): void
}

/**
 * O que o painel do dia faz, pelos fluxos de sempre: "Marcar como pago" e "Pagar agora" (a confirmação que
 * pede data e conta), "Pagar fatura" (o pagamento da fatura), abrir o lançamento, a fatura e a conta fixa, e
 * lançar no dia. Toda gravação passa por `callApi` e oferece o "Desfazer" antes de esperar a releitura.
 * Devolve as ações e os modais (para a tela pôr na árvore).
 */
export function useDayActions({ cards, accounts, invoices, closePanel }: Options): { actions: DayActions; dialogs: ReactNode } {
  const today = useToday()
  const failed = useFailureToast()
  const offerUndo = useUndoToast()
  const [paying, setPaying] = useState<{ cardId: number; invoiceId: number } | null>(null)
  const [marking, setMarking] = useState<Payable | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  async function confirmPaid(item: Payable, payment: Payment): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      if (item.type === 'lancamento') {
        const tx = item.tx
        const result = await callApi(() =>
          grao.transactions.update(tx.id, { ...toInput(tx), status: 'pago', date: payment.date, accountId: payment.accountId })
        )
        setMarking(null)
        if (!result.ok) return void (await failed(result))
        offerUndo(
          tx.kind === 'receita' ? 'Marcado como recebido' : 'Marcado como pago',
          () => grao.transactions.update(tx.id, { ...toInput(result.value), status: tx.status, date: tx.date, accountId: tx.accountId }),
          'Voltou a ficar pendente'
        )
      } else {
        const result = await callApi(() => grao.recurrences.settle(item.recurrenceId, item.date, payment))
        setMarking(null)
        if (!result.ok) return void (await failed(result))
        const paid = result.value
        offerUndo(
          `${item.description || 'Conta fixa'} ${item.kind === 'receita' ? 'recebida' : 'paga'} antes do dia`,
          () => grao.transactions.remove(paid.id),
          'Pagamento desfeito'
        )
      }
      await invalidateAll()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const cardsById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const payCard = paying ? cardsById.get(paying.cardId) : undefined
  const payList = paying ? invoices.byCard.get(paying.cardId) : undefined
  const payInvoice = paying ? payList?.find((v) => v.id === paying.invoiceId) : undefined
  const payable = useMemo(() => (payCard && payList ? payableInvoices(payList, payCard.position.openMonth) : []), [payCard, payList])

  // A fatura do pagamento deixou de se pagar (paga em outra tela, por exemplo): fecha com um aviso.
  const closePay = useCallback(() => setPaying(null), [])
  useStalePayGuard(paying?.invoiceId ?? null, payCard ? payList : undefined, payable, closePay)

  const onPaid = useCallback(
    (payment: Transaction) => {
      setPaying(null)
      offerUndo(`Pagamento de ${formatBRL(payment.amountCents)} registrado`, () => grao.transactions.remove(payment.id), 'Pagamento desfeito')
    },
    [offerUndo]
  )

  const actions: DayActions = {
    canPay: (item) => {
      const card = cardsById.get(item.cardId)
      const list = invoices.byCard.get(item.cardId)
      return !!card && !!list && payableInvoices(list, card.position.openMonth).some((v) => v.id === item.invoiceId)
    },
    invoicesFailed: (cardId) => invoices.failed.has(cardId),
    retryInvoices: () => void invalidateAll(),
    payInvoice: (item) => setPaying({ cardId: item.cardId, invoiceId: item.invoiceId }),
    markPaid: (item) => setMarking(item),
    payEarly: (item) => setMarking(item),
    openTransaction: (tx) => {
      closePanel()
      openTransactionEditor(tx)
    },
    openInvoice: (cardId, invoiceId) => {
      closePanel()
      openCard(cardId, invoiceId)
    },
    openBill: (id) => {
      closePanel()
      if (id === null) go('recorrentes')
      else openBill(id)
    },
    newEntry: (date: ISODate) => {
      closePanel()
      openQuickEntry({ date })
    }
  }

  const dialogs = (
    <>
      <Modal
        open={payCard !== undefined && payInvoice !== undefined && payable.some((v) => v.id === payInvoice.id)}
        onClose={closePay}
        title={payInvoice ? `Pagar ${invoiceName(payInvoice, today)}` : 'Pagar fatura'}
      >
        {payCard && payList && payInvoice && (
          <PayInvoice
            card={payCard}
            invoices={payList}
            invoiceId={payInvoice.id}
            onInvoiceChange={(invoiceId) => setPaying({ cardId: payCard.id, invoiceId })}
            onDone={onPaid}
            onCancel={closePay}
          />
        )}
      </Modal>

      <Modal open={marking !== null} onClose={() => !busy && setMarking(null)} title={marking ? markTitle(marking) : ''}>
        {marking && (
          <MarkPaid
            tx={payableOf(marking)}
            accounts={accounts}
            busy={busy}
            onConfirm={(payment) => void confirmPaid(marking, payment)}
            onCancel={() => setMarking(null)}
          />
        )}
      </Modal>
    </>
  )

  return { actions, dialogs }
}
