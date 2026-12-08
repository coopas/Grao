import { useId, useMemo, useState, type FormEvent } from 'react'
import type { CardSummary } from '@shared/api'
import { isTxDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InvoiceView, Transaction } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker, type PickerOption } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { useToast } from '../../ui/Toast'
import { DateField } from '../transaction-form/DateField'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'
import { dayMonth } from '../../dateWords'
import { invoiceName, invoiceRole, payableInvoices } from './invoiceText'
import { excessWords } from './statement'
import styles from './PayInvoice.module.css'

type Field = 'conta' | 'valor' | 'data'

interface PayInvoiceProps {
  card: CardSummary
  invoices: InvoiceView[]
  /** Fatura a pagar; precisa ser uma das que se pagam (a fechada que deve ou a aberta). */
  invoiceId: number
  /** Troca entre as faturas que se pagam (o título do modal acompanha). */
  onInvoiceChange(id: number): void
  /** Pagamento gravado (e as listas relidas). */
  onDone(payment: Transaction): void
  onCancel(): void
}

/**
 * Conteúdo do modal "Pagar fatura": conta, valor (o que falta, ou qualquer outro: parcial ou a mais) e data
 * (até hoje). Antes de confirmar, uma linha diz o que sai de onde e quando. Enter confirma.
 */
