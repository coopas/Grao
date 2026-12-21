import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CreditCard } from 'lucide-react'
import type { CardSummary } from '@shared/api'
import { isTxDate, type ISODate } from '@shared/dates'
import type { InvoiceView, MonthKey, Transaction, TxKind } from '@shared/types'
import { grao } from '../../api'
import { useInvoices } from '../../queries'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { Picker, type PickerOption } from '../../ui/Picker'
import { cardArt } from '../card-form/cardArt'
import { dayMonth } from '../../dateWords'
import { invoiceName } from '../invoice/invoiceText'
import styles from './TransactionForm.module.css'
import { useAvailableBanks } from '../banks/useBanks'

interface WhereFieldProps {
  labelId: string
  kind: TxKind
  options: PickerOption<string>[]
  value: string | null
  onChange(value: string): void
  invalid: boolean
  describedBy?: string
  /** Mensagens de erro do campo (conta, cartão). */
  children?: ReactNode
  /** "Cartões" na dica da transferência: fecha o formulário e vai para a tela. Sem ele, a dica não aparece. */
  onGoCards?(): void
}

/** "Onde": a conta ou o cartão do lançamento (em transferência, a conta de origem). */
export function WhereField({ labelId, kind, options, value, onChange, invalid, describedBy, children, onGoCards }: WhereFieldProps) {
  const transfer = kind === 'transferencia'
  return (
    <div className={styles.field} data-field>
      <span className={styles.label} id={labelId}>
        {transfer ? 'De qual conta' : 'Onde'}
      </span>
      <Picker
        labelledBy={labelId}
        options={options}
        value={value}
        onChange={onChange}
        placeholder={transfer ? 'Escolha a conta' : 'Escolha a conta ou o cartão'}
        invalid={invalid}
        describedBy={describedBy}
      />
      {children}
      {transfer && onGoCards && (
        <p className={styles.hint}>
          Pagar a fatura de um cartão é na tela{' '}
          <button type="button" className={styles.link} onClick={onGoCards}>
            Cartões
          </button>
          .
        </p>
      )}
    </div>
  )
}

