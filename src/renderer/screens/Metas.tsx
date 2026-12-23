import { useId, useMemo, useState, type FormEvent } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Pencil, Percent, PiggyBank, Plus, Sparkles, Trash2 } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, AccountPlan } from '@shared/types'
import { formatPercentBp, goalProgress, parsePercentBp, yieldCents } from '@core/planning'
import { callApi, grao } from '../api'
import { ACCOUNT_TYPE_INFO } from '../features/account-form/accountTypes'
import { ProgressBar } from '../features/planning/BudgetRows'
import { openQuickEntry } from '../features/transaction-form/QuickEntry'
import { monthLabel } from '../features/transaction-list/days'
import type { Position } from '@shared/invest'
import { openInvestment } from '../nav'
import { invalidateAll, useAccounts, useGoals, useInvestOverview } from '../queries'
import { useToday } from '../today'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { DateInput } from '../ui/DateInput'
import { Drawer } from '../ui/Drawer'
import { EmptyState } from '../ui/EmptyState'
import { Modal } from '../ui/Modal'
import { MoneyInput } from '../ui/MoneyInput'
import { Picker, type PickerOption } from '../ui/Picker'
import { RollingNumber } from '../ui/RollingNumber'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from './Metas.module.css'
import { accountArt } from '../features/banks/bankArt'
import { useAvailableBanks } from '../features/banks/useBanks'

/** As ilustrações das metas, na ordem da escolha. */
export const GOAL_ARTS: { key: ArtKey; label: string }[] = [
  { key: 'metas/reserva', label: 'Reserva' },
  { key: 'metas/viagem', label: 'Viagem' },
  { key: 'metas/casa', label: 'Casa' },
  { key: 'metas/carro', label: 'Carro' },
  { key: 'metas/estudos', label: 'Estudos' },
  { key: 'metas/eletronico', label: 'Eletrônico' },
  { key: 'metas/casamento', label: 'Casamento' },
  { key: 'metas/bebe', label: 'Bebê' },
  { key: 'metas/aposentadoria', label: 'Aposentadoria' },
  { key: 'metas/outro', label: 'Outro' }
]

type Row = Account & { balanceCents: number }
/** Uma conta com plano (meta ou rendimento). */
const hasGoal = (p: AccountPlan | undefined) => !!p && (p.goalCents !== null || p.yieldBp !== null || p.goalArt !== null)

const MONTH_YEAR = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