export function PayInvoice({ card, invoices, invoiceId, onInvoiceChange, onDone, onCancel }: PayInvoiceProps) {
  const id = useId()
  const today = useToday()
  const toast = useToast()
  const { data: accounts = [] } = useAccounts()
  const openMonth = card.position.openMonth
  const payable = payableInvoices(invoices, openMonth)
  // Sem cair em outra: se esta deixou de se pagar, quem abriu o modal o fecha com um aviso.
  const invoice = payable.find((v) => v.id === invoiceId)
  const due = invoice ? invoice.dueCents : 0

  const active = useMemo(() => accounts.filter((a) => !a.archived), [accounts])
  const [accountId, setAccountId] = useState<number | null>(() => card.payAccountId)
  // A conta padrão do cartão só vale se estiver ativa (as contas podem chegar depois).
  const chosenAccount = active.find((a) => a.id === accountId) ?? null
  const [cents, setCents] = useState<number | null>(due > 0 ? due : null)
  const [amountState, setAmountState] = useState<MoneyState>(due > 0 ? 'ok' : 'vazio')
  const [date, setDate] = useState<ISODate>(today)
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const options = useMemo<PickerOption<number>[]>(
    () =>
      active.map((a) => ({
        value: a.id,
        label: a.name,
        art: ACCOUNT_TYPE_INFO[a.type].art,
        icon: ACCOUNT_TYPE_INFO[a.type].icon,
        hint: formatBRL(a.balanceCents)
      })),
    [active]
  )

  if (!invoice) return null
  const paidInvoiceId = invoice.id

  // O que vence agora no cartão: a fechada que deve mais a parte da aberta (nunca o saldo duas vezes).
  const dueNow = payable.reduce((n, v) => n + v.dueCents, 0)
  const role = invoiceRole(invoice, invoices, openMonth)
  const closedDue = payable.find((v) => v.id !== invoice.id && invoiceRole(v, invoices, openMonth) === 'fechada')
  const open = payable.find((v) => invoiceRole(v, invoices, openMonth) === 'aberta')
  const formId = `${id}-pagar`

  function clear(field: Field): void {
    setFormError(null)
    setErrors((current) => {
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  function chooseInvoice(value: string): void {
    const next = payable.find((v) => String(v.id) === value)
    if (!next) return
    const nextDue = next.dueCents
    setCents(nextDue > 0 ? nextDue : null)
    setAmountState(nextDue > 0 ? 'ok' : 'vazio')
    clear('valor')
    onInvoiceChange(next.id)
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const found: Partial<Record<Field, string>> = {}
    if (!chosenAccount) found.conta = 'Escolha a conta de onde sai o dinheiro'
    if (amountState === 'invalido') found.valor = 'Não deu para ler esse valor'
    else if (!cents || cents <= 0) found.valor = 'Informe quanto vai pagar'
    if (!isTxDate(date)) found.data = 'Data inválida'
    else if (date > today) found.data = 'O pagamento não pode ter data depois de hoje'
    if (Object.keys(found).length > 0 || !chosenAccount || !cents) return setErrors(found)

    setSaving(true)
    try {
      const result = await callApi(() =>
        grao.cards.pay({ cardId: card.id, invoiceId: paidInvoiceId, accountId: chosenAccount.id, amountCents: cents, date })
      )
      if (!result.ok) {
        const codes = result.codes ?? []
        const fieldErrors: Partial<Record<Field, string>> = {}
        if (codes.includes('conta')) fieldErrors.conta = 'Essa conta não está mais ativa; escolha outra'
        if (codes.includes('valor')) fieldErrors.valor = 'O valor precisa ser maior que zero'
        if (codes.includes('data')) fieldErrors.data = 'A data precisa ser até hoje'
        setErrors(fieldErrors)
        if (codes.includes('fatura') || codes.includes('cartao')) {
          setFormError('Esta fatura mudou enquanto você pagava. Feche e abra de novo para ver como ela está.')
          await invalidateAll()
        } else if (Object.keys(fieldErrors).length === 0) {
          toast.show(result.error)
        }
        return
      }
      // Fecha antes de reler: com a fatura paga, ela deixa de se pagar e o modal não deve avisar disso.
      onDone(result.value)
      await invalidateAll()
    } finally {
      setSaving(false)
    }
  }

  const after = chosenAccount && cents ? chosenAccount.balanceCents - cents : null
  const extra = cents ? cents - dueNow : 0
  // Pagando a fechada além do que ela deve: o excedente abate primeiro as compras da aberta (até hoje).
  const absorbed = role === 'fechada' && cents && open ? Math.min(cents, dueNow) - due : 0
  const openName = open ? invoiceName(open, today) : ''
  // A sobra além do que vence agora segue a regra das faturas: abate as parcelas das seguintes, e só o resto é crédito.
  // Com data antes de hoje, outros abatimentos podem vir antes dele na ordem das datas: a frase não promete para onde.
  const where = extra > 0 && date === today ? excessWords(extra, invoices, openMonth, today) : ''
  const overpay =
    absorbed > 0 && extra > 0
      ? `${formatBRL(absorbed)} abate também as compras da ${openName}, e sobra ${formatBRL(extra)}${where}.`
      : absorbed > 0
        ? `${formatBRL(absorbed)} abate também as compras da ${openName}.`
        : extra > 0
          ? `Vai sobrar ${formatBRL(extra)}${where}.`
          : null

  return (
    <form
      id={formId}
      className={styles.form}
      onSubmit={(e) => void submit(e)}
      // O botão de pagar fica no rodapé (fora do formulário): Enter num campo envia daqui.
      onKeyDown={(e) => {
        const target = e.target as HTMLElement
        if (e.key !== 'Enter' || target.tagName !== 'INPUT' || target.closest('[role="listbox"], [role="combobox"]')) return
        e.preventDefault()
        e.currentTarget.requestSubmit()
      }}
      noValidate
    >
      {payable.length > 1 && (
        <div className={styles.field}>
          <span className={styles.label}>Qual fatura</span>
          <Segmented
            label="Qual fatura"
            value={String(invoice.id)}
            onChange={chooseInvoice}
            options={payable.map((v) => ({
              value: String(v.id),
              label: `${invoiceName(v, today).replace(/^fatura de /, '').replace(/^./, (c) => c.toUpperCase())} · ${
                invoiceRole(v, invoices, openMonth) === 'aberta' ? 'aberta' : v.state === 'vencida' ? 'vencida' : 'fechada'
              }`
            }))}
          />
        </div>
      )}

      <div className={styles.field}>
        <div className={styles.labelRow}>
          <label className={styles.label} htmlFor={`${id}-valor`}>
            Valor
          </label>
          {due > 0 && (
            <button
              type="button"
              className={styles.chip}
              aria-pressed={cents === due}
              onClick={() => {
                setCents(due)
                setAmountState('ok')
                clear('valor')
              }}
            >
              Total · {formatBRL(due)}
            </button>
          )}
        </div>
        <MoneyInput
          id={`${id}-valor`}
          valueCents={cents}
          autoFocus
          onChange={(value, state) => {
            setCents(value)
            setAmountState(state)
            clear('valor')
          }}
        />
        {errors.valor && (
          <p className={styles.error} role="alert">
            {errors.valor}
          </p>
        )}
        {role === 'aberta' && closedDue && cents ? (
          <p className={styles.hint}>
            Primeiro quita os {formatBRL(closedDue.dueCents)} da {invoiceName(closedDue, today)}; o resto
            vai para esta.
          </p>
        ) : null}
        {overpay && <p className={styles.hint}>{overpay}</p>}
      </div>

      <div className={styles.field}>
        <span className={styles.label} id={`${id}-conta`}>
          De qual conta
        </span>
        <Picker
          labelledBy={`${id}-conta`}
          options={options}
          value={chosenAccount?.id ?? null}
          onChange={(v: number) => {
            setAccountId(v)
            clear('conta')
          }}
          placeholder="Escolha a conta"
          invalid={!!errors.conta}
        />
        {errors.conta && (
          <p className={styles.error} role="alert">
            {errors.conta}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-data`}>
          Data do pagamento
        </label>
        <DateField
          id={`${id}-data`}
          value={date}
          max={today}
          onChange={(value) => {
            setDate(value)
            clear('data')
          }}
          invalid={!!errors.data}
          describedBy={errors.data ? `${id}-data-erro` : undefined}
        />
        {errors.data && (
          <p id={`${id}-data-erro`} className={styles.error} role="alert">
            {errors.data}
          </p>
        )}
      </div>

      {chosenAccount && cents && cents > 0 && isTxDate(date) && date <= today ? (
        <p className={styles.summary}>
          Sai <strong className={styles.amount}>{formatBRL(cents)}</strong> de {chosenAccount.name} em {dayMonth(date)}. Não
          conta como gasto: as compras já contaram.
          {after !== null && after < 0 && (
            <>
              {' '}
              {chosenAccount.name} fica com <span className={styles.amount}>{formatBRL(after)}</span>.
            </>
          )}
        </p>
      ) : null}

      {formError && (
        <p className={styles.error} role="alert">
          {formError}
        </p>
      )}

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={saving}>
            Pagar
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}
