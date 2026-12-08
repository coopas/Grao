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
 * A linha do total do dia na célula (uma só): o gasto; num dia em que os estornos passam das compras, os
 * estornos; sem gasto nenhum, o recebido. O total inteiro (gasto e recebido) fica no nome acessível e no painel.
 */
export function totalLineOf(total: DayItem | undefined): { kind: 'gasto' | 'estorno' | 'recebido'; cents: number } | null {
  if (!total) return null
  if (total.spentCents > 0) return { kind: 'gasto', cents: total.spentCents }
  if (total.spentCents < 0) return { kind: 'estorno', cents: -total.spentCents }
  if (total.receivedCents > 0) return { kind: 'recebido', cents: total.receivedCents }
  return null
}

/**
 * Como as linhas da célula se dividem: as marcas (o que pagar e o previsto) ganham as linhas primeiro; o total do
 * dia entra numa linha só se sobrar uma, e sai quando não sobra (o "+N" conta só as marcas que não couberam).
 */
export function cellLayout(marks: number, hasTotal: boolean, lines: number): { marks: number; total: boolean; roomy: boolean } {
  const shown = Math.min(marks, lines)
  const total = hasTotal && shown < lines
  return { marks: shown, total, roomy: isRoomy(shown, total ? 1 : 0, lines) }
}

/**
 * Cada marca cabe em duas linhas (o nome inteiro; na célula estreita, o nome numa linha e o valor na outra)?
 * Senão uma linha por marca: o nome com reticências (a fatura, só o valor, numa célula estreita).
 */
export function isRoomy(marks: number, totalLines: number, lines: number): boolean {
  return marks > 0 && marks * 2 + totalLines <= lines
}

/** 0: a pagar ou receber (pendente, fatura que ainda deve); 1: o resto (previstas, feitas). */
function payFirst(item: CalendarItem): number {
  if (item.type === 'lancamento') return item.tx.status === 'pendente' ? 0 : 1
  if (item.type === 'fatura') return item.state !== 'paga' && item.amountCents > 0 ? 0 : 1
  return 1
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
  // O que pagar (pendente, fatura que ainda deve) vem antes das previstas e do que já foi feito: com poucas
  // linhas, ele nunca fica atrás do "+N". A ordem da API vale dentro de cada grupo.
  const marks = items
    .filter((i) => i.type !== 'fechamento' && !inDayTotal(i))
    .map((i, n) => ({ item: i, text: describeItem(i, context), rank: payFirst(i), n }))
    .sort((a, b) => a.rank - b.rank || a.n - b.n)
  const line = totalLineOf(total)
  const hasTotal = total !== undefined && line !== null
  const layout = cellLayout(marks.length, hasTotal, lines)
  const shown = marks.slice(0, layout.marks)
  const more = marks.length - shown.length
  const roomy = layout.roomy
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
      {(shown.length > 0 || layout.total) && (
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
          {layout.total && line && total && (
            <li className={styles.total} title={dayTotalSentence(total)}>
              <Check className={styles.icon} size={10} strokeWidth={2.5} />
              {line.kind === 'estorno' && <span className={styles.label}>Estornos</span>}
              <span className={styles.amount} data-income={line.kind === 'gasto' ? undefined : true}>
                {markCents(line.cents, line.kind === 'gasto' ? '−' : '+')}
              </span>
            </li>
          )}
        </ul>
      )}
    </div>
  )
})
