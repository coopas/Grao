import { useMemo, useState, type ReactNode } from 'react'
import type { Result } from '@shared/api'
import { localDate } from '@shared/dates'
import type { MonthKey } from '@shared/types'
import { monthsFrom } from '@core/invest'
import { callApi } from '../../api'
import { useFailureToast } from '../../feedback'
import { invalidateAll, useAccounts, useInvestOverview } from '../../queries'
import { Picker, type PickerOption } from '../../ui/Picker'
import { useToast } from '../../ui/Toast'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'
import { accountArt } from '../banks/bankArt'
import { useAvailableBanks } from '../banks/useBanks'
import styles from './Invest.module.css'

/** Um campo: rótulo (de um input com `id`, ou de um grupo), o controle, o erro e a ajuda. */
export function Field({ id, label, group, error, hint, children }: {
  id: string; label: string; group?: boolean; error?: string; hint?: ReactNode; children: ReactNode
}) {
  return (
    <div className={styles.field}>
      {group ? (
        <span id={id} className={styles.label}>
          {label}
        </span>
      ) : (
        <label htmlFor={id} className={styles.label}>
          {label}
        </label>
      )}
      {children}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {hint && <p className={styles.hint}>{hint}</p>}
    </div>
  )
}

/** Um campo de texto curto (percentual, nome, dias). */
export function TextInput({ id, value, onChange, unit, wide, invalid, ...rest }: {
  id: string; value: string; onChange(v: string): void; unit?: string; wide?: boolean; invalid?: boolean
  placeholder?: string; inputMode?: 'decimal' | 'numeric' | 'text'; maxLength?: number
}) {
  return (
    <span className={styles.inputRow}>
      <input
        id={id}
        className={styles.input}
        data-wide={wide || undefined}
        autoComplete="off"
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
      {unit && <span className={styles.unit}>{unit}</span>}
    </span>
  )
}

/** Grava, avisa e relê tudo. Devolve o valor, ou `null` se não gravou (a frase da recusa vai para o aviso). */
export function useSave() {
  const toast = useToast()
  const fail = useFailureToast()
  const [busy, setBusy] = useState(false)
  async function save<T>(fn: () => Promise<Result<T>>, done: string | ((value: T) => string)): Promise<{ value: T } | null> {
    setBusy(true)
    const result = await callApi(fn)
    setBusy(false)
    if (!result.ok) {
      await fail(result)
      return null
    }
    toast.show(typeof done === 'string' ? done : done(result.value))
    await invalidateAll()
    return { value: result.value }
  }
  return { save, busy }
}

/** As contas do dia a dia (ativas, sem as de dinheiro guardado), para a origem de um aporte e o destino de um resgate. */
export function useEverydayAccounts() {
  const { data: accounts } = useAccounts()
  const { data } = useInvestOverview()
  return useMemo(() => {
    const saved = new Set([...(data?.positions ?? []), ...(data?.closed ?? []), ...(data?.loose ?? [])].map((p) => p.accountId))
    return (accounts ?? []).filter((a) => !a.archived && !saved.has(a.id))
  }, [accounts, data])
}

export function AccountPicker({ accounts, value, onChange, labelledBy, invalid, placeholder = 'Escolha a conta' }: {
  accounts: { id: number; name: string; type: keyof typeof ACCOUNT_TYPE_INFO; bank?: string | null }[]
  value: number | null; onChange(id: number): void; labelledBy: string; invalid?: boolean; placeholder?: string
}) {
  const banks = useAvailableBanks()
  const options: PickerOption<number>[] = accounts.map((a) => ({
    value: a.id,
    label: a.name,
    art: accountArt(a as Parameters<typeof accountArt>[0], banks),
    icon: ACCOUNT_TYPE_INFO[a.type].icon
  }))
  return <Picker labelledBy={labelledBy} options={options} value={value} onChange={onChange} placeholder={placeholder} invalid={invalid} empty="Nenhuma conta para escolher" />
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })
/** "maio de 2027" */
export const monthName = (m: MonthKey): string => MONTH.format(localDate(`${m}-01`))

/** Um mês, de `from` em diante. */
export function MonthPicker({ from, value, onChange, labelledBy, label, count = 60 }: {
  from: MonthKey; value: MonthKey | null; onChange(m: MonthKey): void; labelledBy?: string; label?: string; count?: number
}) {
  const options = useMemo(() => monthsFrom(from, count).map((m) => ({ value: m, label: monthName(m) })), [from, count])
  return <Picker options={options} value={value} onChange={onChange} placeholder="Escolha o mês" labelledBy={labelledBy} label={label} searchable searchPlaceholder="Buscar mês" />
}
