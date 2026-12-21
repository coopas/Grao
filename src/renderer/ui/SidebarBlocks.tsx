import { useState, type Ref } from 'react'
import { CreditCard, Plus } from 'lucide-react'
import { formatBRL } from '@shared/money'
import { AccountForm } from '../features/account-form/AccountForm'
import { ACCOUNT_TYPE_INFO } from '../features/account-form/accountTypes'
import { cardArt } from '../features/card-form/cardArt'
import { cardsOwedToday, owedToday } from '../features/card-form/cardBalance'
import { openLancamentosWith } from '../features/transaction-list/preset'
import { closeCard, go, openCard } from '../nav'
import { useAccounts, useCards, useDashboard } from '../queries'
import { useToday } from '../today'
import { Art } from './Art'
import { Drawer } from './Drawer'
import { SHOW_ALL, type SidebarFit } from './sidebarFit'
import styles from './SidebarBlocks.module.css'
import { useAvailableBanks } from '../features/banks/useBanks'
import { accountArt } from '../features/banks/bankArt'

// Blocos do menu aberto (referência 1: painel denso, com listas e contadores). Os dados são os
// mesmos do resto do app (contas, cartões e painel do mês), então se atualizam depois de cada gravação.
// Quantas linhas cabem é o menu que decide (`useSidebarFit`): aqui só se mostra o que ele mandar.

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** Painel do mês corrente: o mesmo pedido que o Início faz em "Mês" (cache compartilhado). */
function useMonthDashboard() {
  const today = useToday()
  return useDashboard('mes', today)
}

/** Pendentes de todas as datas, para o contador de Lançamentos; 0 enquanto não chega. */
export function usePendingCount(): number {
  return useMonthDashboard().data?.pendingCount ?? 0
}

/** Quantas linhas "Suas contas" tem para mostrar (contas e cartões ativos) e se "Este mês" aparece. */
export function useSidebarCounts(): { accounts: number; cards: number; monthShown: boolean } {
  const { data: accounts } = useAccounts()
  const { data: cards } = useCards()
  const { data } = useMonthDashboard()
  const active = accounts?.filter((a) => !a.archived).length ?? 0
  return {
    // Sem conta ativa, o convite ocupa o lugar de uma linha.
    accounts: accounts && active === 0 ? 1 : active,
    cards: cards?.filter((c) => !c.archived).length ?? 0,
    monthShown: !!data && active > 0
  }
}

/**
 * Contas ativas com o saldo de hoje (cada linha abre Lançamentos filtrada pela conta) e, embaixo, os cartões
 * ativos com o devido de hoje (cada um abre o cartão). Só as linhas que `fit` manda; faltando alguma, o
 * cabeçalho do grupo leva "ver todas (N)" para a tela delas.
 */
