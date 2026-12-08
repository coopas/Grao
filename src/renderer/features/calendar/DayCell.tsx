import { memo, useSyncExternalStore } from 'react'
import { Check, CreditCard, Lock } from 'lucide-react'
import type { CalendarItem, DayItem } from '@shared/api'
import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import { dayWords } from './DayPanel'
import { dayTotalSentence, describeItem, inDayTotal, type ItemContext } from './items'
import styles from './DayCell.module.css'

/** Frases no nome acessível do dia; o resto vira "e mais N". */
const SENTENCES_MAX = 3

const SHORT_QUERY = '(max-height: 720px)'

/**
 * Janela baixa (680): semanas mais baixas, com duas linhas por dia em vez de três, para o mês inteiro caber
 * sem rolar. Sem `matchMedia` (testes), janela alta.
 */
export function useShortWindow(): boolean {
  return useSyncExternalStore(
    (l) => {
      const mq = typeof window.matchMedia === 'function' ? window.matchMedia(SHORT_QUERY) : null
      mq?.addEventListener('change', l)
      return () => mq?.removeEventListener('change', l)
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(SHORT_QUERY).matches : false)
  )
}

/** Valor curto da marca: sem "R$" (o nome acessível e o painel têm o valor inteiro). */
const markCents = (cents: number, sign: '' | '+' | '−') => `${sign}${formatBRL(cents).replace(/^R\$\s/, '')}`

/**
 * Linhas do total do dia: o gasto numa, o recebido embaixo (nunca lado a lado: numa célula estreita um deles
 * ficaria cortado na borda).
 */
export function totalLinesOf(total: DayItem | undefined): number {
  if (!total) return 0
  return (total.spentCents > 0 ? 1 : 0) + (total.receivedCents > 0 ? 1 : 0)
}

/**
 * Cada marca cabe em duas linhas (o nome inteiro; na célula estreita, o nome numa linha e o valor na outra)?
 * Senão uma linha por marca: o nome com reticências (a fatura, só o valor, numa célula estreita).
 */
export function isRoomy(marks: number, totalLines: number, lines: number): boolean {
  return marks > 0 && marks * 2 + totalLines <= lines
}

interface DayCellProps {
  date: ISODate
  outside: boolean
  today: ISODate
  selected: boolean
  focusable: boolean
  items: CalendarItem[] | undefined
  total: DayItem | undefined
  context: ItemContext
  /** Linhas para marcas e o total do dia (3; 2 em janela baixa). */
  lines: number
  onOpen(date: ISODate): void
}

/**
 * Um dia da grade: o número (hoje cheio de ciano), "fecha" com o cadeado quando uma fatura fecha nele, as
 * marcas do que pagar e do que está previsto (a fatura a pagar num fundo ciano suave), o total do que
 * aconteceu no dia (em cinza, com o visto) e "+N" quando não cabe tudo.
 */
export const DayCell = memo(function DayCell({ date, outside, today, selected, focusable, items = [], total, context, lines, onOpen }: DayCellProps) {
  const closings = items.filter((i) => i.type === 'fechamento').map((i) => describeItem(i, context))
  const marks = items.filter((i) => i.type !== 'fechamento' && !inDayTotal(i)).map((i) => ({ item: i, text: describeItem(i, context) }))
  const hasTotal = total !== undefined && (total.spentCents > 0 || total.receivedCents > 0)
  const totalLines = totalLinesOf(total)
  const room = Math.max(0, lines - totalLines)
  const shown = marks.slice(0, room)
  const more = marks.length - shown.length
  const roomy = isRoomy(shown.length, totalLines, lines)
  const isToday = date === today

  const sentences = [...marks.map((m) => m.text.sentence), ...(hasTotal ? [dayTotalSentence(total)] : []), ...closings.map((c) => c.sentence)]
  const label =
    `${dayWords(date, today)}${isToday ? ', hoje' : ''}` +
    (sentences.length > 0
      ? `, ${sentences.length} ${sentences.length === 1 ? 'item' : 'itens'}: ${sentences.slice(0, SENTENCES_MAX).join('; ')}${
          sentences.length > SENTENCES_MAX ? `; e mais ${sentences.length - SENTENCES_MAX}` : ''
        }`
      : '')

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
      <div className={styles.head}>
        <span className={styles.number}>{Number(date.slice(8, 10))}</span>
        {closings.length > 0 && (
          <span className={styles.closing} title={closings.map((c) => c.sentence).join('\n')} aria-hidden>
            <Lock size={10} strokeWidth={2.25} />
            <span className={styles.closingWord}>fecha</span>
          </span>
        )}
        {more > 0 && (
          <span className={styles.more} aria-hidden>
            +{more}
          </span>
        )}
      </div>
      {(shown.length > 0 || hasTotal) && (
        <ul className={styles.marks} data-wrap={roomy || undefined} aria-hidden>
          {shown.map(({ item, text }) => {
            const amount = text.cents !== null && text.cents !== 0
            return (
              <li key={text.key} className={styles.mark} data-tone={text.tone} data-kind={item.type} data-amount={amount || undefined} title={text.sentence}>
                {item.type === 'fatura' ? (
                  <CreditCard className={styles.icon} size={11} strokeWidth={2} />
                ) : text.tone === 'feito' ? (
                  <Check className={styles.icon} size={10} strokeWidth={2.5} />
                ) : (
                  <span className={styles.dot} />
                )}
                <span className={styles.label}>{text.short}</span>
                {amount && <span className={styles.amount}>{markCents(text.cents as number, text.income ? '+' : '')}</span>}
              </li>
            )
          })}
          {hasTotal && total.spentCents > 0 && (
            <li className={styles.total} title={dayTotalSentence(total)}>
              <Check className={styles.icon} size={10} strokeWidth={2.5} />
              <span className={styles.amount}>{markCents(total.spentCents, '−')}</span>
            </li>
          )}
          {hasTotal && total.receivedCents > 0 && (
            <li className={styles.total} title={dayTotalSentence(total)}>
              <Check className={styles.icon} size={10} strokeWidth={2.5} />
              <span className={styles.amount} data-income>
                {markCents(total.receivedCents, '+')}
              </span>
            </li>
          )}
        </ul>
      )}
    </div>
  )
})
