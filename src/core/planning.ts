import type { Budget, Category } from '@shared/types'

// Regras do planejamento (orçamento por categoria, metas, meta de economia, reserva e previsões): só contas em
// centavos inteiros, sem DOM. A tela lê daqui; os números de entrada vêm da API.

/** Uma categoria com limite no mês: quanto foi gasto, quanto sobra ou quanto passou. */
export interface BudgetLine {
  categoryId: number
  name: string
  artKey: string | null
  limitCents: number
  /** O gasto do mês (despesas menos estornos no cartão, subcategorias na mãe), como o gráfico do Início. */
  spentCents: number
  /** O que sobra do limite (zero quando passou). */
  leftCents: number
  /** Quanto passou do limite (zero quando não passou). */
  overCents: number
  /** O gasto em % do limite, inteiro e arredondado para baixo (passa de 100 quando passou). */
  percent: number
}

/**
 * As linhas do orçamento do mês: uma por limite de categoria principal de despesa ativa, com o gasto do mês
 * (`spending`, o `byCategory` do painel do mês). Gasto abaixo de zero (só estornos) conta como zero. Ordem: as mais
 * perto de estourar primeiro; no empate, pelo nome.
 */
export function budgetLines(budgets: Budget[], spending: { categoryId: number; cents: number }[], categories: Category[]): BudgetLine[] {
  const lines: BudgetLine[] = []
  for (const b of budgets) {
    const c = categories.find((x) => x.id === b.categoryId)
    if (!c || c.kind !== 'despesa' || c.parentId !== null || c.archived || !(b.limitCents > 0)) continue
    const spent = Math.max(0, spending.find((s) => s.categoryId === b.categoryId)?.cents ?? 0)
    lines.push({
      categoryId: c.id,
      name: c.name,
      artKey: c.artKey,
      limitCents: b.limitCents,
      spentCents: spent,
      leftCents: Math.max(0, b.limitCents - spent),
      overCents: Math.max(0, spent - b.limitCents),
      percent: Math.floor((spent * 100) / b.limitCents)
    })
  }
  return lines.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name, 'pt-BR'))
}

/** A soma das linhas: limite, gasto e o que passou ao todo. */
export function budgetTotals(lines: BudgetLine[]): { limitCents: number; spentCents: number; overCents: number } {
  return lines.reduce(
    (t, l) => ({ limitCents: t.limitCents + l.limitCents, spentCents: t.spentCents + l.spentCents, overCents: t.overCents + l.overCents }),
    { limitCents: 0, spentCents: 0, overCents: 0 }
  )
}
