import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { CreditCard, Info, Minus, Plus } from 'lucide-react'
import type { CardSummary } from '@shared/api'
import type { CardInput } from '@shared/types'
import type { ArtKey } from '@shared/art-manifest'
import { CARD_ART_KEYS, validateCard, type CardError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts } from '../../queries'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker, type PickerOption } from '../../ui/Picker'
import { useFocusFirstError } from '../../ui/focusFirstError'
import { useToast } from '../../ui/Toast'
import { accountOptions } from '../transaction-form/options'
import { cycleChange, cycleText, shortMonthText } from './cardText'
import styles from './CardForm.module.css'

const FIELD_MESSAGES: Record<CardError, string> = {
  nome: 'Dê um nome ao cartão (até 60 caracteres)',
  limite: 'Limite fora do permitido',
  fechamento: 'Escolha um dia de 1 a 31',
  vencimento: 'Escolha um dia de 1 a 31',
  conta: 'Escolha uma conta ativa',
  arte: 'Escolha uma das imagens'
}
const UNREADABLE = 'Valor inválido'
/** Arte mostrada quando o cartão não escolheu uma. */
export const DEFAULT_CARD_ART: ArtKey = 'contas/corrente'
/** A arte do cartão: a escolhida (uma de `contas/*`) ou a padrão. */
export const cardArt = (artKey: string | null): ArtKey =>
  artKey !== null && CARD_ART_KEYS.includes(artKey) ? (artKey as ArtKey) : DEFAULT_CARD_ART
const ART_LABELS: Record<string, string> = {
  'contas/corrente': 'Banco',
  'contas/poupanca': 'Cofrinho',
  'contas/dinheiro': 'Dinheiro',
  'contas/carteira': 'Carteira',
  'contas/investimento': 'Investimento'
}
/** "Sem conta padrão": a conta é escolhida na hora de pagar. */
const NO_ACCOUNT = 0

const isCardError = (code: string): code is CardError => code in FIELD_MESSAGES
/** Texto do campo de dia → número; qualquer coisa que não seja só algarismos vira NaN (o validador recusa). */
const dayValue = (text: string): number => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN)
const validDay = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 31

interface CardFormProps {
  /** Sem cartão: cria; com cartão: edita. */
  card?: CardSummary
  onClose(): void
}

