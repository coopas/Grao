import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { motion } from 'motion/react'
import { CalendarCheck, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import type { CalendarItem, DayItem } from '@shared/api'
import { addDays, addMonths, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView, MonthKey } from '@shared/types'
import { DayCell, useShortWindow } from '../features/calendar/DayCell'
import { DayPanel } from '../features/calendar/DayPanel'
import { firstOfMonth, monthOf, shiftMonth, shownDays } from '../features/calendar/grid'
import { inMonth, paidEarly, type ItemContext } from '../features/calendar/items'
import { useTerms } from '../features/recurrence-form/useTerms'
import { monthWords } from '../features/agenda/monthWords'
import { useCardInvoices, useDayActions } from '../features/agenda/useDayActions'
import { useMonthSummary, type SummaryFigure } from '../features/calendar/useMonthSummary'
import { openQuickEntry } from '../features/transaction-form/QuickEntry'
import { beforeMonthNote, beforeMonthNoteShort } from '../monthNote'
import { monthLabel } from '../features/transaction-list/days'
import { useAccounts, useCalendar, useCards, useCategories } from '../queries'
import { useToday } from '../today'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { reducedFade, useReducedMotion } from '../ui/motion'
import { ScreenHeader } from './ScreenHeader'
import styles from './Calendario.module.css'

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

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

export function Calendario() {
  const today = useToday()
  const reduced = useReducedMotion()
  const short = useShortWindow()

  const [position, setPosition] = useState<Position>(() => rollOver(remembered ?? { month: monthOf(today), selected: today, today }, today))
  useEffect(() => setPosition((p) => rollOver(p, today)), [today])
  useEffect(() => {
    remembered = position
  }, [position])
  const { month, selected } = position
  const [openDay, setOpenDay] = useState<ISODate | null>(null)

  // Dados: a faixa das semanas mostradas (com o total de cada dia até hoje), contas, cartões e faturas.
  const days = useMemo(() => shownDays(month), [month])
  const weeks = days.length / 7
  const calendar = useCalendar(days[0], days[days.length - 1])
  const { data: accounts = [] } = useAccounts()
  const { data: cards = [] } = useCards()
  const { data: categories = [] } = useCategories()
  const invoices = useCardInvoices(cards)
  const term = useTerms()

  const cardsById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const context = useMemo<ItemContext>(() => {
    const all = new Map<number, InvoiceView>()
    for (const list of invoices.byCard.values()) for (const v of list) all.set(v.id, v)
    return { today, accounts: new Map(accounts.map((a) => [a.id, a])), cards: cardsById, invoices: all, term }
  }, [today, accounts, cardsById, invoices, term])

  const { byDay, totals } = useMemo(() => {
    const byDay = new Map<ISODate, CalendarItem[]>()
    const totals = new Map<ISODate, DayItem>()
    const add = (date: ISODate, item: CalendarItem) => byDay.set(date, [...(byDay.get(date) ?? []), item])
    for (const entry of calendar.data ?? []) {
      if (entry.type === 'dia') {
        totals.set(entry.date, entry)
        continue
      }
      add(entry.date, entry)
      // Conta fixa paga antes do dia: no dia da ocorrência, "paga em …" (o dinheiro está no total do dia do pagamento).
      const occurrence = entry.type === 'lancamento' && entry.tx.status === 'pago' ? entry.tx.recurrence?.date : undefined
      if (occurrence && occurrence !== entry.date && days.includes(occurrence)) {
        const copy = { ...entry, date: occurrence }
        if (paidEarly(copy)) add(occurrence, copy)
      }
    }
    return { byDay, totals }
  }, [calendar.data, days])

  const archived = useMemo(() => new Set(accounts.filter((a) => a.archived).map((a) => a.id)), [accounts])
  const summary = useMonthSummary(month, today, calendar.data, archived)
  const words = monthWords(month, today)
  const isCurrent = month === monthOf(today)

  const { actions, dialogs } = useDayActions({ cards, accounts, invoices, closePanel: () => setOpenDay(null) })

  // Teclado e foco: o dia escolhido é o único da grade no Tab; as setas o movem.
  const gridRef = useRef<HTMLDivElement>(null)
  const focusPending = useRef(false)
  const focusCell = (date: ISODate) => gridRef.current?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus()
  useEffect(() => {
    if (!focusPending.current) return
    focusPending.current = false
    focusCell(selected)
  }, [selected, month])

  const moveTo = useCallback(
    (date: ISODate, focus: boolean) => {
      // Já no dia (Home em hoje): só o foco; nada muda, e o pedido de foco não fica pendurado para depois.
      if (date === selected && monthOf(date) === month) {
        if (focus) focusCell(date)
        return
      }
      focusPending.current = focus
      setPosition((p) => ({ ...p, month: monthOf(date), selected: date }))
    },
    [selected, month]
  )

  function stepMonth(n: number): void {
    focusPending.current = false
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

  // Na primeira vez a tela inteira já entra com a transição do app; a grade só anima ao trocar de mês.
  const firstRender = useRef(true)
  useEffect(() => {
    firstRender.current = false
  }, [])
  const empty = calendar.isSuccess && !(calendar.data ?? []).some((e) => inMonth(e, month))

  return (
    <>
      {/* O mês vazio já convida a lançar nele: o "Lançar" do topo sai (um botão de lançar só). */}
      <ScreenHeader title="Calendário" subtitle={summary.next} launch={empty ? 'none' : 'primary'} />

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
          <Figure
            label="A pagar no mês"
            figure={summary.toPay}
            note={beforeMonthNote(summary.toPay.beforeCents, words, 'pagar')}
            short={beforeMonthNoteShort(summary.toPay.beforeCents, 'pagar')}
            onRetry={summary.retry}
          />
          <Figure
            label="A receber"
            figure={summary.toReceive}
            note={beforeMonthNote(summary.toReceive.beforeCents, words, 'receber')}
            short={beforeMonthNoteShort(summary.toReceive.beforeCents, 'receber')}
            onRetry={summary.retry}
          />
          {/* A receber menos a pagar: "Sobra no mês" ou, quando o que sai passa do que entra, "Falta no mês". */}
          <Figure
            label={summary.left.cents !== null && summary.left.cents < 0 ? 'Falta no mês' : 'Sobra no mês'}
            figure={summary.left.cents === null ? summary.left : { ...summary.left, cents: Math.abs(summary.left.cents) }}
            tone={summary.left.cents !== null && summary.left.cents < 0 ? 'negative' : undefined}
            note="a receber − a pagar"
            short="receber − pagar"
            onRetry={summary.retry}
          />
        </section>
      </div>

      <div className={styles.calendar} data-short={short || undefined} data-empty={empty || undefined}>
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
          {empty && (
            // O mês vazio: o estado vazio do app, numa faixa logo embaixo dos dias da semana (a grade continua).
            <div role="row" className={styles.emptyRow}>
              <div role="gridcell" aria-colspan={7}>
                <EmptyState
                  art="vazios/sem-lancamentos"
                  fallbackIcon={CalendarCheck}
                  title="Nada marcado neste mês"
                  text="Contas a pagar, contas fixas e faturas aparecem nos seus dias."
                  action={{ label: 'Lançar neste mês', icon: Plus, onClick: () => openQuickEntry({ date: isCurrent ? today : firstOfMonth(month) }) }}
                  variant="band"
                />
              </div>
            </div>
          )}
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
                    total={totals.get(date)}
                    context={context}
                    lines={short ? 2 : 3}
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
      </div>

      <DayPanel
        date={openDay}
        items={openDay ? (byDay.get(openDay) ?? []) : []}
        dayTotal={openDay ? totals.get(openDay) : undefined}
        context={context}
        cards={cards}
        accounts={accounts}
        categories={categories}
        invoices={invoices.byCard}
        actions={actions}
        onClose={() => setOpenDay(null)}
      />
      {dialogs}
    </>
  )
}

/**
 * Um número do resumo, com a parte de antes do mês quando há ("inclui R$ 99,90 vencido antes de dezembro");
 * enquanto carrega, o lugar fica guardado (sem pulo); se falhou, "Tentar de novo".
 */
function Figure(props: {
  label: string; figure: SummaryFigure; note: string | null; short: string | null; tone?: 'negative'; onRetry(): void
}) {
  const { label, figure, note, short, tone, onRetry } = props
  return (
    <div className={styles.figure}>
      <span className={styles.figureLabel}>{label}</span>
      {figure.failed ? (
        <button type="button" className={styles.retry} onClick={onRetry}>
          Não carregou · Tentar de novo
        </button>
      ) : figure.cents === null ? (
        <span className={styles.figurePending} aria-hidden>
          —
        </span>
      ) : (
        <span className={styles.figureValue} data-tone={tone}>
          {formatBRL(figure.cents)}
        </span>
      )}
      {/* A linha da nota fica sempre reservada: a grade não pula entre meses com e sem ela. */}
      {note ? (
        // Inteira onde cabe; curta ("inclui R$ 99,90 vencido") na barra estreita: as duas notas nunca se encostam.
        <span className={styles.figureNote}>
          <span className={styles.noteLong}>{note}</span>
          <span className={styles.noteShort}>{short}</span>
        </span>
      ) : (
        <span className={styles.figureNote} aria-hidden>
          {'\u00a0'}
        </span>
      )}
    </div>
  )
}
