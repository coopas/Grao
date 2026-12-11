import { useId, useMemo, useState } from 'react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import { formatBRL } from '@shared/money'
import type { Category, MonthKey } from '@shared/types'
import { budgetLines, budgetTotals } from '@core/planning'
import { callApi, grao } from '../../api'
import { invalidateAll, useBudgets, useCategories, useDashboard } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { Modal } from '../../ui/Modal'
import { MoneyInput } from '../../ui/MoneyInput'
import { useToast } from '../../ui/Toast'
import { CATEGORY_ICON } from '../transaction-form/options'
import { ProgressBar } from './BudgetRows'
import styles from './Planning.module.css'
import own from './BudgetEditor.module.css'

const ART_SET = new Set<string>(ART_KEYS)

/** O limite de uma categoria: pôr, mudar ou tirar. */
function LimitForm({ category, current, onClose }: { category: Category; current: number | null; onClose(): void }) {
  const id = useId()
  const toast = useToast()
  const [cents, setCents] = useState<number | null>(current)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(value: number | null): Promise<void> {
    if (value !== null && !(value > 0)) return setError('Informe um valor maior que zero')
    setBusy(true)
    const result = await callApi(() => grao.budgets.set(category.id, value))
    setBusy(false)
    if (!result.ok) return setError(result.error)
    await invalidateAll()
    toast.show(value === null ? `${category.name} ficou sem limite` : `Limite de ${category.name}: ${formatBRL(value)} por mês`)
    onClose()
  }

  return (
    <form
      className={own.form}
      onSubmit={(e) => {
        e.preventDefault()
        void save(cents)
      }}
      noValidate
    >
      <label className={own.label} htmlFor={`${id}-limite`}>
        Limite por mês
      </label>
      <MoneyInput
        id={`${id}-limite`}
        autoFocus
        valueCents={cents}
        onChange={(value) => {
          setCents(value)
          setError(null)
        }}
      />
      {error && (
        <p className={own.error} role="alert">
          {error}
        </p>
      )}
      <p className={own.hint}>Vale para todo mês. O gasto conta as subcategorias e desconta os estornos no cartão.</p>
      <div className={own.actions}>
        {current !== null && (
          <Button variant="ghost" className={own.remove} disabled={busy} onClick={() => void save(null)}>
            Tirar o limite
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          Salvar
        </Button>
      </div>
    </form>
  )
}

/** Orçamento por categoria no mês: cada categoria principal de despesa, o gasto do mês e o limite, editável. */
export function BudgetEditor({ month }: { month: MonthKey }) {
  const { data: categories } = useCategories()
  const budgets = useBudgets()
  const dashboard = useDashboard('mes', `${month}-01`)
  const [editing, setEditing] = useState<Category | null>(null)
  const mains = useMemo(
    () =>
      (categories ?? [])
        .filter((c) => c.kind === 'despesa' && c.parentId === null && !c.archived)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [categories]
  )
  const spending = dashboard.data?.byCategory ?? []
  const lines = budgetLines(budgets.data ?? [], spending, categories ?? [])
  const totals = budgetTotals(lines)
  const limitOf = (id: number) => budgets.data?.find((b) => b.categoryId === id)?.limitCents ?? null
  const spentOf = (id: number) => Math.max(0, spending.find((s) => s.categoryId === id)?.cents ?? 0)

  return (
    <Card className={own.card} aria-labelledby="orcamento-titulo">
      <div className={own.head}>
        <h2 id="orcamento-titulo" className={own.title}>
          Orçamento por categoria
        </h2>
        {lines.length > 0 && (
          <span className={own.total} data-over={totals.overCents > 0 || undefined}>
            {`${formatBRL(totals.spentCents)} de ${formatBRL(totals.limitCents)}${totals.overCents > 0 ? ` · passou ${formatBRL(totals.overCents)}` : ''}`}
          </span>
        )}
      </div>
      <p className={own.intro}>
        Um limite por mês para as categorias que você quer acompanhar. Elas aparecem no Início, em “Orçamento do mês”.
      </p>
      {budgets.isError || (dashboard.isError && !dashboard.data) ? (
        <p className={own.intro}>Não foi possível carregar o orçamento.</p>
      ) : (
        <ul className={own.list}>
          {mains.map((c) => {
            const limit = limitOf(c.id)
            const line = lines.find((l) => l.categoryId === c.id)
            const spent = spentOf(c.id)
            return (
              <li key={c.id} className={own.row}>
                <Art name={c.artKey && ART_SET.has(c.artKey) ? (c.artKey as ArtKey) : 'categorias/outros-despesa'} size={32} fallbackIcon={CATEGORY_ICON} label="" />
                <div className={own.body}>
                  <div className={styles.budgetLine}>
                    <span className={styles.budgetName}>{c.name}</span>
                    <span className={styles.budgetAmounts}>
                      {limit === null ? `${formatBRL(spent)} no mês` : `${formatBRL(spent)} de ${formatBRL(limit)}`}
                    </span>
                  </div>
                  {line && (
                    <>
                      <ProgressBar percent={line.percent} label={`${c.name}: ${line.percent}% do limite`} />
                      <p className={styles.budgetNote} data-over={line.overCents > 0 || undefined}>
                        {line.overCents > 0 ? `Passou ${formatBRL(line.overCents)}` : `Sobram ${formatBRL(line.leftCents)}`}
                      </p>
                    </>
                  )}
                </div>
                <Button variant="ghost" className={own.edit} onClick={() => setEditing(c)} aria-label={`${limit === null ? 'Definir limite de' : 'Mudar o limite de'} ${c.name}`}>
                  {limit === null ? 'Definir limite' : 'Mudar'}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={`Limite de ${editing?.name ?? ''}`}>
        {editing && <LimitForm key={editing.id} category={editing} current={limitOf(editing.id)} onClose={() => setEditing(null)} />}
      </Modal>
    </Card>
  )
}
