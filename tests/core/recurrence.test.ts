import { describe, expect, test } from 'vitest'
import { amountOn, dueForGeneration, monthlyTotal, nextOccurrence, occurrences, type Schedule } from '@core/recurrence'
import { addDays, addMonths, isISODate, monthKey } from '@shared/dates'

const mensal = (startDate: string, endDate: string | null = null): Schedule => ({ unit: 'mes', every: 1, startDate, endDate })
const due = (schedule: Schedule, generatedThrough: string | null, today: string, over: { paused?: boolean; blocked?: boolean } = {}) =>
  dueForGeneration({ schedule, generatedThrough, paused: false, blocked: false, ...over }, today)

test('dia 31 em mês de 30 dias e em fevereiro', () => {
  expect(occurrences(mensal('2027-01-31'), '2027-01-01', '2027-05-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  expect(occurrences(mensal('2028-01-31'), '2028-02-01', '2028-02-29')).toEqual(['2028-02-29'])
})
test('semanal, a cada 2 semanas, a cada 10 dias, a cada 3 meses, anual em 29/02', () => {
  expect(occurrences({ unit: 'semana', every: 1, startDate: '2026-12-01', endDate: null }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'])
  expect(occurrences({ unit: 'semana', every: 2, startDate: '2026-12-01', endDate: null }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-15', '2026-12-29'])
  expect(occurrences({ unit: 'dia', every: 10, startDate: '2026-12-25', endDate: null }, '2026-12-25', '2027-01-31')).toEqual(['2026-12-25', '2027-01-04', '2027-01-14', '2027-01-24'])
  expect(occurrences({ unit: 'mes', every: 3, startDate: '2026-11-30', endDate: null }, '2026-11-01', '2027-06-30')).toEqual(['2026-11-30', '2027-02-28', '2027-05-30'])
  expect(occurrences({ unit: 'ano', every: 1, startDate: '2028-02-29', endDate: null }, '2028-01-01', '2032-12-31')).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
})
test('data final é inclusiva', () => expect(occurrences(mensal('2027-01-10', '2027-03-10'), '2027-01-01', '2027-12-31')).toEqual(['2027-01-10', '2027-02-10', '2027-03-10']))
test('três meses fechado: exatamente três cobranças, cada uma na sua data', () =>
  expect(dueForGeneration({ schedule: mensal('2026-09-05'), generatedThrough: '2026-09-30', paused: false, blocked: false }, '2026-12-31'))
    .toEqual({ create: ['2026-10-05', '2026-11-05', '2026-12-05'], through: '2026-12-31' }))
test('relógio voltado: nada, e o cursor fica', () =>
  expect(dueForGeneration({ schedule: mensal('2026-09-05'), generatedThrough: '2026-12-31', paused: false, blocked: false }, '2026-12-20')).toEqual({ create: [], through: '2026-12-31' }))
test('primeira geração começa na data de início', () =>
  expect(dueForGeneration({ schedule: mensal('2026-12-05'), generatedThrough: null, paused: false, blocked: false }, '2026-12-07')).toEqual({ create: ['2026-12-05'], through: '2026-12-07' }))
test('pausada no meio do mês: a cobrança do período não vem nem depois de retomar', () => {
  const s = mensal('2026-10-20')
  const paused = dueForGeneration({ schedule: s, generatedThrough: '2027-01-15', paused: true, blocked: false }, '2027-01-25')
  expect(paused).toEqual({ create: [], through: '2027-01-25' })
  expect(dueForGeneration({ schedule: s, generatedThrough: paused.through, paused: false, blocked: false }, '2027-02-20').create).toEqual(['2027-02-20'])
})
test('bloqueada avança sem criar', () => expect(dueForGeneration({ schedule: mensal('2026-10-05'), generatedThrough: '2026-12-01', paused: false, blocked: true }, '2026-12-31')).toEqual({ create: [], through: '2026-12-31' }))
test('encerrada não passa da data final', () => expect(dueForGeneration({ schedule: mensal('2026-10-05', '2026-11-30'), generatedThrough: '2026-10-31', paused: false, blocked: false }, '2027-02-01').create).toEqual(['2026-11-05']))
test('valor a partir de uma data', () => {
  const steps = [{ fromDate: '2026-01-10', amountCents: 9_990 }, { fromDate: '2027-03-01', amountCents: 10_990 }]
  expect(amountOn(steps, '2027-02-10')).toBe(9_990); expect(amountOn(steps, '2027-03-10')).toBe(10_990)
})
test('próxima cobrança', () => {
  expect(nextOccurrence(mensal('2027-01-31'), '2027-02-01')).toBe('2027-02-28')
  expect(nextOccurrence(mensal('2027-01-31', '2027-02-28'), '2027-02-28')).toBeNull()
})
test('total do mês das contas fixas ativas', () => {
  const step = (c: number) => [{ fromDate: '2026-01-01', amountCents: c }]
  expect(monthlyTotal([
    { schedule: mensal('2026-01-10'), amounts: step(9_990), active: true },          // internet
    { schedule: mensal('2026-05-31'), amounts: step(5_590), active: true },          // streaming, 28/02
    { schedule: { unit: 'semana', every: 1, startDate: '2027-02-02', endDate: null }, amounts: step(2_000), active: true }, // 4 terças
    { schedule: mensal('2026-01-05'), amounts: step(3_000), active: false }], '2027-02')).toBe(23_580)
})

describe('mensal: uma cobrança por mês, sem deriva', () => {
  test.each(Array.from({ length: 31 }, (_, i) => i + 1))('início em %i/01/2027, 36 meses', (day) => {
    const start = `2027-01-${String(day).padStart(2, '0')}`
    const got = occurrences(mensal(start), '2027-01-01', '2029-12-31')
    expect(got).toHaveLength(36)
    got.forEach((d, k) => {
      const month = addMonths('2027-01-01', k)
      expect(monthKey(d)).toBe(monthKey(month))
      expect(isISODate(d)).toBe(true)
      const last = Number(addDays(addMonths(month, 1), -1).slice(8))
      expect(Number(d.slice(8))).toBe(Math.min(day, last))
    })
  })
  test('31 que cai em 28/02 volta ao 31 em março', () => {
    const got = occurrences(mensal('2027-01-31'), '2027-02-01', '2027-03-31')
    expect(got).toEqual(['2027-02-28', '2027-03-31'])
  })
  test('janela que começa no meio não muda as datas', () => {
    const all = occurrences(mensal('2027-01-31'), '2027-01-01', '2029-12-31')
    expect(occurrences(mensal('2027-01-31'), '2028-02-15', '2029-06-30')).toEqual(all.filter((d) => d >= '2028-02-15' && d <= '2029-06-30'))
  })
  test('janela antes do início ou invertida não devolve nada', () => {
    expect(occurrences(mensal('2027-01-31'), '2026-01-01', '2027-01-30')).toEqual([])
    expect(occurrences(mensal('2027-01-31'), '2027-05-01', '2027-04-01')).toEqual([])
  })
})

describe('dia e semana: sem pular nem repetir', () => {
  const gaps = (ds: string[]) => ds.slice(1).map((d, i) => Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8)) - Date.UTC(+ds[i].slice(0, 4), +ds[i].slice(5, 7) - 1, +ds[i].slice(8))) / 86_400_000))
  test.each([
    ['semana', 1, 7], ['semana', 3, 21], ['dia', 1, 1], ['dia', 10, 10], ['dia', 99, 99]
  ] as const)('%s a cada %i atravessa viradas de ano e horário de verão', (unit, every, gap) => {
    // cobre 2026-2029: viradas de ano, 29/02/2028 e as datas de troca de horário (mar, out/nov)
    const got = occurrences({ unit, every, startDate: '2026-12-29', endDate: null }, '2026-01-01', '2029-12-31')
    expect(got[0]).toBe('2026-12-29')
    expect(new Set(got).size).toBe(got.length)
    expect(gaps(got).every((g) => g === gap)).toBe(true)
    got.forEach((d) => expect(isISODate(d)).toBe(true))
  })
  test('janela no meio da série mantém a fase', () => {
    const s: Schedule = { unit: 'dia', every: 10, startDate: '2026-12-25', endDate: null }
    const all = occurrences(s, '2026-01-01', '2028-12-31')
    expect(occurrences(s, '2027-03-14', '2027-11-03')).toEqual(all.filter((d) => d >= '2027-03-14' && d <= '2027-11-03'))
  })
  test('a cada N meses e anual não acumulam o dia preso', () => {
    expect(occurrences({ unit: 'mes', every: 1, startDate: '2027-01-30', endDate: null }, '2027-01-01', '2027-04-30')).toEqual(['2027-01-30', '2027-02-28', '2027-03-30', '2027-04-30'])
    expect(occurrences({ unit: 'ano', every: 4, startDate: '2024-02-29', endDate: null }, '2024-01-01', '2036-12-31')).toEqual(['2024-02-29', '2028-02-29', '2032-02-29', '2036-02-29'])
  })
})

describe('geração: idempotente e monotônica', () => {
  const s = mensal('2026-09-05')
  test('chamar de novo com o cursor devolvido não cria nada', () => {
    const first = due(s, null, '2026-12-07')
    expect(first.create).toEqual(['2026-09-05', '2026-10-05', '2026-11-05', '2026-12-05'])
    expect(due(s, first.through, '2026-12-07')).toEqual({ create: [], through: '2026-12-07' })
  })
  test('dia posterior devolve superset do anterior, sem repetir', () => {
    const a = due(s, null, '2026-11-20')
    const b = due(s, null, '2026-12-20')
    expect(b.create).toEqual(expect.arrayContaining(a.create))
    const step = due(s, a.through, '2026-12-20')
    expect([...a.create, ...step.create]).toEqual(b.create)
  })
  test('hoje exatamente na data da cobrança já a cria; na véspera não', () => {
    expect(due(s, '2026-11-30', '2026-12-05').create).toEqual(['2026-12-05'])
    expect(due(s, '2026-11-30', '2026-12-04').create).toEqual([])
  })
  test('relógio voltado nunca cria o que uma chamada posterior não criaria', () => {
    const later = due(s, null, '2026-12-20')
    const back = due(s, later.through, '2026-11-10')
    expect(back).toEqual({ create: [], through: '2026-12-20' })
    // sem cursor, o dia anterior só cria o que o posterior também cria
    expect(later.create).toEqual(expect.arrayContaining(due(s, null, '2026-11-10').create))
    // e depois da volta o dia seguinte não duplica
    expect(due(s, back.through, '2026-12-21').create).toEqual([])
  })
  test('app fechado por 3 meses: exatamente 3 entradas, uma em cada data', () => {
    const r = due(mensal('2026-01-15'), '2026-10-20', '2027-01-20')
    expect(r.create).toEqual(['2026-11-15', '2026-12-15', '2027-01-15'])
  })
  test('pausa cobrindo parte do mês remove só as cobranças dentro dela', () => {
    const w = mensal('2027-01-10')
    // ativa até 31/01, pausada de 01/02 a 31/03 (o app abriu em 31/03 pausada), retomada e aberta em 30/04
    const a = due(w, null, '2027-01-31')
    const p = due(w, a.through, '2027-03-31', { paused: true })
    const r = due(w, p.through, '2027-04-30')
    expect([...a.create, ...p.create, ...r.create]).toEqual(['2027-01-10', '2027-04-10'])
  })
  test('pausa que começa no meio do mês: cobrança antes dela vem, depois não', () => {
    const w = mensal('2027-01-10')
    const a = due(w, '2026-12-31', '2027-01-20') // 10/01 criada antes de pausar
    expect(a.create).toEqual(['2027-01-10'])
    const p = due(w, a.through, '2027-02-09', { paused: true })
    expect(p.create).toEqual([])
    expect(due(w, p.through, '2027-02-10').create).toEqual(['2027-02-10'])
  })
  test('data final igual a uma data de cobrança: a cobrança entra, a seguinte não', () => {
    const w = mensal('2026-10-05', '2026-12-05')
    expect(due(w, null, '2027-06-01').create).toEqual(['2026-10-05', '2026-11-05', '2026-12-05'])
    expect(nextOccurrence(w, '2026-11-05')).toBe('2026-12-05')
    expect(nextOccurrence(w, '2026-12-05')).toBeNull()
    expect(due(w, '2026-12-05', '2027-06-01').create).toEqual([])
  })
  test('bloqueada e com relógio voltado mantém o cursor', () => {
    expect(due(s, '2026-12-31', '2026-12-01', { blocked: true })).toEqual({ create: [], through: '2026-12-31' })
    expect(due(s, '2026-12-31', '2026-12-01', { paused: true })).toEqual({ create: [], through: '2026-12-31' })
  })
})

describe('nextOccurrence', () => {
  test('estritamente depois; antes do início devolve o início', () => {
    expect(nextOccurrence(mensal('2027-01-10'), '2027-01-10')).toBe('2027-02-10')
    expect(nextOccurrence(mensal('2027-01-10'), '2026-06-01')).toBe('2027-01-10')
    expect(nextOccurrence(mensal('2027-01-31'), '2027-02-27')).toBe('2027-02-28')
    expect(nextOccurrence({ unit: 'semana', every: 2, startDate: '2026-12-01', endDate: null }, '2026-12-15')).toBe('2026-12-29')
  })
})

describe('amountOn', () => {
  const steps = [{ fromDate: '2027-06-01', amountCents: 300 }, { fromDate: '2026-01-10', amountCents: 100 }, { fromDate: '2027-03-01', amountCents: 200 }]
  test('no dia da mudança vale o novo; na véspera o anterior', () => {
    expect(amountOn(steps, '2027-03-01')).toBe(200)
    expect(amountOn(steps, '2027-02-28')).toBe(100)
    expect(amountOn(steps, '2027-06-01')).toBe(300)
    expect(amountOn(steps, '2027-05-31')).toBe(200)
    expect(amountOn(steps, '2026-01-10')).toBe(100)
  })
  test('passos fora de ordem e sem alterar a lista dada', () => {
    const copy = steps.map((x) => ({ ...x }))
    expect(amountOn(steps, '2030-01-01')).toBe(300)
    expect(steps).toEqual(copy)
  })
  test('antes do primeiro passo usa o primeiro', () => expect(amountOn(steps, '2020-01-01')).toBe(100))
})

describe('monthlyTotal', () => {
  test('usa o valor vigente em cada data e ignora inativas', () => {
    const amounts = [{ fromDate: '2026-01-01', amountCents: 1_000 }, { fromDate: '2027-02-15', amountCents: 1_500 }]
    expect(monthlyTotal([{ schedule: mensal('2026-01-10'), amounts, active: true }], '2027-02')).toBe(1_000)
    expect(monthlyTotal([{ schedule: mensal('2026-01-20'), amounts, active: true }], '2027-02')).toBe(1_500)
    expect(monthlyTotal([{ schedule: mensal('2026-01-20'), amounts, active: false }], '2027-02')).toBe(0)
  })
  test('respeita data final e início futuro', () => {
    const a = [{ fromDate: '2026-01-01', amountCents: 700 }]
    expect(monthlyTotal([{ schedule: mensal('2026-01-10', '2027-01-31'), amounts: a, active: true }], '2027-02')).toBe(0)
    expect(monthlyTotal([{ schedule: mensal('2027-03-10'), amounts: a, active: true }], '2027-02')).toBe(0)
  })
})