/** O formulário da meta: conta (só na nova), valor, data, ilustração e rendimento. */
function GoalForm({ accounts, account, plan, cdi, onDone, onCancel }: {
  accounts: Row[]; account: Row | null; plan: AccountPlan | undefined; cdi: Set<number>; onDone(): void; onCancel(): void
}) {
  const banks = useAvailableBanks()
  const id = useId()
  const toast = useToast()
  const today = useToday()
  const [accountId, setAccountId] = useState<number | null>(account?.id ?? null)
  const [goal, setGoal] = useState<number | null>(plan?.goalCents ?? null)
  const [date, setDate] = useState<ISODate | ''>(plan?.goalDate ?? '')
  const [art, setArt] = useState<string>(plan?.goalArt ?? 'metas/reserva')
  const [rate, setRate] = useState(plan?.yieldBp ? formatPercentBp(plan.yieldBp).replace('%', '') : '')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  // Um CDB ou RDB já rende pelo CDI em Investimentos: aqui não se informa taxa.
  const byCdi = accountId !== null && cdi.has(accountId)
  const options: PickerOption<number>[] = accounts.map((a) => ({ value: a.id, label: a.name, art: accountArt(a, banks) }))

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const found: Record<string, string> = {}
    const bp = byCdi ? null : parsePercentBp(rate)
    if (accountId === null) found.conta = 'Escolha a conta onde o dinheiro fica'
    if (goal === null && bp === null) found.valor = 'Diga quanto quer juntar (ou o rendimento da conta)'
    if (bp !== null && (Number.isNaN(bp) || bp < 1 || bp > 1000)) found.rendimento = 'De 0,01% a 10% ao mês, até duas casas'
    if (date !== '' && date < today) found.data = 'Escolha uma data de hoje em diante'
    setErrors(found)
    if (Object.keys(found).length > 0 || accountId === null) return
    setBusy(true)
    const result = await callApi(() =>
      grao.goals.set(accountId, { goalCents: goal, goalDate: date === '' ? null : date, goalArt: art, yieldBp: bp })
    )
    setBusy(false)
    if (!result.ok) return void toast.show(result.error)
    await invalidateAll()
    toast.show(plan && hasGoal(plan) ? 'Meta atualizada' : 'Meta criada')
    onDone()
  }

  const err = (k: string) =>
    errors[k] ? (
      <p className={styles.error} role="alert">
        {errors[k]}
      </p>
    ) : null

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      {!account && (
        <div className={styles.field}>
          <span className={styles.label} id={`${id}-conta`}>
            Conta (ou caixinha)
          </span>
          <Picker labelledBy={`${id}-conta`} options={options} value={accountId} onChange={(v: number) => setAccountId(v)} placeholder="Escolha a conta" invalid={!!errors.conta} empty="Todas as contas já têm meta" />
          {err('conta')}
          <p className={styles.hint}>O saldo da conta é o que já está guardado. Uma caixinha é uma conta (poupança ou investimento).</p>
        </div>
      )}
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-valor`}>
          Quanto quer juntar
        </label>
        <MoneyInput id={`${id}-valor`} valueCents={goal} onChange={(v) => setGoal(v)} autoFocus={!!account} />
        {err('valor')}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-data`}>
          Até quando (opcional)
        </label>
        <div className={styles.dateRow}>
          <DateInput id={`${id}-data`} value={date} onChange={(v) => setDate(v)} min={today} invalid={!!errors.data} />
          {date !== '' && (
            <Button variant="ghost" onClick={() => setDate('')}>
              Sem data
            </Button>
          )}
        </div>
        {err('data')}
      </div>
      <fieldset className={styles.arts}>
        <legend className={styles.label}>Ilustração</legend>
        <div className={styles.artGrid}>
          {GOAL_ARTS.map((a) => (
            <label key={a.key} className={styles.artChoice} data-checked={art === a.key || undefined}>
              <input type="radio" name={`${id}-arte`} value={a.key} checked={art === a.key} onChange={() => setArt(a.key)} />
              <Art name={a.key} size={48} fallbackIcon={PiggyBank} label="" />
              <span>{a.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {!byCdi && (<div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-rendimento`}>
          Rende ao mês, mais ou menos (opcional)
        </label>
        <div className={styles.rateRow}>
          <input
            id={`${id}-rendimento`}
            className={styles.input}
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ex.: 0,85"
            value={rate}
            aria-invalid={errors.rendimento ? true : undefined}
            onChange={(e) => setRate(e.target.value)}
          />
          <span className={styles.rateUnit}>% ao mês</span>
        </div>
        {err('rendimento')}
        <p className={styles.hint}>Uma estimativa: o Grão não busca taxas. Com ela, dá para lançar o rendimento de cada mês.</p>
      </div>)}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {plan && hasGoal(plan) ? 'Salvar' : 'Criar meta'}
        </Button>
      </div>
    </form>
  )
}

/** Um cartão de meta: saldo, andamento, o que falta, quanto guardar por mês e o rendimento estimado. */
function GoalCard({ account, plan, box, onEdit, onRemove, onYield }: {
  account: Row; plan: AccountPlan; box: Position | undefined; onEdit(): void; onRemove(): void; onYield(): void
}) {
  const today = useToday()
  const name = account.name
  // Numa caixinha do CDI conta o líquido estimado (ou, sem ele, o aplicado), não o saldo do livro.
  const cdi = box?.mode === 'cdi'
  const saved = cdi ? (box.netCents ?? box.principalCents ?? account.balanceCents) : account.balanceCents
  const progress = plan.goalCents !== null ? goalProgress(saved, plan.goalCents, plan.goalDate, today) : null
  const estimate = plan.yieldBp ? yieldCents(account.balanceCents, plan.yieldBp) : 0
  const art = (plan.goalArt ?? 'metas/outro') as ArtKey
  return (
    <Card className={styles.goal}>
      <div className={styles.top}>
        <Art name={art} size={64} fallbackIcon={PiggyBank} label="" />
        <div className={styles.titles}>
          <h2 className={styles.name}>{name}</h2>
          <p className={styles.type}>{ACCOUNT_TYPE_INFO[account.type].label}</p>
        </div>
        <div className={styles.tools}>
          <button type="button" className={styles.tool} aria-label={`Editar a meta de ${name}`} title="Editar" onClick={onEdit}>
            <Pencil size={16} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className={styles.tool} aria-label={`Tirar a meta de ${name}`} title="Tirar a meta" onClick={onRemove}>
            <Trash2 size={16} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      </div>
      <RollingNumber cents={saved} className={styles.balance} />
      {cdi && <p className={styles.note}>{box.netCents !== null ? 'Líquido estimado, pelo CDI.' : 'O aplicado: falta estimar o imposto.'}</p>}
      {progress && plan.goalCents !== null && (
        <div className={styles.progress}>
          <div className={styles.progressLine}>
            <span>{progress.done ? 'Meta batida!' : `Faltam ${formatBRL(progress.leftCents)}`}</span>
            <span className={styles.muted}>{`de ${formatBRL(plan.goalCents)} · ${Math.min(progress.percent, 999)}%`}</span>
          </div>
          <ProgressBar percent={progress.percent} label={`${name}: ${progress.percent}% da meta`} tone={progress.done ? 'done' : 'ok'} />
          {plan.goalDate && !progress.done && progress.perMonthCents !== null && (
            <p className={styles.note}>
              {progress.monthsLeft !== null && progress.monthsLeft > 0
                ? `Para chegar até ${MONTH_YEAR.format(localDate(plan.goalDate))}, guarde ${formatBRL(progress.perMonthCents)} por mês (${progress.monthsLeft === 1 ? '1 mês' : `${progress.monthsLeft} meses`}).`
                : `A data (${MONTH_YEAR.format(localDate(plan.goalDate))}) chegou: faltam ${formatBRL(progress.leftCents)}.`}
            </p>
          )}
        </div>
      )}
      {plan.yieldBp !== null && (
        <p className={styles.note}>
          <Percent size={13} strokeWidth={2} aria-hidden /> Rende {formatPercentBp(plan.yieldBp)} ao mês: cerca de {formatBRL(estimate)} sobre o saldo de hoje.
        </p>
      )}
      <div className={styles.buttons}>
        <Button
          variant="secondary"
          icon={ArrowDownToLine}
          onClick={() => box ? openInvestment(account.id, 'aporte') : openQuickEntry({ kind: 'transferencia', destAccountId: account.id, description: `Guardar em ${name}` })}
        >
          Guardar
        </Button>
        <Button
          variant="ghost"
          icon={ArrowUpFromLine}
          onClick={() => box ? openInvestment(account.id, 'resgate') : openQuickEntry({ kind: 'transferencia', accountId: account.id, destAccountId: null, description: `Retirar de ${name}` })}
        >
          Retirar
        </Button>
        {plan.yieldBp !== null && !cdi && (
          <Button variant="ghost" icon={Sparkles} onClick={onYield}>
            Lançar rendimento do mês
          </Button>
        )}
      </div>
    </Card>
  )
}

export function Metas() {
  const today = useToday()
  const toast = useToast()
  const { data: accounts, isError } = useAccounts()
  const plans = useGoals()
  const invest = useInvestOverview()
  const boxOf = (id: number) => invest.data?.positions.find((p) => p.accountId === id)
  const cdi = new Set(invest.data?.positions.filter((p) => p.mode === 'cdi').map((p) => p.accountId))
  const [drawer, setDrawer] = useState<null | 'new' | Row>(null)
  const [removing, setRemoving] = useState<Row | null>(null)

  const planOf = (id: number) => plans.data?.find((p) => p.accountId === id)
  const active = useMemo(() => (accounts ?? []).filter((a) => !a.archived), [accounts])
  const goals = active.filter((a) => hasGoal(planOf(a.id)))
  const free = active.filter((a) => !hasGoal(planOf(a.id)))
  const saved = goals.reduce((sum, a) => {
    const box = boxOf(a.id)
    return sum + Math.max(0, box?.mode === 'cdi' ? (box.netCents ?? box.principalCents ?? a.balanceCents) : a.balanceCents)
  }, 0)
  const loaded = !!accounts && plans.isSuccess

  async function launchYield(account: Row): Promise<void> {
    const month = today.slice(0, 7)
    const result = await callApi(() => grao.goals.launchYield(account.id, month))
    if (!result.ok) return void toast.show(result.error)
    await invalidateAll()
    toast.show(`Rendimento de ${monthLabel(`${month}-01`).split(' ')[0].toLocaleLowerCase('pt-BR')} lançado em ${account.name}: ${formatBRL(result.value.amountCents)}`)
  }

  async function removeGoal(account: Row): Promise<void> {
    setRemoving(null)
    const result = await callApi(() => grao.goals.set(account.id, { goalCents: null, goalDate: null, goalArt: null, yieldBp: null }))
    if (!result.ok) return void toast.show(result.error)
    await invalidateAll()
    toast.show(`${account.name} ficou sem meta. O saldo não muda.`)
  }

  const newButton = (
    <Button variant="secondary" icon={Plus} onClick={() => setDrawer('new')} disabled={free.length === 0}>
      Nova meta
    </Button>
  )

  return (
    <>
      <ScreenHeader
        title="Metas"
        subtitle={goals.length > 0 ? `Guardado nas metas: ${formatBRL(saved)}` : 'Caixinhas e objetivos, com quanto falta'}
        actions={goals.length > 0 ? newButton : undefined}
        launch={loaded && goals.length === 0 ? 'secondary' : 'primary'}
      />
      {(isError || plans.isError) && <p className={styles.notice}>Não foi possível carregar as metas.</p>}

      {loaded && goals.length === 0 && (
        <EmptyState
          art="vazios/sem-metas"
          fallbackIcon={PiggyBank}
          title="Nenhuma meta ainda"
          text={
            active.length === 0
              ? 'Crie uma conta primeiro (uma poupança, uma caixinha) e volte aqui para dar uma meta a ela.'
              : 'Escolha uma conta (a poupança, uma caixinha), diga quanto quer juntar e até quando. O Grão mostra quanto falta e quanto guardar por mês.'
          }
          action={active.length > 0 ? { label: 'Nova meta', icon: Plus, onClick: () => setDrawer('new') } : undefined}
        />
      )}

      {goals.length > 0 && (
        <ul className={styles.grid}>
          {goals.map((a) => (
            <li key={a.id}>
              <GoalCard account={a} plan={planOf(a.id)!} box={boxOf(a.id)} onEdit={() => setDrawer(a)} onRemove={() => setRemoving(a)} onYield={() => void launchYield(a)} />
            </li>
          ))}
        </ul>
      )}

      <Drawer open={drawer !== null} onClose={() => setDrawer(null)} title={drawer !== null && drawer !== 'new' ? `Meta de ${drawer.name}` : 'Nova meta'}>
        {drawer !== null && (
          <GoalForm
            key={drawer === 'new' ? 'new' : drawer.id}
            accounts={drawer === 'new' ? free : active}
            account={drawer === 'new' ? null : drawer}
            cdi={cdi}
            plan={drawer === 'new' ? undefined : planOf(drawer.id)}
            onDone={() => setDrawer(null)}
            onCancel={() => setDrawer(null)}
          />
        )}
      </Drawer>

      <Modal open={removing !== null} onClose={() => setRemoving(null)} title="Tirar a meta?">
        <p className={styles.modalText}>
          “{removing?.name}” continua como conta, com o mesmo saldo e os mesmos lançamentos. Só a meta e o rendimento saem.
        </p>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={() => setRemoving(null)}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={() => removing && void removeGoal(removing)}>
            Tirar a meta
          </Button>
        </div>
      </Modal>
    </>
  )
}