export function AccountsBlock({ fit = SHOW_ALL }: { fit?: SidebarFit }) {
  const banks = useAvailableBanks()
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data: cards } = useCards()
  const [creating, setCreating] = useState(false)
  const active = accounts?.filter((a) => !a.archived) ?? []
  const activeCards = cards?.filter((c) => !c.archived) ?? []
  const shownCards = activeCards.slice(0, fit.cards)
  const showCards = shownCards.length > 0
  // Sem lugar para nenhuma linha de cartão: uma só, com o devido de hoje de todos (a mesma soma do Início).
  const owedAll = cardsOwedToday(activeCards)
  const openCards = () => {
    closeCard()
    go('cartoes')
  }

  return (
    <section className={styles.accounts} aria-label="Suas contas">
      <div className={styles.head}>
        <span className={styles.headLabel}>Suas contas</span>
        {fit.accountsMore && (
          <button type="button" className={styles.more} onClick={() => go('contas')}>
            ver todas ({active.length})
          </button>
        )}
        <button type="button" className={styles.add} aria-label="Nova conta" onClick={() => setCreating(true)}>
          <Plus size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      {accounts && active.length === 0 && (
        <button type="button" className={styles.invite} onClick={() => setCreating(true)}>
          Cadastre a primeira conta
        </button>
      )}

      {active.length > 0 && (
        <ul className={styles.list}>
          {active.slice(0, fit.accounts).map((account) => {
            const info = ACCOUNT_TYPE_INFO[account.type]
            return (
              <li key={account.id}>
                <button
                  type="button"
                  className={styles.account}
                  aria-label={`${account.name}, ${formatBRL(account.balanceCents)}. Ver lançamentos`}
                  onClick={() => openLancamentosWith({ month: today, filters: { accountId: account.id } })}
                >
                  <Art name={accountArt(account, banks)} size={24} fallbackIcon={info.icon} label="" className={styles.art} />
                  <span className={styles.name}>{account.name}</span>
                  <span className={styles.balance} data-negative={account.balanceCents < 0 || undefined}>
                    {formatBRL(account.balanceCents)}
                  </span>
                </button>
              </li>
            )
          })}
          {showCards && (
            <li className={styles.group}>
              <span>Cartões</span>
              {fit.cardsMore && (
                <button type="button" className={styles.more} onClick={openCards}>
                  ver todos ({activeCards.length})
                </button>
              )}
            </li>
          )}
          {fit.cardsLine && activeCards.length > 0 && (
            <li className={styles.group}>
              <button type="button" className={styles.cardsLine} onClick={openCards}>
                <span>Cartões</span>
                <span className={styles.cardsOwed} data-negative={owedAll > 0 || undefined}>
                  {formatBRL(owedAll)} devido hoje
                </span>
              </button>
            </li>
          )}
          {showCards &&
            shownCards.map((card) => {
              const owed = owedToday(card)
              return (
                <li key={`c${card.id}`}>
                  <button
                    type="button"
                    className={styles.account}
                    aria-label={`${card.name}, cartão, devido hoje ${formatBRL(owed)}. Ver cartão`}
                    onClick={() => openCard(card.id)}
                  >
                    <Art name={cardArt(card.artKey, banks)} size={24} fallbackIcon={CreditCard} label="" className={styles.art} />
                    <span className={styles.name}>{card.name}</span>
                    <span className={styles.balance} data-negative={owed > 0 || undefined}>
                      {formatBRL(-owed)}
                    </span>
                  </button>
                </li>
              )
            })}
        </ul>
      )}

      <Drawer open={creating} onClose={() => setCreating(false)} title="Nova conta">
        {creating && <AccountForm onClose={() => setCreating(false)} />}
      </Drawer>
    </section>
  )
}

/**
 * Entradas, saídas e o que sobrou (ou faltou) no mês corrente, e o que ainda falta pagar nele. `compact`
 * (menu baixo): só o que sobrou e o que falta pagar. Some sem contas.
 */
export function MonthCard({ compact = false, ref }: { compact?: boolean; ref?: Ref<HTMLElement> }) {
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data } = useMonthDashboard()
  if (!data || !accounts || accounts.every((a) => a.archived)) return null

  const net = data.incomeCents - data.expenseCents
  const month = MONTH_LONG.format(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 1))
  const toPay = (
    <dl className={styles.lines}>
      <div className={styles.line}>
        <dt>A pagar</dt>
        <dd>{formatBRL(data.monthToPayCents)}</dd>
      </div>
    </dl>
  )
  const netLabel = <span>{net < 0 ? 'Faltou' : 'Sobrou'}</span>

  if (compact) {
    // Duas linhas: "Este mês" com o que sobrou (ou faltou) ao lado, e o que falta pagar.
    return (
      <section ref={ref} className={styles.month} data-compact aria-label="Este mês">
        <div className={styles.monthHead}>
          <span className={styles.monthTitle}>Este mês</span>
          <span className={styles.compactNet} data-tone={net < 0 ? 'negative' : undefined}>
            {netLabel}
            <strong>{formatBRL(Math.abs(net))}</strong>
          </span>
        </div>
        {toPay}
      </section>
    )
  }
  return (
    <section ref={ref} className={styles.month} aria-label="Este mês">
      <div className={styles.monthHead}>
        <span className={styles.monthTitle}>Este mês</span>
        <span className={styles.monthName}>{month}</span>
      </div>
      <dl className={styles.lines}>
        <div className={styles.line}>
          <dt>Entradas</dt>
          <dd data-tone={data.incomeCents > 0 ? 'positive' : undefined}>{formatBRL(data.incomeCents, { sign: true })}</dd>
        </div>
        <div className={styles.line}>
          <dt>Saídas</dt>
          <dd data-tone={data.expenseCents > 0 ? 'negative' : undefined}>{formatBRL(-data.expenseCents)}</dd>
        </div>
      </dl>
      <p className={styles.net} data-tone={net < 0 ? 'negative' : undefined}>
        {netLabel}
        <strong>{formatBRL(Math.abs(net))}</strong>
      </p>
      {toPay}
    </section>
  )
}