export function CardForm({ card, onClose }: CardFormProps) {
  const toast = useToast()
  const today = useToday()
  const { data: accounts = [] } = useAccounts()
  const ids = {
    name: useId(), limit: useId(), closing: useId(), due: useId(), days: useId(), account: useId(), art: useId(), error: useId(),
    form: useId()
  }

  const [name, setName] = useState(card?.name ?? '')
  const [limit, setLimit] = useState<number | null>(card && card.limitCents > 0 ? card.limitCents : null)
  const [limitState, setLimitState] = useState<MoneyState>(card && card.limitCents > 0 ? 'ok' : 'vazio')
  const [closing, setClosing] = useState(card ? String(card.closingDay) : '')
  const [due, setDue] = useState(card ? String(card.dueDay) : '')
  const [payAccountId, setPayAccountId] = useState<number | null>(card?.payAccountId ?? null)
  const [artKey, setArtKey] = useState<string | null>(card?.artKey ?? null)
  const [errors, setErrors] = useState<Partial<Record<CardError, string>>>({})
  const [saving, setSaving] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const [attempt, setAttempt] = useState(0)
  useFocusFirstError(formRef, attempt)

  const closingDay = dayValue(closing)
  const dueDay = dayValue(due)
  const daysOk = validDay(closingDay) && validDay(dueDay)
  const change = card && daysOk ? cycleChange(card, card.current, closingDay, dueDay, today) : null

  const options: PickerOption<number>[] = [
    ...accountOptions(accounts, [card?.payAccountId]),
    { value: NO_ACCOUNT, label: 'Nenhuma: escolher ao pagar', icon: CreditCard }
  ]

  function clear(field: CardError): void {
    setErrors((current) => {
      if (!(field in current)) return current
      const { [field]: _removed, ...rest } = current
      return rest
    })
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const input: CardInput = {
      name: name.trim(),
      // Sem limite (campo vazio) é R$ 0,00: o cartão mostra "Limite não informado".
      limitCents: limit ?? 0,
      closingDay,
      dueDay,
      payAccountId,
      artKey
    }
    const local: Partial<Record<CardError, string>> = Object.fromEntries(
      validateCard(input, { accounts, stored: card })
        // Contas ainda não carregadas: quem confere a conta é o processo principal.
        .filter((code) => code !== 'conta' || accounts.length > 0)
        .map((code) => [code, FIELD_MESSAGES[code]])
    )
    // Texto que não se lê como valor nunca vira "sem limite".
    if (limitState === 'invalido') local.limite = UNREADABLE
    if (Object.keys(local).length > 0) {
      setErrors(local)
      setAttempt((n) => n + 1)
      return
    }
    setSaving(true)
    try {
      const result = await callApi(() => (card ? grao.cards.update(card.id, input) : grao.cards.create(input)))
      if (result.ok) {
        await invalidateAll()
        toast.show(card ? (change?.toast ?? 'Cartão atualizado') : 'Cartão criado')
        onClose()
        return
      }
      const known = (result.codes ?? []).filter(isCardError)
      if (known.length > 0) {
        setErrors(Object.fromEntries(known.map((code) => [code, FIELD_MESSAGES[code]])))
        setAttempt((n) => n + 1)
      } else toast.show(result.error)
    } finally {
      setSaving(false)
    }
  }

  const fieldError = (field: CardError, id?: string) =>
    errors[field] && (
      <p id={id} className={styles.error} role="alert" data-field-error>
        {errors[field]}
      </p>
    )

  const shortNote = daysOk ? shortMonthText(closingDay, dueDay) : null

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
          aria-invalid={errors.nome ? true : undefined}
          aria-describedby={errors.nome ? ids.error : undefined}
          onChange={(event) => {
            setName(event.target.value)
            clear('nome')
          }}
        />
        {fieldError('nome', ids.error)}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.limit}>
          Limite
        </label>
        <MoneyInput
          id={ids.limit}
          allowZero
          valueCents={limit}
          onChange={(value, state) => {
            setLimit(value)
            setLimitState(state)
            clear('limite')
          }}
        />
        {fieldError('limite') ?? <p className={styles.help}>Deixe em branco se não quiser acompanhar o limite.</p>}
      </div>

      <div className={styles.field}>
        <div className={styles.days}>
          <DayStepper
            id={ids.closing}
            label="Fecha no dia"
            value={closing}
            invalid={!!errors.fechamento}
            describedBy={ids.days}
            onChange={(text) => {
              setClosing(text)
              clear('fechamento')
            }}
          >
            {fieldError('fechamento')}
          </DayStepper>
          <DayStepper
            id={ids.due}
            label="Vence no dia"
            value={due}
            invalid={!!errors.vencimento}
            describedBy={ids.days}
            onChange={(text) => {
              setDue(text)
              clear('vencimento')
            }}
          >
            {fieldError('vencimento')}
          </DayStepper>
        </div>
        <div id={ids.days} className={styles.explain} aria-live="polite">
          {daysOk ? (
            <>
              <p>{cycleText(closingDay, dueDay)}</p>
              {shortNote && <p>{shortNote}</p>}
            </>
          ) : (
            <p>Escolha os dois dias para ver em que fatura cada compra entra.</p>
          )}
        </div>
        {change && (
          <p className={styles.change} role="note">
            <Info size={16} strokeWidth={1.75} aria-hidden />
            <span>{change.note}</span>
          </p>
        )}
      </div>

      <div className={styles.field}>
        <span className={styles.label} id={ids.account}>
          Conta que paga a fatura
        </span>
        <Picker
          options={options}
          value={payAccountId ?? (card ? NO_ACCOUNT : null)}
          placeholder="Escolha a conta"
          labelledBy={ids.account}
          invalid={!!errors.conta}
          onChange={(value) => {
            setPayAccountId(value === NO_ACCOUNT ? null : value)
            clear('conta')
          }}
        />
        {fieldError('conta')}
      </div>

      <div className={styles.field}>
        <span className={styles.label} id={ids.art}>
          Imagem
        </span>
        <div className={styles.arts} role="radiogroup" aria-labelledby={ids.art}>
          {CARD_ART_KEYS.map((key) => {
            const selected = (artKey ?? DEFAULT_CARD_ART) === key
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={ART_LABELS[key] ?? key}
                title={ART_LABELS[key]}
                className={styles.art}
                data-selected={selected || undefined}
                onClick={() => {
                  setArtKey(key)
                  clear('arte')
                }}
              >
                <Art name={key as ArtKey} size={44} fallbackIcon={CreditCard} label="" />
              </button>
            )
          })}
        </div>
        {fieldError('arte')}
      </div>

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={ids.form} disabled={saving}>
            {card ? 'Salvar' : 'Criar cartão'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

interface DayStepperProps {
  id: string
  label: string
  value: string
  invalid: boolean
  describedBy: string
  onChange(text: string): void
  children?: React.ReactNode
}

/** Dia de 1 a 31: digita, usa as setas do teclado ou os botões − e + (que dão a volta de 31 para 1). */
function DayStepper({ id, label, value, invalid, describedBy, onChange, children }: DayStepperProps) {
  function step(delta: number): void {
    const n = dayValue(value)
    if (!validDay(n)) onChange(String(delta > 0 ? 1 : 31))
    else onChange(String(((n - 1 + delta + 31) % 31) + 1))
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      step(event.key === 'ArrowUp' ? 1 : -1)
    }
  }

  return (
    <div className={styles.dayField}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <div className={styles.stepper} data-invalid={invalid || undefined}>
        <button type="button" tabIndex={-1} className={styles.stepButton} aria-label={`${label}: menos um`} onClick={() => step(-1)}>
          <Minus size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <input
          id={id}
          className={styles.dayInput}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          placeholder="–"
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onKeyDown={onKeyDown}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
        />
        <button type="button" tabIndex={-1} className={styles.stepButton} aria-label={`${label}: mais um`} onClick={() => step(1)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {children}
    </div>
  )
}
