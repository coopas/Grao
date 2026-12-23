import { useId, useState, type FormEvent } from 'react'
import { addMonths, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'
import { freeAfterContribution, requestId, shortDate } from '@core/invest'
import { grao } from '../../api'
import { useInvestOverview, useMyMonth } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DateInput } from '../../ui/DateInput'
import { DialogFooter } from '../../ui/DialogFooter'
import { Drawer } from '../../ui/Drawer'
import { MoneyInput } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { AccountPicker, Field, useEverydayAccounts, useSave } from './form'
import styles from './Invest.module.css'

export interface ContributePreset {
  accountId: number | null
  amountCents?: number
  sourceAccountId?: number | null
  /** Uma transferência já lançada, a ligar em vez de lançar outra. */
  transaction?: Transaction
}

function ContributeForm({ preset, onClose }: { preset: ContributePreset; onClose(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const everyday = useEverydayAccounts()
  const overview = useInvestOverview()
  const month = useMyMonth()
  const positions = overview.data?.positions ?? []
  const tx = preset.transaction
  const [request] = useState(requestId)
  const [accountId, setAccountId] = useState<number | null>(preset.accountId)
  const planOf = (box: number | null) => overview.data?.plans.find((p) => p.accountId === box)
  const [picked, setSource] = useState<number | null>(tx?.accountId ?? preset.sourceAccountId ?? null)
  const source = picked ?? planOf(accountId)?.sourceAccountId ?? (everyday.length === 1 ? everyday[0].id : null)
  const [amount, setAmount] = useState<number | null>(tx?.amountCents ?? preset.amountCents ?? null)
  const [date, setDate] = useState<ISODate>(tx?.date ?? today)
  const [start, setStart] = useState<ISODate | ''>('')
  const [later, setLater] = useState(false)
  const [negative, setNegative] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const position = positions.find((p) => p.accountId === accountId)
  const from = month.data?.cash.find((c) => c.accountId === source)
  const goesNegative = !tx && !later && !!from && amount !== null && from.balanceCents - amount < 0
  const free = !tx && month.data && accountId !== null && amount !== null ? freeAfterContribution(month.data, accountId, source, amount) : null

  /** "Quero lembrar depois": só o plano do mês, nenhum lançamento. */
  async function schedule(box: number, cents: number, day: ISODate): Promise<void> {
    const key = day.slice(0, 7)
    const done = `Fica pendente em ${shortDate(day, today)}. Nenhum dinheiro foi lançado.`
    const plan = planOf(box)
    const saved = await save(async () => {
      if (!plan) {
        const next = addMonths(`${key}-01`, 1).slice(0, 7)
        const steps = [{ fromMonth: key, amountCents: cents }, { fromMonth: next, amountCents: 0 }]
        return grao.contributions.save({ accountId: box, sourceAccountId: source, day: Number(day.slice(8, 10)), policy: 'antes', steps })
      }
      const view = await grao.contributions.list(box, key, 1)
      if (!view.ok) return view
      const now = view.value.schedule[0]
      // Já cabe no que falta do mês: o plano fica como está.
      if (now && now.remainingCents >= cents) return { ok: true as const, value: plan }
      return grao.contributions.setMonth({ accountId: box, month: key, amountCents: (now?.confirmedCents ?? 0) + cents })
    }, done)
    if (saved) onClose()
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const found: Record<string, string> = {}
    if (accountId === null) found.caixinha = 'Escolha a caixinha'
    if (source === null && !tx) found.origem = 'Escolha de qual conta sai o dinheiro'
    if (amount === null) found.valor = 'Diga o valor'
    if (date === '') found.data = 'Diga a data'
    else if (later ? date < today : date > today) found.data = later ? 'Escolha uma data de hoje em diante' : 'Escolha a data em que saiu da conta (até hoje)'
    if (goesNegative && !negative) found.saldo = 'Confirme que a conta pode ficar negativa, ou mude o valor'
    setErrors(found)
    if (Object.keys(found).length > 0 || accountId === null || amount === null) return
    if (later) return schedule(accountId, amount, date)
    const saved = await save(
      () =>
        grao.investments.contribute({
          accountId,
          ...(tx ? { transactionId: tx.id } : { sourceAccountId: source ?? undefined }),
          amountCents: amount,
          date,
          ...(start === '' ? {} : { yieldStart: start }),
          allowNegative: negative,
          requestId: request,
          ...(position ? { expectedVersion: position.version } : {})
        }),
      (m) => `Aporte de ${formatBRL(m.event.amountCents)} registrado em ${m.position.name}`
    )
    if (saved) onClose()
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      {!tx && (
        <Segmented
          label="Quando"
          options={[
            { value: 'feito', label: 'Já apliquei no banco' },
            { value: 'depois', label: 'Quero lembrar depois' }
          ]}
          value={later ? 'depois' : 'feito'}
          onChange={(v) => setLater(v === 'depois')}
        />
      )}
      {preset.accountId === null && (
        <Field id={`${id}-caixinha`} label="Caixinha" group error={errors.caixinha}>
          <Picker<number>
            labelledBy={`${id}-caixinha`}
            options={positions.map((p) => ({ value: p.accountId, label: p.name }))}
            value={accountId}
            onChange={setAccountId}
            placeholder="Escolha a caixinha"
            invalid={!!errors.caixinha}
          />
        </Field>
      )}
      {tx ? (
        <p className={styles.note}>
          {`A transferência de ${formatBRL(tx.amountCents)} de ${shortDate(tx.date, today)} vira um aporte. Ela não é lançada de novo.`}
        </p>
      ) : (
        <>
          <Field id={`${id}-origem`} label="Sai da conta" group error={errors.origem}>
            <AccountPicker accounts={everyday} value={source} onChange={setSource} labelledBy={`${id}-origem`} invalid={!!errors.origem} />
          </Field>
          <Field id={`${id}-valor`} label="Valor" error={errors.valor}>
            <MoneyInput id={`${id}-valor`} valueCents={amount} onChange={setAmount} />
          </Field>
          <Field id={`${id}-data`} label={later ? 'Lembrar em' : 'Saiu da conta em'} error={errors.data}>
            <DateInput id={`${id}-data`} value={date} onChange={setDate} invalid={!!errors.data} />
          </Field>
        </>
      )}
      {!later && position?.mode === 'cdi' && (
        <Field id={`${id}-inicio`} label="Começa a render em (opcional)" hint="Em branco: no mesmo dia, ou no próximo dia útil.">
          <DateInput id={`${id}-inicio`} value={start} onChange={setStart} min={date === '' ? undefined : date} />
        </Field>
      )}
      {!later && free !== null && (
        <p className={styles.note} aria-live="polite">
          {free < 0 ? `Depois deste aporte faltam ${formatBRL(-free)} para as contas do mês.` : `Livre para gastar depois deste aporte: ${formatBRL(free)}.`}
        </p>
      )}
      {goesNegative && from && (
        <>
          <Switch checked={negative} onChange={setNegative}>
            {`${from.name} pode ficar negativa`}
          </Switch>
          {errors.saldo && (
            <p className={styles.error} role="alert">
              {errors.saldo}
            </p>
          )}
        </>
      )}
      <p className={styles.hint}>O Grão só registra: a aplicação é feita no app do banco.</p>
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy}>
            {later ? 'Deixar pendente' : 'Registrar aporte'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function ContributeDrawer({ preset, onClose }: { preset: ContributePreset | null; onClose(): void }) {
  return (
    <Drawer open={preset !== null} onClose={onClose} title={preset?.transaction ? 'Ligar transferência' : 'Registrar aporte'}>
      {preset && <ContributeForm preset={preset} onClose={onClose} />}
    </Drawer>
  )
}
