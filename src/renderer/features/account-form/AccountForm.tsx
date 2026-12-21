import { useId, useRef, useState, type FormEvent } from 'react'
import type { AccountType, Account } from '@shared/types'
import type { AccountInput } from '@shared/api'
import { validateAccount, type AccountError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { invalidateAll, useGoals } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { useFocusFirstError } from '../../ui/focusFirstError'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { ACCOUNT_TYPE_INFO, ACCOUNT_TYPE_ORDER } from './accountTypes'
import { BankPicker } from '../banks/BankPicker'
import { findBank } from '@shared/banks'
import styles from './AccountForm.module.css'

const FIELD_MESSAGES: Record<AccountError, string> = {
  nome: 'Dê um nome à conta (até 60 caracteres)',
  tipo: 'Escolha um tipo',
  saldo: 'Saldo fora do limite',
  banco: 'Esse banco não está na lista'
}
const UNREADABLE = 'Valor inválido'

const isAccountError = (code: string): code is AccountError => code in FIELD_MESSAGES

interface AccountFormProps {
  /** Sem conta: cria; com conta: edita. */
  account?: Account
  onClose(): void
}

export function AccountForm({ account, onClose }: AccountFormProps) {
  const toast = useToast()
  const ids = { name: useId(), balance: useId(), nameError: useId(), form: useId(), bank: useId() }
  const stored = account?.initialBalanceCents ?? 0

  const [name, setName] = useState(account?.name ?? '')
  const [type, setType] = useState<AccountType | null>(account?.type ?? null)
  const [bank, setBank] = useState<string | null>(account?.bank ?? null)
  const [cents, setCents] = useState<number | null>(stored === 0 ? null : Math.abs(stored))
  const [negative, setNegative] = useState(stored < 0)
  const [amountState, setAmountState] = useState<MoneyState>(stored === 0 ? 'vazio' : 'ok')
  const [errors, setErrors] = useState<Partial<Record<AccountError, string>>>({})
  const [saving, setSaving] = useState(false)
  // Dinheiro guardado: fica no plano da conta (`goals`), gravado depois da conta.
  const plans = useGoals()
  const storedSaved = !!(account && plans.data?.find((p) => p.accountId === account.id)?.saved)
  const [savedChoice, setSavedChoice] = useState<boolean | null>(null)
  const saved = savedChoice ?? storedSaved
  const formRef = useRef<HTMLFormElement>(null)
  const [attempt, setAttempt] = useState(0)
  useFocusFirstError(formRef, attempt)

  function clear(field: AccountError): void {
    setErrors((current) => {
      if (!(field in current)) return current
      const { [field]: _removed, ...rest } = current
      return rest
    })
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    // Texto que não se lê como valor nunca vira R$ 0,00: o saldo de todas as contas mudaria.
    const amount = cents ?? 0
    const input = {
      name: name.trim(),
      type: type as AccountType,
      initialBalanceCents: negative && amount > 0 ? -amount : amount,
      // Só quando o banco mudou (`null` limpa; ausente não mexe): um banco gravado que saiu da lista não é reenviado
      // ao editar o resto da conta.
      ...(bank !== (account?.bank ?? null) ? { bank } : {})
    } satisfies AccountInput
    const local: Partial<Record<AccountError, string>> = Object.fromEntries(
      validateAccount({ ...input, type: type ?? '' }).map((code) => [code, FIELD_MESSAGES[code]])
    )
    if (amountState === 'invalido') local.saldo = UNREADABLE
    if (Object.keys(local).length > 0) {
      setErrors(local)
      setAttempt((n) => n + 1)
      return
    }
    setSaving(true)
    try {
      const result = await callApi(() => (account ? grao.accounts.update(account.id, input) : grao.accounts.create(input)))
      if (result.ok) {
        if (saved !== storedSaved) {
          const marked = await callApi(() => grao.goals.set(result.value.id, { saved }))
          if (!marked.ok) toast.show(marked.error)
        }
        await invalidateAll()
        toast.show(account ? 'Conta atualizada' : 'Conta criada')
        onClose()
        return
      }
      const known = (result.codes ?? []).filter(isAccountError)
      if (known.length > 0) {
        setErrors(Object.fromEntries(known.map((code) => [code, FIELD_MESSAGES[code]])))
        setAttempt((n) => n + 1)
      } else toast.show(result.error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form ref={formRef} id={ids.form} className={styles.form} onSubmit={submit} noValidate>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.name}>
          Nome
        </label>
        <input
          id={ids.name}
          className={styles.text}
          type="text"
          autoComplete="off"
          autoFocus
          placeholder="Ex.: Nubank"
          value={name}
          aria-invalid={errors['nome'] ? true : undefined}
          aria-describedby={errors['nome'] ? ids.nameError : undefined}
          onChange={(event) => {
            setName(event.target.value)
            clear('nome')
          }}
        />
        {errors['nome'] && (
          <p id={ids.nameError} className={styles.error} role="alert" data-field-error>
            {errors['nome']}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <span className={styles.label} id={`${ids.name}-type`}>
          Tipo
        </span>
        <div className={styles.types} role="radiogroup" aria-labelledby={`${ids.name}-type`}>
          {ACCOUNT_TYPE_ORDER.map((value) => {
            const info = ACCOUNT_TYPE_INFO[value]
            const selected = type === value
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={styles.type}
                data-selected={selected || undefined}
                onClick={() => {
                  setType(value)
                  clear('tipo')
                }}
              >
                <Art name={info.art} size={44} fallbackIcon={info.icon} label="" />
                <span>{info.label}</span>
              </button>
            )
          })}
        </div>
        {errors['tipo'] && (
          <p className={styles.error} role="alert" data-field-error>
            {errors['tipo']}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <span className={styles.label} id={ids.bank}>
          Banco (opcional)
        </span>
        <BankPicker
          value={bank}
          labelledBy={ids.bank}
          onChange={(id) => {
            setBank(id)
            clear('banco')
            // Conta nova sem nome: o nome do banco. Um nome já digitado fica.
            if (!account && id && name.trim() === '') setName(findBank(id)?.name ?? '')
          }}
        />
        {errors['banco'] && (
          <p className={styles.error} role="alert" data-field-error>
            {errors['banco']}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.balance}>
          Saldo inicial
        </label>
        <MoneyInput
          id={ids.balance}
          allowZero
          valueCents={cents}
          onChange={(value, state) => {
            setCents(value)
            setAmountState(state)
            clear('saldo')
          }}
        />
        <button
          type="button"
          role="switch"
          aria-checked={negative}
          className={styles.switch}
          onClick={() => {
            setNegative(!negative)
            clear('saldo')
          }}
        >
          <span className={styles.track} aria-hidden>
            <span className={styles.thumb} />
          </span>
          Saldo negativo
        </button>
        {errors['saldo'] && (
          <p className={styles.error} role="alert" data-field-error>
            {errors['saldo']}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <Switch checked={saved} onChange={setSavedChoice}>
          Dinheiro guardado (caixinha)
        </Switch>
        <p className={styles.hint}>
          O saldo dela fica fora do saldo total, do previsto e das entradas e saídas: o Início mostra o seu dinheiro do dia a
          dia e o guardado à parte. Guardar e retirar continuam sendo transferências.
        </p>
      </div>

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={ids.form} disabled={saving}>
            {account ? 'Salvar' : 'Criar conta'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}
