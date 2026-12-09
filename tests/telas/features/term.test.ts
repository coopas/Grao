import { describe, expect, test } from 'vitest'
import type { RecurrenceUnit } from '../../../src/shared/types'
import {
  generatedUntil, isTerm, nthCharge, TERM_TIMES_MAX, termDates, termEndedText, termInfo, termLeft, termLeftText, termLookup, termPreview,
  termTotal, termWords
} from '../../../src/renderer/features/recurrence-form/term'

// O prazo de uma conta fixa ("3 vezes"): a data da última, qual cobrança é cada uma ("2 de 3") e quanto falta,
// tudo contado pela agenda das contas fixas (o mesmo `occurrences` que gera as cobranças).

/** O espaço do "R$" é o inseparável do Intl: as frases comparam com espaço comum. */
const plain = (s: string | null) => s?.replace(/ /g, ' ') ?? null

const plan = (unit: RecurrenceUnit, every: number, startDate: string, endDate: string | null = null) => ({ unit, every, startDate, endDate })

describe('nthCharge: a data da n-ésima cobrança', () => {
  test('todo mês: 3 vezes a partir de 10/01 termina em 10/03; 1 vez é a própria primeira', () => {
    expect(nthCharge(plan('mes', 1, '2027-01-10'), 3)).toBe('2027-03-10')
    expect(nthCharge(plan('mes', 1, '2027-01-10'), 1)).toBe('2027-01-10')
  })

  test('dia 31: os meses curtos cobram no último dia, sem levar o dia preso adiante', () => {
    const s = plan('mes', 1, '2027-01-31')
    expect([1, 2, 3, 4].map((n) => nthCharge(s, n))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
    expect(nthCharge(plan('mes', 1, '2027-12-31'), 3)).toBe('2028-02-29')
  })

  test('a cada 3 meses, dia 30: fevereiro cobra no dia 28 e maio volta ao 30', () => {
    expect([1, 2, 3].map((n) => nthCharge(plan('mes', 3, '2026-11-30'), n))).toEqual(['2026-11-30', '2027-02-28', '2027-05-30'])
  })

  test('todo ano em 29/02: nos anos comuns, 28/02; no bissexto seguinte, 29/02 de novo', () => {
    const s = plan('ano', 1, '2028-02-29')
    expect(nthCharge(s, 2)).toBe('2029-02-28')
    expect(nthCharge(s, 5)).toBe('2032-02-29')
    expect(nthCharge(plan('ano', 2, '2027-06-15'), 3)).toBe('2031-06-15')
  })

  test('semana e dia, com "a cada"', () => {
    expect(nthCharge(plan('semana', 1, '2026-12-01'), 3)).toBe('2026-12-15')
    expect(nthCharge(plan('semana', 2, '2026-12-01'), 3)).toBe('2026-12-29')
    expect(nthCharge(plan('dia', 1, '2026-12-30'), 3)).toBe('2027-01-01')
    expect(nthCharge(plan('dia', 10, '2026-12-01'), 4)).toBe('2026-12-31')
  })

  test('prazos longos: 360 meses; 360 semanas', () => {
    expect(nthCharge(plan('mes', 1, '2027-01-10'), TERM_TIMES_MAX)).toBe('2056-12-10')
    expect(nthCharge(plan('semana', 1, '2027-01-04'), 360)).toBe('2033-11-21')
  })

  test('fora da faixa: 0, mais de 360, fração, agenda inválida, ou passando de 2999 → null', () => {
    const s = plan('mes', 1, '2027-01-10')
    expect(nthCharge(s, 0)).toBeNull()
    expect(nthCharge(s, 361)).toBeNull()
    expect(nthCharge(s, 1.5)).toBeNull()
    expect(nthCharge(s, Number.NaN)).toBeNull()
    expect(nthCharge(plan('mes', 0, '2027-01-10'), 3)).toBeNull()
    expect(nthCharge(plan('ano', 99, '2027-01-10'), 360)).toBeNull()
  })

  test('a n-ésima é sempre a última de `termDates` com esse fim, em cada unidade e "a cada"', () => {
    for (const unit of ['dia', 'semana', 'mes', 'ano'] as const) {
      for (const every of [1, 2, 7]) {
        for (const start of ['2027-01-31', '2028-02-29', '2026-12-15']) {
          for (const n of [1, 2, 3, 12, 37]) {
            const end = nthCharge(plan(unit, every, start), n)!
            const dates = termDates(plan(unit, every, start, end))!
            expect(dates).toHaveLength(n)
            expect(dates[n - 1]).toBe(end)
          }
        }
      }
    }
  })
})

describe('termInfo: qual cobrança é ("2 de 3")', () => {
  const loan = plan('mes', 1, '2026-11-10', '2027-01-10')

  test('cada data do prazo tem a sua posição; fora dele, ou sem fim, nada', () => {
    expect(termInfo(loan, '2026-11-10')).toEqual({ index: 1, total: 3 })
    expect(termInfo(loan, '2026-12-10')).toEqual({ index: 2, total: 3 })
    expect(termInfo(loan, '2027-01-10')).toEqual({ index: 3, total: 3 })
    expect(termInfo(loan, '2026-12-11')).toBeNull()
    expect(termInfo(loan, '2027-02-10')).toBeNull()
    expect(termInfo(plan('mes', 1, '2026-11-10'), '2026-12-10')).toBeNull()
    expect(termWords({ index: 2, total: 3 })).toBe('2 de 3')
  })

  test('fim que não cai num dia de cobrança (o "Encerrar" de uma data qualquer, "Até uma data" fora do dia): limite de data, sem "k de N"', () => {
    const limit = plan('mes', 1, '2026-11-10', '2027-01-25')
    expect(isTerm(limit)).toBe(false)
    expect(termInfo(limit, '2027-01-10')).toBeNull()
    expect(termDates(limit)).toBeNull()
    expect(isTerm(loan)).toBe(true)
    // Até uma data num dia de cobrança é prazo, como o número de vezes.
    expect(isTerm(plan('mes', 1, '2027-01-31', '2027-02-28'))).toBe(true)
    expect(isTerm(plan('semana', 2, '2026-12-01', '2026-12-08'))).toBe(false)
  })

  test('dia 31 em fevereiro: a cobrança presa ao último dia é reconhecida', () => {
    expect(termInfo(plan('mes', 1, '2027-01-31', '2027-03-31'), '2027-02-28')).toEqual({ index: 2, total: 3 })
  })

  test('a consulta da lista inteira (as telas): por conta fixa e data', () => {
    const term = termLookup([{ id: 1, ...loan }, { id: 2, ...plan('mes', 1, '2026-11-10') }])
    expect(term(1, '2026-12-10')).toEqual({ index: 2, total: 3 })
    expect(term(2, '2026-12-10')).toBeNull()
    expect(term(3, '2026-12-10')).toBeNull()
  })
})

describe('as frases', () => {
  const today = '2026-12-08'

  test('prévia: poucas datas uma a uma, muitas como "de … a …", com o total; uma só; sem valor, sem total', () => {
    expect(plain(termPreview(['2026-12-10', '2027-01-10', '2027-02-10'], 150_000, today))).toBe(
      '3 cobranças: 10 de dezembro, 10 de janeiro de 2027 e 10 de fevereiro de 2027. R$ 1.500,00 no total.'
    )
    expect(plain(termPreview(['2026-12-10'], 50_000, today))).toBe('Uma cobrança só, em 10 de dezembro.')
    const twelve = termDates(plan('mes', 1, '2027-01-10', '2027-12-10'))!
    expect(plain(termPreview(twelve, 600_000, today))).toBe('12 cobranças, de 10 de janeiro de 2027 a 10 de dezembro de 2027. R$ 6.000,00 no total.')
    expect(plain(termPreview(['2026-12-10', '2026-12-17'], null, today))).toBe('2 cobranças: 10 de dezembro e 17 de dezembro.')
    expect(plain(termPreview([], 100, today))).toBe('')
  })

  const loan = {
    ...plan('mes', 1, '2026-11-10', '2027-01-10'),
    generatedThrough: today,
    state: 'ativa' as const,
    amounts: [{ fromDate: '2026-11-10', amountCents: 50_000 }]
  }
  const none = new Set<string>()

  test('o que falta: o número, o total (com as mudanças de valor) e a última data', () => {
    expect(termLeft(loan, none, today)).toEqual(['2026-12-10', '2027-01-10'])
    expect(plain(termLeftText(loan, none, today))).toBe('Faltam 2 de 3 · R$ 1.000,00 até 10 de janeiro de 2027')
    expect(plain(termLeftText({ ...loan, generatedThrough: '2026-12-10' }, none, today))).toBe('Falta a última (3 de 3) · R$ 500,00 em 10 de janeiro de 2027')
    expect(plain(termLeftText({ ...loan, generatedThrough: null }, none, today))).toBe('3 cobranças · R$ 1.500,00 até 10 de janeiro de 2027')
    const raised = { ...loan, amounts: [...loan.amounts, { fromDate: '2027-01-01', amountCents: 60_000 }] }
    expect(termTotal(raised.amounts, termLeft(raised, none, today)!)).toBe(110_000)
    expect(plain(termLeftText(raised, none, today))).toBe('Faltam 2 de 3 · R$ 1.100,00 até 10 de janeiro de 2027')
    expect(plain(termLeftText({ ...loan, generatedThrough: '2027-01-10' }, none, today))).toBeNull()
    expect(plain(termLeftText({ ...loan, endDate: null }, none, today))).toBeNull()
  })

  test('o que falta não conta o que já tem lançamento: uma, duas (fora de ordem) pagas antes do dia; a apagada volta', () => {
    // A 2ª (10/12) paga antes do dia: falta só a última.
    expect(plain(termLeftText(loan, new Set(['2026-12-10']), today))).toBe('Falta a última (3 de 3) · R$ 500,00 em 10 de janeiro de 2027')
    // 4 vezes, a 2ª e a 4ª pagas antes do dia (a 3ª não): faltam 1, a 3ª.
    const four = { ...loan, endDate: '2027-02-10' }
    expect(termLeft(four, new Set(['2026-12-10', '2027-02-10']), today)).toEqual(['2027-01-10'])
    expect(plain(termLeftText(four, new Set(['2026-12-10', '2027-02-10']), today))).toBe('Falta a última (3 de 4) · R$ 500,00 em 10 de janeiro de 2027')
    // Paga antes do dia e depois apagada: sem linha, a geração a cobra de novo; conta.
    expect(termLeft(four, none, today)).toEqual(['2026-12-10', '2027-01-10', '2027-02-10'])
  })

  test('de onde conta (o mesmo ponto do nextDate da api): cursor; pausada, nunca antes de ontem; cursor ilegível, ontem', () => {
    expect(generatedUntil({ ...loan, generatedThrough: '2026-11-30' }, today)).toBe('2026-11-30')
    expect(generatedUntil({ ...loan, generatedThrough: '2026-11-30', state: 'pausada' }, today)).toBe('2026-12-07')
    expect(generatedUntil({ ...loan, generatedThrough: null }, today)).toBe('2026-11-09')
    expect(generatedUntil({ ...loan, generatedThrough: 'lixo' }, today)).toBe('2026-12-07')
    // Relógio voltado (cursor depois de hoje): como a api, conta depois do cursor.
    expect(generatedUntil({ ...loan, generatedThrough: '2026-12-20', state: 'pausada' }, today)).toBe('2026-12-20')
  })

  test('a prévia de um prazo diário longo escreve só as datas que mostra', () => {
    const daily = termDates(plan('dia', 1, '2027-01-01', '2999-12-31'))!
    expect(daily.length).toBeGreaterThan(300_000)
    expect(plain(termPreview(daily, null, today))).toBe(`${daily.length} cobranças, de 1º de janeiro de 2027 a 31 de dezembro de 2999.`)
  })

  test('como terminou: a última e a contagem; a de hoje; o fim ainda por vir (encerrada para hoje) fica com a frase de sempre', () => {
    expect(termEndedText(plan('mes', 1, '2026-09-10', '2026-11-10'), today)).toBe('Terminou em 10 de novembro (3 de 3)')
    expect(termEndedText(plan('mes', 1, '2026-10-08', '2026-12-08'), today)).toBe('A de hoje foi a última (3 de 3)')
    expect(termEndedText(plan('mes', 1, '2026-10-13', '2026-12-08'), today)).toBeNull()
    expect(termEndedText(plan('mes', 1, '2026-09-10'), today)).toBeNull()
  })
})
