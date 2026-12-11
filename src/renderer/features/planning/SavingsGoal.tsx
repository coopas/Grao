import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { formatBRL } from '@shared/money'
import type { MonthKey } from '@shared/types'
import { savingsProgress } from '@core/planning'
import { callApi, grao } from '../../api'
import { queryClient, useDashboard } from '../../queries'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { MoneyInput } from '../../ui/MoneyInput'
import { useToast } from '../../ui/Toast'
import { ProgressBar } from './BudgetRows'
import own from './BudgetEditor.module.css'
import styles from './Planning.module.css'

const GOAL_KEY = ['settings', 'metaEconomia'] as const

/** A meta de economia guardada (centavos), ou null. */
export function useSavingsGoal() {
  return useQuery({
    queryKey: GOAL_KEY,
    queryFn: async () => {
      const text = await grao.settings.get('metaEconomia')
      const n = text === null ? Number.NaN : Number(text)
      return Number.isSafeInteger(n) && n > 0 ? n : null
    }
  })
}

/** "Meta de economia": quanto guardar no mês e quanto o mês sobrou até agora (entradas − saídas). */
export function SavingsGoal({ month }: { month: MonthKey }) {
  const id = useId()
  const toast = useToast()
  const goal = useSavingsGoal()
  const dashboard = useDashboard('mes', `${month}-01`)
  const [editing, setEditing] = useState(false)
  const [cents, setCents] = useState<number | null>(null)

  async function save(value: number | null): Promise<void> {
    const result = await callApi(
      async () => {
        await grao.settings.set('metaEconomia', value === null ? '' : String(value))
        return { ok: true as const, value: undefined }
      },
      { keepUndo: true }
    )
    if (!result.ok) return void toast.show(result.error)
    queryClient.setQueryData(GOAL_KEY, value)
    setEditing(false)
    toast.show(value === null ? 'Sem meta de economia' : `Meta de economia: ${formatBRL(value)} por mês`)
  }

  const data = dashboard.data
  const target = goal.data ?? null
  const progress = data && target !== null ? savingsProgress(data.incomeCents, data.expenseCents, target) : null

  return (
    <Card className={own.card} aria-labelledby={`${id}-titulo`}>
      <div className={own.head}>
        <h2 id={`${id}-titulo`} className={own.title}>
          Meta de economia
        </h2>
        {!editing && (
          <Button
            variant="ghost"
            className={own.edit}
            onClick={() => {
              setCents(target)
              setEditing(true)
            }}
          >
            {target === null ? 'Definir' : 'Mudar'}
          </Button>
        )}
      </div>
      {editing ? (
        <form
          className={own.form}
          onSubmit={(e) => {
            e.preventDefault()
            if (cents !== null && cents > 0) void save(cents)
          }}
          noValidate
        >
          <label className={own.label} htmlFor={`${id}-valor`}>
            Guardar por mês
          </label>
          <MoneyInput id={`${id}-valor`} autoFocus valueCents={cents} onChange={(v) => setCents(v)} />
          <div className={own.actions}>
            {target !== null && (
              <Button variant="ghost" className={own.remove} onClick={() => void save(null)}>
                Tirar a meta
              </Button>
            )}
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" disabled={cents === null || cents <= 0}>
              Salvar
            </Button>
          </div>
        </form>
      ) : target === null ? (
        <p className={own.intro}>Diga quanto quer guardar por mês: o Grão compara com o que sobra das entradas depois das saídas.</p>
      ) : !data ? (
        <p className={own.intro}>{dashboard.isError ? 'Não foi possível carregar o mês.' : ' '}</p>
      ) : (
        progress && (
          <div className={own.body}>
            <div className={styles.budgetLine}>
              <span className={styles.budgetName}>{progress.done ? 'Meta batida!' : `Faltam ${formatBRL(progress.leftCents)}`}</span>
              <span className={styles.budgetAmounts}>{`${formatBRL(progress.savedCents)} de ${formatBRL(target)}`}</span>
            </div>
            <ProgressBar percent={progress.percent} label={`Meta de economia: ${progress.percent}%`} tone={progress.done ? 'done' : 'ok'} />
            <p className={styles.budgetNote}>
              {`Entradas ${formatBRL(data.incomeCents)} − saídas ${formatBRL(data.expenseCents)} = ${formatBRL(progress.savedCents)} no mês`}
            </p>
          </div>
        )
      )}
    </Card>
  )
}
