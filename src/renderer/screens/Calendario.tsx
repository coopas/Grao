import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQueries } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { CalendarCheck, Check, ChevronLeft, ChevronRight, CreditCard, Lock, Plus } from 'lucide-react'
import type { CalendarItem, Result } from '@shared/api'
import { addDays, addMonths, localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView, MonthKey, Transaction, TransactionInput } from '@shared/types'
import { callApi, grao } from '../api'
import { dayWords, DayPanel, type DayActions } from '../features/calendar/DayPanel'
import { firstOfMonth, monthOf, shiftMonth, shownDays } from '../features/calendar/grid'
import {
  describeItem, inMonth, isToPay, isToReceive, nextToPay, nextToPayText, sumCents, type ItemContext
} from '../features/calendar/items'
import { invoiceName, payableInvoices } from '../features/invoice/invoiceText'
import { PayInvoice } from '../features/invoice/PayInvoice'
import { openQuickEntry, openTransactionEditor } from '../features/transaction-form/QuickEntry'
import { GONE_MESSAGE, isGone } from '../features/transaction-form/stale'
import { MarkPaid, type PayableItem, type Payment } from '../features/transaction-list/MarkPaid'
import { monthLabel } from '../features/transaction-list/days'
import { go, openCard } from '../nav'
import { invalidateAll, keys, useAccounts, useCalendar, useCards, useCategories, useDashboard } from '../queries'
import { useToday } from '../today'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { reducedFade, useReducedMotion } from '../ui/motion'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from './Calendario.module.css'

/** Marcas por dia na grade; o resto vira "+N" (todas ficam no painel do dia). */
const MARKS_MAX = 3
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** Mês e dia escolhidos, lembrados enquanto o app está aberto (voltar à tela volta onde estava). */
interface Position {
  month: MonthKey
  selected: ISODate
  /** O "hoje" de quando foi lembrado: se o dia virou, quem olhava o mês de hoje passa para o novo. */
  today: ISODate
}

let remembered: Position | null = null

/** Esquece o mês e o dia lembrados (a tela volta a abrir em hoje). */
export function forgetCalendarPosition(): void {
  remembered = null
}

/** O dia virou: quem olhava o mês de hoje passa para o novo, e o dia escolhido que era hoje passa para o novo hoje. */
function rollOver(p: Position, today: ISODate): Position {
  if (p.today === today) return p
  return {
    month: p.month === monthOf(p.today) ? monthOf(today) : p.month,
    selected: p.selected === p.today ? today : p.selected,
    today
  }
}

/** "dezembro", ou "janeiro de 2027" fora do ano de hoje. */
function monthWords(month: MonthKey, today: ISODate): string {
  const name = MONTH_LONG.format(localDate(firstOfMonth(month)))
  return month.slice(0, 4) === today.slice(0, 4) ? name : `${name} de ${month.slice(0, 4)}`
}

/** Valor curto da marca: sem "R$" (o nome acessível e o painel têm o valor inteiro). */
const markCents = (cents: number, income: boolean) => `${income ? '+' : ''}${formatBRL(cents).replace(/^R\$\s/, '')}`

const toInput = ({ id: _id, ...rest }: Transaction): TransactionInput => rest

/** Estável (fora do componente): só muda quando as faturas mudam. */
const invoiceData = (results: { data?: InvoiceView[] }[]) => results.map((r) => r.data)

type Payable = Extract<CalendarItem, { type: 'lancamento' | 'previsto' }>

const payableOf = (item: Payable): PayableItem =>
  item.type === 'lancamento'
    ? item.tx
    : {
        kind: item.kind, date: item.date, amountCents: item.amountCents, accountId: item.accountId,
        destAccountId: item.destAccountId, description: item.description
      }

