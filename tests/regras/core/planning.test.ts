import { describe, expect, test } from 'vitest'
import type { Category } from '../../../src/shared/types'
import {
  budgetLines, budgetTotals, formatPercentBp, installmentTotals, monthEndForecast, formatTenths, goalProgress, monthsUntil, parsePercentBp, reserveCoverage, savingsProgress, yieldCents
} from '../../../src/core/planning'

const cat = (id: number, name: string, over: Partial<Category> = {}): Category => ({
  id, name, kind: 'despesa', parentId: null, artKey: null, archived: false, ...over
})

describe('orçamento por categoria', () => {
  const categories = [
    cat(1, 'Mercado'),
    cat(2, 'Lazer'),
    cat(3, 'Feira', { parentId: 1 }),
    cat(4, 'Salário', { kind: 'receita' }),
    cat(5, 'Antiga', { archived: true }),
    cat(6, 'Roupas')
  ]

  test('gasto, sobra e o que passou, das mais perto de estourar para as outras', () => {
    const lines = budgetLines(
      [
        { categoryId: 1, limitCents: 80_000 },
        { categoryId: 2, limitCents: 20_000 },
        { categoryId: 6, limitCents: 30_000 }
      ],
      [
        { categoryId: 1, cents: 50_000 },
        { categoryId: 2, cents: 25_050 },
        { categoryId: 0, cents: 999 }
      ],
      categories
    )
    expect(lines.map((l) => [l.name, l.spentCents, l.leftCents, l.overCents, l.percent])).toEqual([
      ['Lazer', 25_050, 0, 5_050, 125],
      ['Mercado', 50_000, 30_000, 0, 62],
      ['Roupas', 0, 30_000, 0, 0]
    ])
    expect(budgetTotals(lines)).toEqual({ limitCents: 130_000, spentCents: 75_050, overCents: 5_050 })
  })

  test('só categoria principal de despesa ativa; gasto só de estorno conta como zero', () => {
    const lines = budgetLines(
      [
        { categoryId: 3, limitCents: 1000 },
        { categoryId: 4, limitCents: 1000 },
        { categoryId: 5, limitCents: 1000 },
        { categoryId: 9, limitCents: 1000 },
        { categoryId: 2, limitCents: 1000 }
      ],
      [{ categoryId: 2, cents: -300 }],
      categories
    )
    expect(lines).toEqual([
      { categoryId: 2, name: 'Lazer', artKey: null, limitCents: 1000, spentCents: 0, leftCents: 1000, overCents: 0, percent: 0 }
    ])
  })

  test('percentual inteiro, para baixo, sem float acumulado', () => {
    const [l] = budgetLines([{ categoryId: 1, limitCents: 3 }], [{ categoryId: 1, cents: 2 }], categories)
    expect(l.percent).toBe(66)
    const [m] = budgetLines([{ categoryId: 1, limitCents: 99_999_999_999 }], [{ categoryId: 1, cents: 99_999_999_998 }], categories)
    expect(m.percent).toBe(99)
  })
})

