import { useState } from 'react'
import { Plus } from 'lucide-react'
import { formatBRL } from '@shared/money'
import { AccountForm } from '../features/account-form/AccountForm'
import { ACCOUNT_TYPE_INFO } from '../features/account-form/accountTypes'
import { openLancamentosWith } from '../features/transaction-list/preset'
import { useAccounts, useDashboard } from '../queries'
import { useToday } from '../today'
import { Art } from './Art'
import { Drawer } from './Drawer'
import styles from './SidebarBlocks.module.css'

// Blocos do menu aberto (referência 1: painel denso, com listas e contadores). Os dados são os
// mesmos do resto do app (contas e painel do mês), então se atualizam depois de cada gravação.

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

/** Contas ativas com o saldo de hoje; cada linha abre Lançamentos filtrada pela conta. */
export function AccountsBlock() {
  const today = useToday()
  const { data: accounts } = useAccounts()
  const [creating, setCreating] = useState(false)
  const active = accounts?.filter((a) => !a.archived) ?? []

  return (
    <section className={styles.accounts} aria-label="Suas contas">
      <div className={styles.head}>
        <span className={styles.headLabel}>Suas contas</span>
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
          {active.map((account) => {
            const info = ACCOUNT_TYPE_INFO[account.type]
            return (
              <li key={account.id}>
                <button
                  type="button"
                  className={styles.account}
                  aria-label={`${account.name}, ${formatBRL(account.balanceCents)}. Ver lançamentos`}
                  onClick={() => openLancamentosWith({ month: today, filters: { accountId: account.id } })}
                >
                  <Art name={info.art} size={24} fallbackIcon={info.icon} label="" className={styles.art} />
                  <span className={styles.name}>{account.name}</span>
                  <span className={styles.balance} data-negative={account.balanceCents < 0 || undefined}>
                    {formatBRL(account.balanceCents)}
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

/** Entradas, saídas e o que sobrou (ou faltou) no mês corrente. Some sem contas. */
export function MonthCard() {
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data } = useMonthDashboard()
  if (!data || !accounts || accounts.every((a) => a.archived)) return null

  const net = data.incomeCents - data.expenseCents
  const month = MONTH_LONG.format(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 1))
  return (
    <section className={styles.month} aria-label="Este mês">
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
        <span>{net < 0 ? 'Faltou' : 'Sobrou'}</span>
        <strong>{formatBRL(Math.abs(net))}</strong>
      </p>
    </section>
  )
}
