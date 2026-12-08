import { useEffect, useRef, type KeyboardEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ISODate } from '@shared/dates'
import type { InvoiceView, MonthKey } from '@shared/types'
import { dueMonthAbbr, invoiceRole, invoiceTitle } from './invoiceText'
import { invoiceStatement } from './statement'
import { stateLabel } from './state'
import styles from './InvoiceView.module.css'

interface StripProps {
  invoices: InvoiceView[]
  selectedId: number
  openMonth: MonthKey
  today: ISODate
  onSelect(id: number): void
}

/** Palavrinha sob o mês, só nas que importam: a pagar, vencida e aberta. */
function markOf(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey): string | null {
  const role = invoiceRole(inv, all, openMonth)
  if (role === 'aberta') return 'aberta'
  if (role === 'fechada' && inv.dueCents > 0) return inv.state === 'vencida' ? 'vencida' : 'pagar'
  return null
}

/** Anterior, a faixa compacta dos meses (pelo vencimento) e a seguinte. Setas do teclado andam na faixa. */
export function InvoiceStrip({ invoices, selectedId, openMonth, today, onSelect }: StripProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const index = invoices.findIndex((v) => v.id === selectedId)

  // A escolhida sempre à vista na faixa.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')
    el?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [selectedId])

  const step = (n: number) => {
    const next = invoices[index + n]
    if (!next) return
    onSelect(next.id)
    // Com o teclado na faixa, o foco acompanha a escolhida.
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus())
  }

  function onKeyDown(event: KeyboardEvent): void {
    const n = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!n) return
    event.preventDefault()
    step(n)
  }

  return (
    <nav className={styles.strip} aria-label="Faturas do cartão">
      <button type="button" className={styles.step} aria-label="Fatura anterior" disabled={index <= 0} onClick={() => step(-1)}>
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
      </button>
      <div className={styles.months} ref={listRef} onKeyDown={onKeyDown}>
        {invoices.map((v, k) => {
          const role = invoiceRole(v, invoices, openMonth)
          const state = stateLabel(v, invoiceStatement(v, invoices, openMonth, today))
          const year = v.dueDate.slice(0, 4)
          const showYear = year !== today.slice(0, 4) && (k === 0 || invoices[k - 1].dueDate.slice(0, 4) !== year)
          const mark = markOf(v, invoices, openMonth)
          return (
            <button
              key={v.id}
              type="button"
              className={styles.month}
              data-id={v.id}
              aria-current={v.id === selectedId ? 'true' : undefined}
              aria-label={`${invoiceTitle(v, today)}, ${state.text.toLowerCase()}`}
              data-role={role}
              onClick={() => onSelect(v.id)}
            >
              <span className={styles.monthName}>
                {dueMonthAbbr(v)}
                {showYear && <small> {year}</small>}
              </span>
              <span className={styles.mark} data-mark={mark ?? undefined} aria-hidden>
                {mark ?? ' '}
              </span>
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