describe('metas e caixinhas', () => {
  test('rendimento: os mesmos vetores do Rust (repo::goals::tests::YIELD_VECTORS)', () => {
    const vectors: [number, number, number][] = [
      [100_000, 100, 1_000],
      [123_456, 85, 1_049],
      [10_050, 50, 50],
      [10_100, 50, 51],
      [1, 1, 0],
      [0, 100, 0],
      [-5_000, 100, 0],
      [99_999_999_999, 1_000, 10_000_000_000],
      [50_000, 0, 0]
    ]
    for (const [balance, bp, want] of vectors) expect([balance, bp, yieldCents(balance, bp)]).toEqual([balance, bp, want])
  })

  test('percentual em centésimos de ponto, sem float', () => {
    expect(parsePercentBp('0,85')).toBe(85)
    expect(parsePercentBp('0.5')).toBe(50)
    expect(parsePercentBp(' 1 % ')).toBe(100)
    expect(parsePercentBp('10')).toBe(1000)
    expect(parsePercentBp('')).toBeNull()
    expect(parsePercentBp('0,855')).toBeNaN()
    expect(parsePercentBp('abc')).toBeNaN()
    expect(formatPercentBp(85)).toBe('0,85%')
    expect(formatPercentBp(100)).toBe('1%')
    expect(formatPercentBp(150)).toBe('1,5%')
    expect(formatPercentBp(1005)).toBe('10,05%')
  })

  test('meses até a data alvo e quanto guardar por mês', () => {
    expect(monthsUntil('2026-12-11', '2027-12-31')).toBe(12)
    expect(monthsUntil('2026-12-11', '2026-12-31')).toBe(0)
    const g = goalProgress(250_000, 1_000_000, '2027-06-30', '2026-12-11')
    expect(g).toEqual({ percent: 25, leftCents: 750_000, done: false, monthsLeft: 6, perMonthCents: 125_000 })
    // Para cima: 7.500,00 em 7 meses.
    expect(goalProgress(250_000, 1_000_000, '2027-07-01', '2026-12-11').perMonthCents).toBe(107_143)
    // Data no mês de hoje ou já passada: tudo o que falta.
    expect(goalProgress(0, 10_000, '2026-11-30', '2026-12-11').perMonthCents).toBe(10_000)
    // Sem data: não diz por mês; batida: 100% ou mais, nada falta.
    expect(goalProgress(0, 10_000, null, '2026-12-11').perMonthCents).toBeNull()
    expect(goalProgress(12_000, 10_000, '2027-01-01', '2026-12-11')).toEqual({
      percent: 120, leftCents: 0, done: true, monthsLeft: 1, perMonthCents: null
    })
    // Saldo negativo conta como zero guardado.
    expect(goalProgress(-500, 10_000, null, '2026-12-11').percent).toBe(0)
  })
})

describe('meta de economia e reserva', () => {
  test('a sobra do mês contra a meta', () => {
    expect(savingsProgress(600_000, 450_000, 100_000)).toEqual({ savedCents: 150_000, leftCents: 0, done: true, percent: 150 })
    expect(savingsProgress(600_000, 560_000, 100_000)).toEqual({ savedCents: 40_000, leftCents: 60_000, done: false, percent: 40 })
    // Mês no vermelho: falta a meta inteira e mais o buraco; o percentual não fica abaixo de zero.
    expect(savingsProgress(100_000, 150_000, 100_000)).toEqual({ savedCents: -50_000, leftCents: 150_000, done: false, percent: 0 })
  })

  test('quantos meses a reserva cobre, em décimos', () => {
    // Média de 300, 330 e 360 = 330; 1.386 / 330 = 4,2.
    expect(reserveCoverage(138_600, [30_000, 33_000, 36_000])).toEqual({ averageCents: 33_000, tenths: 42 })
    // Média arredondada para o centavo mais perto: (1 + 2 + 2) / 3 = 1,67 → 2.
    expect(reserveCoverage(10, [1, 2, 2]).averageCents).toBe(2)
    expect(reserveCoverage(10_000, [0, 0, 0])).toEqual({ averageCents: 0, tenths: null })
    expect(reserveCoverage(10_000, [])).toEqual({ averageCents: 0, tenths: null })
    expect(reserveCoverage(-5_000, [1_000]).tenths).toBe(0)
    expect(formatTenths(42)).toBe('4,2')
    expect(formatTenths(40)).toBe('4')
    expect(formatTenths(5)).toBe('0,5')
  })
})

describe('previsto para o fim do mês', () => {
  test('saldo de hoje + a receber − a pagar; as pessoas à parte, só o que devem', () => {
    expect(monthEndForecast({ accountsCents: 300_000, monthToReceiveCents: 50_000, monthToPayCents: 120_000 }, [10_000, -2_000, 0])).toEqual({
      accountsCents: 300_000, toReceiveCents: 50_000, toPayCents: 120_000, resultCents: 230_000, peopleCents: 10_000, withPeopleCents: 240_000
    })
    // Faltam: o resultado abaixo de zero.
    expect(monthEndForecast({ accountsCents: 10_000, monthToReceiveCents: 0, monthToPayCents: 25_000 }).resultCents).toBe(-15_000)
  })
})

test('parcelamentos: o total que falta e quanto somam por mês', () => {
  expect(installmentTotals([
    { remainingCents: 60_006, installmentCents: 10_001, current: 4 },
    { remainingCents: 60_000, installmentCents: 10_000, current: 0 }
  ])).toEqual({ remainingCents: 120_006, monthlyCents: 20_001 })
  expect(installmentTotals([])).toEqual({ remainingCents: 0, monthlyCents: 0 })
})
