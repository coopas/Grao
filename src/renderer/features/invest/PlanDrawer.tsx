import { useId, useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { addMonths } from '@shared/dates'
import type { ContributionPlan, Occurrence, PlanPolicy } from '@shared/invest'
import { formatBRL } from '@shared/money'
import type { MonthKey } from '@shared/types'
import { grao } from '../../api'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { Drawer } from '../../ui/Drawer'
import { MoneyInput } from '../../ui/MoneyInput'
import { Segmented } from '../../ui/Segmented'
import { AccountPicker, Field, monthName, MonthPicker, TextInput, useEverydayAccounts, useSave } from './form'
import styles from './Invest.module.css'

const POLICY: { value: PlanPolicy; label: string }[] = [
  { value: 'antes', label: 'Dia útil antes' },
  { value: 'depois', label: 'Dia útil depois' },
  { value: 'mesmo', label: 'No mesmo dia' }
]

interface Row { key: number; month: MonthKey; cents: number | null }

/** Os valores que valem de hoje em diante: o que já estava em vigor passa a contar do mês de hoje. */
function rowsOf(plan: ContributionPlan | null, now: MonthKey): Row[] {
  if (!plan) return [{ key: 1, month: now, cents: null }]
  const past = plan.steps.filter((s) => s.fromMonth <= now).at(-1)
  const next = plan.steps.filter((s) => s.fromMonth > now)
  const rows = [...(past ? [{ fromMonth: now, amountCents: past.amountCents }] : []), ...next]
  return (rows.length > 0 ? rows : [{ fromMonth: now, amountCents: 0 }]).map((s, i) => ({ key: i + 1, month: s.fromMonth, cents: s.amountCents }))
}

function PlanForm({ accountId, plan, onClose }: { accountId: number; plan: ContributionPlan | null; onClose(): void }) {
  const id = useId()
  const now = useToday().slice(0, 7)
  const { save, busy } = useSave()
  const everyday = useEverydayAccounts()
  const [picked, setSource] = useState<number | null>(plan?.sourceAccountId ?? null)
  const source = picked ?? (everyday.length === 1 ? everyday[0].id : null)
  const [day, setDay] = useState(plan ? String(plan.day) : '5')
  const [policy, setPolicy] = useState<PlanPolicy>(plan?.policy ?? 'antes')
  const [rows, setRows] = useState<Row[]>(() => rowsOf(plan, now))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const patch = (key: number, p: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)))

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const found: Record<string, string> = {}
    const d = /^\d{1,2}$/.test(day.trim()) ? Number(day) : 0
    if (source === null) found.origem = 'Escolha de qual conta sai o dinheiro'
    if (d < 1 || d > 31) found.dia = 'Um dia de 1 a 31'
    if (rows.some((r) => r.cents === null)) found.valores = 'Diga o valor de cada período (0,00 para não aportar)'
    else if (new Set(rows.map((r) => r.month)).size < rows.length) found.valores = 'O mesmo mês aparece duas vezes'
    setErrors(found)
    if (Object.keys(found).length > 0) return
    const steps = rows.map((r) => ({ fromMonth: r.month, amountCents: r.cents ?? 0 })).sort((a, b) => a.fromMonth.localeCompare(b.fromMonth))
    const saved = await save(() => grao.contributions.save({ accountId, sourceAccountId: source, day: d, policy, steps }), 'Plano salvo. Os aportes já feitos ficam como estão.')
    if (saved) onClose()
  }

  async function remove(): Promise<void> {
    if (await save(() => grao.contributions.remove(accountId), 'Sem plano de aportes. Os aportes já feitos ficam.')) onClose()
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <Field id={`${id}-origem`} label="Sai da conta" group error={errors.origem}>
        <AccountPicker accounts={everyday} value={source} onChange={setSource} labelledBy={`${id}-origem`} invalid={!!errors.origem} />
      </Field>
      <Field id={`${id}-dia`} label="Dia do mês" error={errors.dia} hint="Num mês mais curto, vale o último dia.">
        <TextInput id={`${id}-dia`} value={day} onChange={setDay} inputMode="numeric" maxLength={2} invalid={!!errors.dia} />
      </Field>
      <Field id={`${id}-politica`} label="Se não for dia útil" group>
        <Segmented label="Se não for dia útil" options={POLICY} value={policy} onChange={(v) => setPolicy(v as PlanPolicy)} />
      </Field>
      <fieldset className={styles.box}>
        <legend className={styles.label}>Quanto por mês</legend>
        {rows.map((r, i) => (
          <div key={r.key} className={styles.lotRow} role="group" aria-label={`Período ${i + 1}`}>
            <Field id={`${id}-mes-${r.key}`} label="A partir de" group>
              <MonthPicker from={now} value={r.month} onChange={(m) => patch(r.key, { month: m })} labelledBy={`${id}-mes-${r.key}`} />
            </Field>
            <Field id={`${id}-valor-${r.key}`} label="Por mês">
              <MoneyInput id={`${id}-valor-${r.key}`} valueCents={r.cents} allowZero onChange={(v) => patch(r.key, { cents: v })} />
            </Field>
            {rows.length > 1 && <Button variant="ghost" icon={X} aria-label={`Tirar o período ${i + 1}`} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} />}
          </div>
        ))}
        <Button
          variant="ghost"
          icon={Plus}
          onClick={() =>
            setRows((all) => {
              const last = all.map((r) => r.month).sort().at(-1) ?? now
              return [...all, { key: Math.max(...all.map((r) => r.key)) + 1, month: addMonths(`${last}-01`, 1).slice(0, 7), cents: null }]
            })
          }
        >
          Outro valor depois
        </Button>
        {errors.valores && (
          <p className={styles.error} role="alert">
            {errors.valores}
          </p>
        )}
      </fieldset>
      <p className={styles.hint}>O plano só reserva o valor no “Meu mês” e lembra você. Nenhum aporte é marcado como feito sozinho.</p>
      {plan && (
        <Button variant="ghost" disabled={busy} onClick={() => void remove()}>
          Tirar o plano
        </Button>
      )}
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy}>
            Salvar plano
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export interface PlanTarget { accountId: number; name: string; plan: ContributionPlan | null }

