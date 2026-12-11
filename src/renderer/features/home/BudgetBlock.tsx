import { budgetLines, budgetTotals } from '@core/planning'
import { formatBRL } from '@shared/money'
import { go } from '../../nav'
import { useBudgets, useCategories, useDashboard } from '../../queries'
import { useToday } from '../../today'
import { monthWords } from '../agenda/monthWords'
import { BudgetRows } from '../planning/BudgetRows'
import { blockState, HomeBlock, MoreLink } from './HomeBlock'
import styles from './Home.module.css'

/** Quantas categorias o bloco mostra (as mais perto de estourar); o resto fica em Planejar. */
const SHOWN = 5

/**
 * "Orçamento do mês" no Início: só as categorias com limite, o gasto do mês de hoje (o do gráfico de gastos por
 * categoria) e o que sobra ou passou. Sem nenhum limite, o bloco não aparece.
 */
export function BudgetBlock({ className }: { className?: string }) {
  const today = useToday()
  const budgets = useBudgets()
  const { data: categories = [] } = useCategories()
  const month = useDashboard('mes', today, (budgets.data?.length ?? 0) > 0)
  if (!budgets.data || budgets.data.length === 0) return null
  const lines = budgetLines(budgets.data, month.data?.byCategory ?? [], categories)
  if (month.data && lines.length === 0) return null
  const totals = budgetTotals(lines)
  return (
    <HomeBlock
      title="Orçamento do mês"
      hint={monthWords(today.slice(0, 7), today)}
      state={{ ...blockState(month), pending: !month.data && !month.isError }}
      className={className}
      action={<MoreLink onClick={() => go('planejar')}>Planejar</MoreLink>}
    >
      <BudgetRows lines={lines.slice(0, SHOWN)} />
      {(lines.length > SHOWN || totals.overCents > 0) && (
        <p className={styles.quietNote}>
          {lines.length > SHOWN ? `E mais ${lines.length - SHOWN} em Planejar. ` : ''}
          {totals.overCents > 0 ? `No total, passou ${formatBRL(totals.overCents)}.` : ''}
        </p>
      )}
    </HomeBlock>
  )
}
