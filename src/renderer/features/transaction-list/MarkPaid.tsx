import { useId, useMemo, useState, type FormEvent } from 'react'
import { formatBRL } from '@shared/money'
import { isTxDate, type ISODate } from '@shared/dates'
import type { Account, TxKind } from '@shared/types'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { Picker } from '../../ui/Picker'
import { DateField } from '../transaction-form/DateField'
import { accountOptions } from '../transaction-form/options'
import styles from './MarkPaid.module.css'
import { useAvailableBanks } from '../banks/useBanks'

export interface Payment {
  date: ISODate
  accountId: number
}

/** Data sugerida: hoje, se a pendente for para depois; senão a data que ela já tinha (conta vencida). */
export function paymentDate(stored: ISODate, today: ISODate): ISODate {
  return stored > today ? today : stored
}

/**
 * O mínimo para mostrar e sugerir o pagamento: um lançamento pendente, ou uma ocorrência prevista de conta
 * fixa paga antes do dia (calendário).
 */
export interface PayableItem {
  kind: TxKind
  date: ISODate
  amountCents: number
  accountId: number | null
  destAccountId: number | null
  description: string
}

interface MarkPaidProps {
  tx: PayableItem
  accounts: Account[]
  busy?: boolean
  onConfirm(payment: Payment): void
  onCancel(): void
}

/** Conteúdo do modal "Marcar como pago": pede a data e a conta do pagamento. Enter confirma. */
export function MarkPaid({ tx, accounts, busy = false, onConfirm, onCancel }: MarkPaidProps) {
  const id = useId()
  const today = useToday()
  const [date, setDate] = useState<ISODate>(() => paymentDate(tx.date, today))
  const [accountId, setAccountId] = useState<number | null>(tx.accountId)
  const [dateError, setDateError] = useState(false)

  // Ativas, mais a arquivada que o lançamento já usa. Numa transferência, a origem não pode ser o destino.
  const banks = useAvailableBanks()
  const options = useMemo(
    () => accountOptions(accounts, [tx.accountId], banks).filter((o) => o.value !== tx.destAccountId),
    [accounts, tx, banks]
  )

  function submit(event: FormEvent): void {
    event.preventDefault()
    if (busy) return
    if (!isTxDate(date)) return setDateError(true)
    // Só pendente ou prevista em conta chega aqui: sempre de conta.
    if (accountId === null) return
    onConfirm({ date, accountId })
  }

  const what = tx.description || (tx.kind === 'transferencia' ? 'Transferência' : 'Lançamento')

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <p className={styles.text}>
        {what} · <span className={styles.amount}>{formatBRL(tx.amountCents)}</span>
      </p>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-data`}>
          Data do pagamento
        </label>
        <DateField
          id={`${id}-data`}
          value={date}
          onChange={(value) => {
            setDate(value)
            setDateError(false)
          }}
          invalid={dateError}
          describedBy={dateError ? `${id}-data-erro` : undefined}
        />
        {dateError && (
          <p id={`${id}-data-erro`} className={styles.error} role="alert">
            Data inválida
          </p>
        )}
      </div>
      <div className={styles.field}>
        <span className={styles.label} id={`${id}-conta`}>
          {tx.kind === 'transferencia' ? 'De qual conta' : 'Conta'}
        </span>
        <Picker
          labelledBy={`${id}-conta`}
          options={options}
          value={accountId}
          onChange={(v: number) => setAccountId(v)}
          placeholder="Escolha a conta"
        />
      </div>
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={busy} autoFocus>
          Confirmar
        </Button>
      </div>
    </form>
  )
}
