import { CreditCard } from 'lucide-react'
import type { CardSummary } from '@shared/api'
import { formatBRL } from '@shared/money'
import { dueText } from '../../dueText'
import { closeCard, go, openCard } from '../../nav'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { cardArt } from '../card-form/cardArt'
import { cardBalanceNotes, cardsOwedToday, owedToday, payableDue } from '../card-form/cardBalance'
import { invoiceTitle } from '../invoice/invoiceText'
import { HomeBlock, MoreLink, type BlockState } from './HomeBlock'
import styles from './Home.module.css'
import { useAvailableBanks } from '../banks/useBanks'

/** Quantos cartões o Início mostra; o resto fica em "Ver todos (N)". */
const SHOWN_MAX = 3

/**
 * "Cartões" no Início: por cartão ativo, o que ele deve hoje, a fatura a pagar com o vencimento, o limite
 * disponível e o que foi pago a mais ("Adiantado", "Crédito"). Cada um abre o cartão. A fatura aberta não é
 * conta a vencer: o devido dela já está no número do cartão. No máximo três, os que devem primeiro (na ordem
 * da lista); com mais, o atalho diz quantos são.
 */
export function CardsOwed({ cards, state, className }: { cards: CardSummary[]; state: BlockState; className?: string }) {
  const active = cards.filter((c) => !c.archived)
  const shown = [...active.filter((c) => owedToday(c) > 0), ...active.filter((c) => owedToday(c) === 0)].slice(0, SHOWN_MAX)
  return (
    <HomeBlock
      title="Cartões"
      hint={`${formatBRL(cardsOwedToday(active))} devido hoje`}
      className={className}
      state={state}
      action={
        <MoreLink
          onClick={() => {
            closeCard()
            go('cartoes')
          }}
        >
          {active.length > SHOWN_MAX ? `Ver todos (${active.length})` : 'Ver cartões'}
        </MoreLink>
      }
    >
      <ul className={styles.cardRows}>
        {shown.map((card) => (
          <CardRow key={card.id} card={card} />
        ))}
      </ul>
    </HomeBlock>
  )
}

function CardRow({ card }: { card: CardSummary }) {
  const banks = useAvailableBanks()
  const today = useToday()
  const owed = owedToday(card)
  const due = payableDue(card)
  const when = due ? dueText(due.dueDate, today) : null
  const { availableCents } = card.position
  const limit =
    availableCents === null
      ? 'Limite não informado'
      : availableCents < 0
        ? `Passou ${formatBRL(-availableCents)} do limite`
        : `Disponível ${formatBRL(availableCents)}`
  const notes = cardBalanceNotes(card)
  const lines = 2 + (due ? 1 : 0) + (notes.length > 0 ? 1 : 0)

  return (
    <li aria-label={`${card.name} · devido hoje ${formatBRL(owed)}`}>
      <button type="button" className={styles.cardRow} onClick={() => openCard(card.id)}>
        {/* A arte acompanha todas as linhas do cartão (nome, fatura, limite e o pago a mais, quando há). */}
        <span className={styles.cardArt} style={{ gridRow: `1 / span ${lines}` }}>
          <Art name={cardArt(card.artKey, banks)} size={36} fallbackIcon={CreditCard} label="" />
        </span>
        <span className={`${styles.rowTitle} ${styles.cardName}`}>{card.name}</span>
        <span className={styles.cardOwed} data-zero={owed === 0 || undefined}>
          {formatBRL(owed)}
        </span>
        {due && when && (
          <span className={styles.cardDue} data-overdue={when.overdue || undefined}>
            {invoiceTitle(due, today)} · {when.text} · {formatBRL(due.dueCents)}
          </span>
        )}
        <span className={styles.cardFacts}>{limit}</span>
        {notes.length > 0 && (
          <span className={styles.cardNotes}>{notes.map((note) => `${note.short} ${formatBRL(note.cents)}`).join(' · ')}</span>
        )}
      </button>
    </li>
  )
}