export function Calendario() {
  const today = useToday()
  const toast = useToast()
  const reduced = useReducedMotion()

  const [position, setPosition] = useState<Position>(() => rollOver(remembered ?? { month: monthOf(today), selected: today, today }, today))
  useEffect(() => setPosition((p) => rollOver(p, today)), [today])
  useEffect(() => {
    remembered = position
  }, [position])
  const { month, selected } = position

  const [openDay, setOpenDay] = useState<ISODate | null>(null)
  const [paying, setPaying] = useState<{ cardId: number; invoiceId: number } | null>(null)
  const [marking, setMarking] = useState<Payable | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  // Dados: a faixa das semanas mostradas, contas, cartões com as faturas e, no mês de hoje, o painel.
  const days = useMemo(() => shownDays(month), [month])
  const weeks = days.length / 7
  const calendar = useCalendar(days[0], days[days.length - 1])
  const { data: accounts = [] } = useAccounts()
  const { data: cards = [] } = useCards()
  const { data: categories = [] } = useCategories()
  const activeCards = useMemo(() => cards.filter((c) => !c.archived), [cards])
  const invoiceLists = useQueries({
    queries: activeCards.map((c) => ({
      queryKey: keys.invoices(c.id),
      queryFn: async () => {
        const result = await grao.cards.invoices(c.id)
        if (!result.ok) throw new Error(result.error)
        return result.value
      }
    })),
    combine: invoiceData
  })
  const isCurrent = month === monthOf(today)
  const dashboard = useDashboard('mes', today, isCurrent)

  const cardsById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const invoicesByCard = useMemo(() => {
    const map = new Map<number, InvoiceView[]>()
    activeCards.forEach((c, i) => {
      const list = invoiceLists[i]
      if (list) map.set(c.id, list)
    })
    return map
  }, [activeCards, invoiceLists])
  const context = useMemo<ItemContext>(() => {
    const invoices = new Map<number, InvoiceView>()
    for (const list of invoicesByCard.values()) for (const v of list) invoices.set(v.id, v)
    return { today, accounts: new Map(accounts.map((a) => [a.id, a])), cards: cardsById, invoices }
  }, [today, accounts, cardsById, invoicesByCard])

  const items = useMemo(() => calendar.data ?? [], [calendar.data])
  const byDay = useMemo(() => {
    const map = new Map<ISODate, CalendarItem[]>()
    for (const item of items) map.set(item.date, [...(map.get(item.date) ?? []), item])
    return map
  }, [items])

  // O resumo do mês. No mês de hoje, o "a pagar" e o próximo vencimento são os do Início (a API já soma o
  // que venceu antes); nos outros, a soma dos itens do mês pela mesma regra.
  const archived = useMemo(() => new Set(accounts.filter((a) => a.archived).map((a) => a.id)), [accounts])
  const monthItems = useMemo(() => items.filter((i) => inMonth(i, month)), [items, month])
  const toPay = monthItems.filter((i) => isToPay(i, archived))
  const toPayCents = isCurrent ? (dashboard.data?.monthToPayCents ?? null) : calendar.data ? sumCents(toPay) : null
  const toReceiveCents = calendar.data ? sumCents(monthItems.filter((i) => isToReceive(i, archived))) : null
  const next = isCurrent ? (dashboard.data?.agenda.find((i) => isToPay(i, archived)) ?? null) : nextToPay(toPay, today)
  const words = monthWords(month, today)
  const loaded = calendar.data !== undefined && (!isCurrent || dashboard.data !== undefined)
  const subtitle = next
    ? nextToPayText(next, today)
    : loaded
      ? month < monthOf(today) ? `Nada ficou a pagar em ${words}` : `Nada a pagar pela frente em ${words}`
      : ' '

  // Teclado e foco: o dia escolhido é o único da grade no Tab; as setas o movem.
  const gridRef = useRef<HTMLDivElement>(null)
  const focusPending = useRef(false)
  useEffect(() => {
    if (!focusPending.current) return
    focusPending.current = false
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${selected}"]`)?.focus()
  }, [selected, month])

  const moveTo = useCallback((date: ISODate, focus: boolean) => {
    focusPending.current = focus
    setPosition((p) => ({ ...p, month: monthOf(date), selected: date }))
  }, [])

  function stepMonth(n: number): void {
    setPosition((p) => {
      const date = monthOf(p.selected) === p.month ? addMonths(p.selected, n) : firstOfMonth(shiftMonth(p.month, n))
      return { ...p, month: monthOf(date), selected: date }
    })
  }

  const openDayPanel = useCallback((date: ISODate) => {
    setPosition((p) => ({ ...p, selected: date }))
    setOpenDay(date)
  }, [])

  function onGridKey(event: KeyboardEvent<HTMLDivElement>): void {
    const from = (event.target as HTMLElement).closest<HTMLElement>('[data-date]')?.dataset.date ?? selected
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    let next: ISODate | null = null
    if (event.key in step) next = addDays(from, step[event.key])
    else if (event.key === 'PageUp' || event.key === 'PageDown') next = addMonths(from, event.key === 'PageDown' ? 1 : -1)
    else if (event.key === 'Home') next = today
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openDayPanel(from)
      return
    }
    if (next === null) return
    event.preventDefault()
    moveTo(next, true)
  }

  const focusable = days.includes(selected) ? selected : firstOfMonth(month)

  // Gravações: a confirmação de sempre (data e conta), o pagamento da fatura de sempre; "Desfazer" antes da releitura.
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
          'Marcado como pago',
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

  const payCard = paying ? cardsById.get(paying.cardId) : undefined
  const payList = paying ? invoicesByCard.get(paying.cardId) : undefined
  const payInvoice = paying ? payList?.find((v) => v.id === paying.invoiceId) : undefined
  const payable = payCard && payList ? payableInvoices(payList, payCard.position.openMonth) : []

  // A fatura do pagamento deixou de se pagar (paga em outra tela, por exemplo): fecha com um aviso.
  useEffect(() => {
    if (!paying || !payCard || !payList) return
    if (payable.some((v) => v.id === paying.invoiceId)) return
    setPaying(null)
    toast.show(payInvoice ? `A ${invoiceName(payInvoice, today)} não tem mais o que pagar` : 'Essa fatura não existe mais')
  }, [paying, payCard, payList, payable, payInvoice, toast, today])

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
      const list = invoicesByCard.get(item.cardId)
      return !!card && !!list && payableInvoices(list, card.position.openMonth).some((v) => v.id === item.invoiceId)
    },
    payInvoice: (item) => setPaying({ cardId: item.cardId, invoiceId: item.invoiceId }),
    markPaid: (item) => setMarking(item),
    payEarly: (item) => setMarking(item),
    openTransaction: (item) => {
      setOpenDay(null)
      openTransactionEditor(item.tx)
    },
    openInvoice: (cardId, invoiceId) => {
      setOpenDay(null)
      openCard(cardId, invoiceId)
    },
    openBills: () => {
      setOpenDay(null)
      go('recorrentes')
    },
    newEntry: (date) => {
      setOpenDay(null)
      openQuickEntry({ date })
    }
  }

  // Na primeira vez a tela inteira já entra com a transição do app; a grade só anima ao trocar de mês.
  const firstRender = useRef(true)
  useEffect(() => {
    firstRender.current = false
  }, [])
  const empty = calendar.isSuccess && monthItems.length === 0

  return (
    <>
      <ScreenHeader title="Calendário" subtitle={subtitle} />

      <div className={styles.toolbar}>
        <div className={styles.month} role="group" aria-label="Mês">
          <button type="button" className={styles.monthStep} aria-label="Mês anterior" onClick={() => stepMonth(-1)}>
            <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
          </button>
          <span className={styles.monthName} aria-live="polite">
            {monthLabel(firstOfMonth(month))}
          </span>
          <button type="button" className={styles.monthStep} aria-label="Próximo mês" onClick={() => stepMonth(1)}>
            <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        <Button variant="secondary" className={styles.today} onClick={() => moveTo(today, false)}>
          Hoje
        </Button>

        <section className={styles.summary} aria-label={`Resumo de ${words}`}>
          <Figure label="A pagar no mês" cents={toPayCents} />
          <Figure label="A receber" cents={toReceiveCents} />
        </section>
      </div>

      <div className={styles.calendar}>
        <div
          ref={gridRef}
          role="grid"
          aria-label={monthLabel(firstOfMonth(month))}
          aria-readonly="true"
          aria-busy={calendar.isPending}
          className={styles.grid}
          onKeyDown={onGridKey}
        >
          <div role="row" className={styles.weekdays}>
            {WEEKDAYS.map((d) => (
              <div role="columnheader" key={d} className={styles.weekday}>
                {d}
              </div>
            ))}
          </div>
          <motion.div
            key={month}
            role="rowgroup"
            className={styles.weeks}
            style={{ gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))` }}
            initial={firstRender.current ? false : reduced ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(6px)' }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)', transitionEnd: { filter: 'none' } }}
            transition={reduced ? reducedFade : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            {Array.from({ length: weeks }, (_, w) => (
              <div role="row" className={styles.week} key={days[w * 7]}>
                {days.slice(w * 7, w * 7 + 7).map((date) => (
                  <DayCell
                    key={date}
                    date={date}
                    outside={monthOf(date) !== month}
                    today={today}
                    selected={date === selected}
                    focusable={date === focusable}
                    items={byDay.get(date)}
                    context={context}
                    onOpen={openDayPanel}
                  />
                ))}
              </div>
            ))}
          </motion.div>
        </div>

        {calendar.isError && (
          <div className={styles.overlay} role="alert">
            <p className={styles.overlayText}>Não foi possível carregar o calendário.</p>
            <Button variant="secondary" onClick={() => void calendar.refetch()}>
              Tentar de novo
            </Button>
          </div>
        )}
        {empty && (
          <div className={styles.overlay}>
            <CalendarCheck size={22} strokeWidth={1.5} aria-hidden className={styles.overlayIcon} />
            <h2 className={styles.overlayTitle}>Nada marcado neste mês</h2>
            <p className={styles.overlayText}>Contas a pagar, contas fixas e faturas aparecem nos seus dias.</p>
            <Button variant="secondary" icon={Plus} onClick={() => openQuickEntry({ date: isCurrent ? today : firstOfMonth(month) })}>
              Lançar neste mês
            </Button>
          </div>
        )}
      </div>

      <DayPanel
        date={openDay}
        items={openDay ? (byDay.get(openDay) ?? []) : []}
        context={context}
        cards={cards}
        categories={categories}
        actions={actions}
        onClose={() => setOpenDay(null)}
      />

      <Modal
        open={payCard !== undefined && payList !== undefined && payInvoice !== undefined && payable.some((v) => v.id === payInvoice.id)}
        onClose={() => setPaying(null)}
        title={payInvoice ? `Pagar ${invoiceName(payInvoice, today)}` : 'Pagar fatura'}
      >
        {payCard && payList && payInvoice && (
          <PayInvoice
            card={payCard}
            invoices={payList}
            invoiceId={payInvoice.id}
            onInvoiceChange={(invoiceId) => setPaying({ cardId: payCard.id, invoiceId })}
            onDone={onPaid}
            onCancel={() => setPaying(null)}
          />
        )}
      </Modal>

      <Modal open={marking !== null} onClose={() => !busy && setMarking(null)} title="Marcar como pago">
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
}

/** Um número do resumo; enquanto carrega, o lugar fica guardado (sem pulo). */
function Figure({ label, cents }: { label: string; cents: number | null }) {
  return (
    <div className={styles.figure}>
      <span className={styles.figureLabel}>{label}</span>
      {cents === null ? (
        <span className={styles.figurePending} aria-hidden>
          —
        </span>
      ) : (
        <span className={styles.figureValue}>{formatBRL(cents)}</span>
      )}
    </div>
  )
}

interface DayCellProps {
  date: ISODate
  outside: boolean
  today: ISODate
  selected: boolean
  focusable: boolean
  items: CalendarItem[] | undefined
  context: ItemContext
  onOpen(date: ISODate): void
}

/** Um dia da grade: o número, até três marcas (tipo, texto curto e valor) e "+N" quando há mais. */
const DayCell = memo(function DayCell({ date, outside, today, selected, focusable, items = [], context, onOpen }: DayCellProps) {
  const texts = items.map((i) => describeItem(i, context))
  const shown = texts.slice(0, MARKS_MAX)
  const more = texts.length - shown.length
  const isToday = date === today
  const label = [dayWords(date, today), isToday && 'hoje', texts.length > 0 && `${texts.length} ${texts.length === 1 ? 'item' : 'itens'}`]
    .filter(Boolean)
    .join(', ')
  return (
    <div
      role="gridcell"
      className={styles.day}
      data-date={date}
      data-outside={outside || undefined}
      aria-current={isToday ? 'date' : undefined}
      aria-selected={selected}
      aria-label={label}
      tabIndex={focusable ? 0 : -1}
      onClick={() => onOpen(date)}
    >
      <div className={styles.dayHead}>
        <span className={styles.dayNumber}>{Number(date.slice(8, 10))}</span>
        {more > 0 && (
          <span className={styles.more} aria-hidden>
            +{more}
          </span>
        )}
      </div>
      {shown.length > 0 && (
        <ul className={styles.marks}>
          {shown.map((t, i) => (
            <li key={t.key} className={styles.mark} data-tone={t.tone} data-kind={items[i].type} title={t.sentence}>
              <MarkIcon kind={items[i].type} done={t.tone === 'feito'} />
              <span className={styles.markLabel} aria-hidden>
                {t.short}
              </span>
              {t.cents !== null && t.cents !== 0 && (
                <span className={styles.markAmount} aria-hidden>
                  {markCents(t.cents, t.income)}
                </span>
              )}
              <span className="visually-hidden">{t.sentence}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
})

/** O tipo da marca: o cartão no vencimento da fatura, o cadeado no fechamento, o visto no que já foi feito e um ponto no resto. */
function MarkIcon({ kind, done }: { kind: CalendarItem['type']; done: boolean }) {
  if (kind === 'fatura') return <CreditCard className={styles.icon} size={11} strokeWidth={2} aria-hidden />
  if (kind === 'fechamento') return <Lock className={styles.icon} size={10} strokeWidth={2.25} aria-hidden />
  if (done) return <Check className={styles.icon} size={10} strokeWidth={2.5} aria-hidden />
  return <span className={styles.dot} aria-hidden />
}
