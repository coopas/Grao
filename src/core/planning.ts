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

// ---- Metas e caixinhas ----

/** Rendimento estimado de um mês: `saldo × taxa / 10 000`, para o centavo mais perto (meio sobe), em inteiros. A taxa
 * é em centésimos de ponto percentual (85 = 0,85% ao mês). Saldo zero ou abaixo: nada. A mesma conta do Rust
 * (`repo::goals::yield_cents`, com os mesmos vetores). */
export function yieldCents(balanceCents: number, yieldBp: number): number {
  if (!(balanceCents > 0) || !(yieldBp > 0)) return 0
  // saldo até MAX_CENTS (1e11) × taxa até 1 000: 1e14, dentro dos inteiros exatos do JavaScript.
  return Math.floor((balanceCents * yieldBp + 5_000) / 10_000)
}

/** "0,85" (ou "0.85", "1", "1,5%") → 85 centésimos de ponto; vazio → null; ilegível ou mais de 2 casas → NaN. */
export function parsePercentBp(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim()
  if (t === '') return null
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(t)
  if (!m) return Number.NaN
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
}

/** 85 → "0,85%"; 100 → "1%"; 150 → "1,5%". */
export function formatPercentBp(bp: number): string {
  const whole = Math.trunc(bp / 100)
  const frac = String(bp % 100).padStart(2, '0').replace(/0+$/, '')
  return frac ? `${whole},${frac}%` : `${whole}%`
}

/** Quantos meses de hoje até o mês da data alvo (o mês de hoje não conta; o da data conta). */
export function monthsUntil(today: string, target: string): number {
  const n = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7))
  return n(target) - n(today)
}

/** Como vai uma meta. */
export interface GoalProgress {
  /** O saldo em % do alvo, inteiro, para baixo (passa de 100 quando passou). */
  percent: number
  /** O que falta (zero quando bateu). */
  leftCents: number
  done: boolean
  /** Meses até o mês da data alvo; `null` sem data. */
  monthsLeft: number | null
  /**
   * Quanto guardar por mês para chegar na data (o que falta dividido pelos meses, arredondado para cima); `null` sem
   * data ou já batida; com a data no mês de hoje ou antes, tudo o que falta.
   */
  perMonthCents: number | null
}

export function goalProgress(balanceCents: number, goalCents: number, goalDate: string | null, today: string): GoalProgress {
  const saved = Math.max(0, balanceCents)
  const left = Math.max(0, goalCents - saved)
  const done = left === 0
  const monthsLeft = goalDate ? monthsUntil(today, goalDate) : null
  const perMonthCents = done || monthsLeft === null ? null : monthsLeft <= 0 ? left : Math.ceil(left / monthsLeft)
  return { percent: Math.floor((saved * 100) / goalCents), leftCents: left, done, monthsLeft, perMonthCents }
}

// ---- Meta de economia e reserva de emergência ----

/** A sobra do mês (entradas − saídas) contra a meta de economia. */
export function savingsProgress(incomeCents: number, expenseCents: number, goalCents: number): {
  savedCents: number; leftCents: number; done: boolean; percent: number
} {
  const saved = incomeCents - expenseCents
  const left = Math.max(0, goalCents - saved)
  return { savedCents: saved, leftCents: left, done: left === 0, percent: Math.max(0, Math.floor((saved * 100) / goalCents)) }
}

/** A média, para o centavo mais perto (meio sobe), em inteiros. */
function roundedMean(values: number[]): number {
  const sum = values.reduce((a, b) => a + b, 0)
  return Math.floor((2 * sum + values.length) / (2 * values.length))
}

/**
 * Quantos meses de gastos a reserva cobre, em décimos (42 = 4,2 meses), arredondado para baixo: reserva ÷ a média
 * das saídas dos meses dados. Sem gasto nos meses (média zero ou abaixo), `null`.
 */
export function reserveCoverage(reserveCents: number, monthlyExpenses: number[]): { averageCents: number; tenths: number | null } {
  if (monthlyExpenses.length === 0) return { averageCents: 0, tenths: null }
  const averageCents = roundedMean(monthlyExpenses)
  if (averageCents <= 0) return { averageCents, tenths: null }
  return { averageCents, tenths: Math.max(0, Math.floor((reserveCents * 10) / averageCents)) }
}

/** 42 → "4,2"; 40 → "4"; 5 → "0,5". */
export function formatTenths(tenths: number): string {
  return tenths % 10 === 0 ? String(tenths / 10) : `${Math.floor(tenths / 10)},${tenths % 10}`
}

// ---- Previsto para o fim do mês ----

/** As parcelas do previsto: o saldo de hoje das contas, mais o que entra, menos o que sai até o fim do mês. */
export interface MonthEndForecast {
  accountsCents: number
  toReceiveCents: number
  toPayCents: number
  /** O resultado: abaixo de zero, faltam. */
  resultCents: number
  /** O que as pessoas devem até o fim do mês (só o que é dívida, sem os créditos). */
  peopleCents: number
  /** O resultado se as pessoas pagarem o que devem até o fim do mês. */
  withPeopleCents: number
}

/**
 * Previsto para o fim do mês: o saldo de hoje das contas (`accountsCents` do painel) + a receber até o fim do mês −
 * a pagar até o fim do mês (os números de "a pagar" e "a receber" do Início, `monthFigures`); e, à parte, o que as
 * pessoas devem até o fim do mês (`owedCents` de cada uma, só os positivos).
 */
export function monthEndForecast(
  d: { accountsCents: number; monthToReceiveCents: number; monthToPayCents: number },
  peopleOwed: number[] = []
): MonthEndForecast {
  const resultCents = d.accountsCents + d.monthToReceiveCents - d.monthToPayCents
  const peopleCents = peopleOwed.reduce((sum, c) => sum + Math.max(0, c), 0)
  return {
    accountsCents: d.accountsCents,
    toReceiveCents: d.monthToReceiveCents,
    toPayCents: d.monthToPayCents,
    resultCents,
    peopleCents,
    withPeopleCents: resultCents + peopleCents
  }
}

// ---- Parcelamentos em andamento ----

/** O total ainda a pagar em parcelas e quanto as parcelas somam por mês hoje. */
export function installmentTotals(plans: { remainingCents: number; installmentCents: number; current: number }[]): {
  remainingCents: number; monthlyCents: number
} {
  return plans.reduce(
    (t, p) => ({ remainingCents: t.remainingCents + p.remainingCents, monthlyCents: t.monthlyCents + p.installmentCents }),
    { remainingCents: 0, monthlyCents: 0 }
  )
}