export function PlanDrawer({ target, onClose }: { target: PlanTarget | null; onClose(): void }) {
  return (
    <Drawer open={target !== null} onClose={onClose} title={target ? `Plano de aportes de ${target.name}` : 'Plano de aportes'}>
      {target && <PlanForm key={target.accountId} accountId={target.accountId} plan={target.plan} onClose={onClose} />}
    </Drawer>
  )
}

/** Rever o aporte de um mês: mudar o valor (só ele, ou ele e os próximos), adiar ou pular. */
function OccurrenceForm({ occurrence: o, onClose }: { occurrence: Occurrence; onClose(): void }) {
  const id = useId()
  const { save, busy } = useSave()
  const [cents, setCents] = useState<number | null>(o.targetCents)
  const [following, setFollowing] = useState(false)
  const set = (amountCents: number, next: boolean) => grao.contributions.setMonth({ accountId: o.accountId, month: o.month, amountCents, following: next })
  const name = monthName(o.month)
  const run = async (fn: Parameters<typeof save>[0], done: string) => {
    if (await save(fn, done)) onClose()
  }

  return (
    <form
      id={`${id}-form`}
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (cents !== null) void run(() => set(cents, following), `Aporte de ${name}: ${formatBRL(cents)}`)
      }}
    >
      {o.confirmedCents > 0 && <p className={styles.note}>{`${formatBRL(o.confirmedCents)} já foram guardados e não mudam.`}</p>}
      <Field id={`${id}-valor`} label={`Aporte de ${name}`}>
        <MoneyInput id={`${id}-valor`} valueCents={cents} allowZero onChange={setCents} />
      </Field>
      <Segmented
        label="Vale para"
        options={[
          { value: 'so', label: 'Só este mês' },
          { value: 'proximos', label: 'Este e os próximos' }
        ]}
        value={following ? 'proximos' : 'so'}
        onChange={(v) => setFollowing(v === 'proximos')}
      />
      {o.remainingCents > 0 && (
        <div className={styles.inlineActions}>
          <Button disabled={busy} onClick={() => void run(() => grao.contributions.postpone(o.accountId, o.month), 'O que faltava passou para o mês seguinte')}>
            {`Adiar ${formatBRL(o.remainingCents)}`}
          </Button>
          <Button disabled={busy} onClick={() => void run(() => set(o.confirmedCents, false), `O resto do aporte de ${name} foi pulado`)}>
            Pular este mês
          </Button>
        </div>
      )}
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy || cents === null}>
            Salvar
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function OccurrenceDrawer({ occurrence, onClose }: { occurrence: Occurrence | null; onClose(): void }) {
  return (
    <Drawer open={occurrence !== null} onClose={onClose} title="Rever aporte">
      {occurrence && <OccurrenceForm key={`${occurrence.accountId}-${occurrence.month}`} occurrence={occurrence} onClose={onClose} />}
    </Drawer>
  )
}