/** As três faturas possíveis para uma compra nessa data (anterior, a da regra e a seguinte). */
export function useInvoiceChoices(cardId: number | null, date: ISODate) {
  return useQuery({
    queryKey: ['cards', 'choices', cardId, date],
    queryFn: async () => {
      const result = await grao.cards.choices(cardId as number, date)
      if (!result.ok) throw new Error(result.error)
      return result.value
    },
    enabled: cardId !== null && isTxDate(date)
  })
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
const monthWord = (d: ISODate) => {
  const text = MONTH.format(new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, 1))
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** O que entra na fatura: uma compra, um estorno ou a cobrança de uma conta fixa. */
export type InvoiceNoun = 'compra' | 'estorno' | 'cobrança'

/** O que dizer de uma fatura já fechada ou paga (a compra, o estorno ou a cobrança entra nela assim mesmo). */
export function stateNote(view: InvoiceView | undefined, closingDate: ISODate, today: ISODate, noun: InvoiceNoun): string | null {
  if (view?.state === 'paga') {
    return noun === 'estorno'
      ? 'Essa fatura já foi paga: este estorno abate a fatura assim mesmo.'
      : `Essa fatura já foi paga: com esta ${noun}, ela volta a ter o que pagar.`
  }
  if (today >= closingDate) {
    return noun === 'estorno' ? 'Essa fatura já fechou: este estorno abate a fatura assim mesmo.' : 'Essa fatura já fechou: o total dela muda.'
  }
  return null
}

interface InvoiceLineProps {
  card: CardSummary
  kind: TxKind
  date: ISODate
  /** Fatura escolhida à mão (anterior ou seguinte); `null` = a da regra (ou, na edição, a em que já está). */
  chosen: MonthKey | null
  onChoose(month: MonthKey): void
  /** Compra gravada que continua no mesmo cartão: sem mudar a data, ela fica na fatura em que está. */
  stored?: Transaction
  /** Edição com valor ou tipo mudados: só então o aviso de fatura fechada ou paga vale para a fatura em que já está. */
  changed?: boolean
  /** Parcela em edição: a fatura não muda por aqui (sem "mudar"). */
  locked: boolean
  errorId?: string
  /** Mensagem de erro da fatura. */
  children?: ReactNode
}

/**
 * "Entra na fatura de janeiro · vence em 15 de janeiro", de `cards.choices` (relida quando a data ou o
 * cartão mudam), com "mudar" para a anterior ou a seguinte.
 */
export function InvoiceLine({ card, kind, date, chosen, onChoose, stored, changed = false, locked, errorId, children }: InvoiceLineProps) {
  const today = useToday()
  const [open, setOpen] = useState(false)
  const choices = useInvoiceChoices(locked ? null : card.id, date)
  const { data: invoices } = useInvoices(card.id)

  const keep = stored && stored.cardId === card.id && (locked || (stored.date === date && chosen === null))
  const storedInvoice = keep ? invoices?.find((v) => v.id === stored.invoiceId) : undefined
  const month = chosen ?? choices.data?.rule
  const option = choices.data?.options.find((o) => o.closeMonth === month)
  const shown = keep ? storedInvoice : option
  if (!shown) {
    return keep || choices.isError ? null : <p className={styles.invoice} aria-live="polite">&nbsp;</p>
  }

  const view = invoices?.find((v) => v.closeMonth === shown.closeMonth)
  const name = invoiceName(shown, today)
  const verb = keep ? 'Está na' : kind === 'receita' ? 'Estorno ou crédito: abate a' : 'Entra na'
  const note = keep && !changed ? null : stateNote(view, shown.closingDate, today, kind === 'receita' ? 'estorno' : 'compra')
  const currentMonth = keep ? storedInvoice?.closeMonth : month

  return (
    <div className={styles.invoiceBox} data-field>
      <p className={styles.invoice} aria-live="polite">
        <span>
          {verb} {name} · vence em {dayMonth(shown.dueDate)}
        </span>
        {!locked && choices.data && (
          <button
            type="button"
            className={styles.link}
            aria-expanded={open}
            aria-describedby={errorId}
            onClick={() => setOpen(!open)}
          >
            mudar
          </button>
        )}
      </p>
      {note && <p className={styles.hint}>{note}</p>}
      {open && choices.data && (
        <div className={styles.choices} role="radiogroup" aria-label="Fatura da compra">
          {choices.data.options.map((o) => {
            const selected = o.closeMonth === currentMonth
            return (
              <button
                key={o.closeMonth}
                type="button"
                role="radio"
                aria-checked={selected}
                className={styles.chip}
                onClick={() => {
                  onChoose(o.closeMonth)
                  setOpen(false)
                }}
              >
                {monthWord(o.dueDate)}
              </button>
            )
          })}
        </div>
      )}
      {children}
    </div>
  )
}

/** Parcela em edição: o cartão e o número da parcela, sem como trocar. */
export function LockedCard({ card, n, children }: { card: CardSummary | undefined; n: { number: number; count: number }; children?: ReactNode }) {
  const banks = useAvailableBanks()
  return (
    <div className={styles.field} data-field>
      <span className={styles.label}>Onde</span>
      <div className={styles.locked}>
        <Art name={cardArt(card?.artKey ?? null, banks)} size={28} fallbackIcon={CreditCard} label="" />
        <span className={styles.lockedName}>{card?.name ?? 'Cartão'}</span>
        <span className={styles.lockedCount}>
          Parcela {n.number} de {n.count}
        </span>
      </div>
      {children}
      <p className={styles.hint}>O cartão e as parcelas não mudam aqui. Uma data nova vale só para esta parcela.</p>
    </div>
  )
}
