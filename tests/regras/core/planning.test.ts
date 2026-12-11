import { describe, expect, test } from 'vitest'
import type { Category } from '../../../src/shared/types'
import { budgetLines, budgetTotals } from '../../../src/core/planning'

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
