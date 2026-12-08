import { describe, expect, test } from 'vitest'
import {
  addMonthsToKey, closingDate, cycleRange, dayInMonth, dueDate, invoiceChoices, invoiceMonthByRule, invoiceMonthFor
} from '@core/cycle'
import { isISODate } from '@shared/dates'

test.each([['2027-01-09', '2027-01'], ['2027-01-10', '2027-02'], ['2027-01-11', '2027-02']])(
  'fechamento dia 10: compra em %s vai para a fatura que fecha em %s', (d, m) => expect(invoiceMonthByRule(d, 10)).toBe(m))
test('fechamento 31 em fevereiro e em mês de 30 dias usa o último dia', () => {
  expect(closingDate('2027-02', 31)).toBe('2027-02-28'); expect(closingDate('2028-02', 31)).toBe('2028-02-29')
  expect(closingDate('2027-04', 31)).toBe('2027-04-30')
  expect(invoiceMonthByRule('2027-02-27', 31)).toBe('2027-02'); expect(invoiceMonthByRule('2027-02-28', 31)).toBe('2027-03')
  expect(invoiceMonthByRule('2027-04-30', 31)).toBe('2027-05'); expect(invoiceMonthByRule('2027-03-30', 31)).toBe('2027-03')
})
test('vencimento antes do fechamento cai no mês seguinte', () => {
  expect(dueDate('2027-01', { closingDay: 25, dueDay: 5 })).toBe('2027-02-05')
  expect(dueDate('2027-01', { closingDay: 3, dueDay: 10 })).toBe('2027-01-10')
  expect(dueDate('2027-01', { closingDay: 10, dueDay: 10 })).toBe('2027-02-10')
  expect(dueDate('2027-02', { closingDay: 29, dueDay: 30 })).toBe('2027-03-30')
  expect(dueDate('2027-01', { closingDay: 25, dueDay: 31 })).toBe('2027-01-31')
})
test('dezembro para janeiro', () => {
  expect(invoiceMonthByRule('2026-12-15', 10)).toBe('2027-01')
  expect(dueDate('2026-12', { closingDay: 25, dueDay: 5 })).toBe('2027-01-05')
  expect(addMonthsToKey('2026-12', 1)).toBe('2027-01'); expect(addMonthsToKey('2027-01', -1)).toBe('2026-12')
})
test('29 de fevereiro', () => {
  expect(invoiceMonthByRule('2028-02-28', 29)).toBe('2028-02'); expect(invoiceMonthByRule('2028-02-29', 29)).toBe('2028-03')
  expect(closingDate('2028-02', 30)).toBe('2028-02-29')
})
test('mover para a anterior ou a seguinte atravessa o ano', () => {
  expect(invoiceChoices('2026-12-12', 10, [])).toEqual({ previous: '2026-12', rule: '2027-01', next: '2027-02' })
  expect(invoiceChoices('2027-01-05', 10, [])).toEqual({ previous: '2026-12', rule: '2027-01', next: '2027-02' })
})
test('anterior, regra e seguinte a partir do fechamento guardado', () => {
  const stored = [{ closeMonth: '2026-12', closingDate: '2026-12-20' }]   // o cartão passou a fechar no dia 10
  expect(invoiceChoices('2026-12-15', 10, stored)).toEqual({ previous: '2026-11', rule: '2026-12', next: '2027-01' })
  expect(invoiceChoices('2026-12-20', 10, stored)).toEqual({ previous: '2026-12', rule: '2027-01', next: '2027-02' })
})
test('fatura guardada com fechamento antigo vale até fechar', () => {
  const stored = [{ closeMonth: '2026-12', closingDate: '2026-12-20' }]   // o cartão passou a fechar no dia 10
  expect(invoiceMonthFor('2026-12-15', 10, stored)).toBe('2026-12')
  expect(invoiceMonthFor('2026-12-05', 10, stored)).toBe('2026-12')
  expect(invoiceMonthFor('2026-12-20', 10, stored)).toBe('2027-01')
})
test('ciclo da fatura', () => {
  expect(cycleRange('2027-01', 10, [])).toEqual({ from: '2026-12-10', to: '2027-01-09' })
  expect(cycleRange('2027-03', 31, [])).toEqual({ from: '2027-02-28', to: '2027-03-30' })
})
test('dayInMonth prende ao último dia; ciclo com fechamento no dia 1 termina na véspera, no mês anterior', () => {
  expect(dayInMonth('2027-02', 31)).toBe('2027-02-28'); expect(dayInMonth('2028-02', 30)).toBe('2028-02-29')
  expect(cycleRange('2027-03', 1, [])).toEqual({ from: '2027-02-01', to: '2027-02-28' })
  expect(cycleRange('2027-01', 1, [])).toEqual({ from: '2026-12-01', to: '2026-12-31' })
})
test('ciclo usa o fechamento guardado dos dois lados', () => {
  const stored = [{ closeMonth: '2026-12', closingDate: '2026-12-20' }, { closeMonth: '2027-01', closingDate: '2027-01-15' }]
  expect(cycleRange('2027-01', 10, stored)).toEqual({ from: '2026-12-20', to: '2027-01-14' })
})

// Propriedades: cada dia de 2027 e 2028 (bissexto).
const days: string[] = []
for (let d = '2027-01-01'; d <= '2028-12-31'; d = next(d)) days.push(d)
function next(d: string): string {
  const t = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) + 1))
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}
const months: string[] = []
for (let m = '2026-11'; m <= '2029-02'; m = addMonthsToKey(m, 1)) months.push(m)
const daysBetween = (a: string, b: string): number =>
  Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5)

describe.each([1, 10, 28, 29, 30, 31])('propriedades, fechamento dia %i', (closingDay) => {
  test('o calendário de teste cobre 731 dias', () => expect(days).toHaveLength(731))

  test('cada data cai em exatamente uma fatura, cujo fechamento é depois dela (ou é a seguinte da que já fechou)', () => {
    for (const d of days) {
      const m = invoiceMonthByRule(d, closingDay)
      expect(isISODate(closingDate(m, closingDay))).toBe(true)
      // a fatura escolhida ainda não fechou na data; a anterior já fechou (no dia ou antes)
      expect(closingDate(m, closingDay) > d, d).toBe(true)
      expect(closingDate(addMonthsToKey(m, -1), closingDay) <= d, d).toBe(true)
      // exatamente uma: nenhum outro mês satisfaz as duas condições
      const fits = months.filter((x) => closingDate(x, closingDay) > d && closingDate(addMonthsToKey(x, -1), closingDay) <= d)
      expect(fits, d).toEqual([m])
      // invoiceMonthFor sem guardadas concorda com a regra
      expect(invoiceMonthFor(d, closingDay, []), d).toBe(m)
      // o ciclo da fatura contém a data
      const { from, to } = cycleRange(m, closingDay, [])
      expect(from <= d && d <= to, d).toBe(true)
    }
  })

  test('fechamentos consecutivos crescem estritamente, sem pular nem repetir mês', () => {
    for (let i = 1; i < months.length; i++) {
      expect(addMonthsToKey(months[i - 1], 1)).toBe(months[i])
      expect(closingDate(months[i], closingDay) > closingDate(months[i - 1], closingDay)).toBe(true)
      expect(closingDate(months[i], closingDay).slice(0, 7)).toBe(months[i])
    }
    // as faturas das datas, em ordem, só avançam de mês em mês
    let prev = invoiceMonthByRule(days[0], closingDay)
    for (const d of days) {
      const m = invoiceMonthByRule(d, closingDay)
      expect(m === prev || m === addMonthsToKey(prev, 1), d).toBe(true)
      prev = m
    }
  })

  describe.each([1, 5, 10, 28, 31])('vencimento dia %i', (dueDay) => {
    test('depois do fechamento e a no máximo um mês dele', () => {
      for (const m of months) {
        const close = closingDate(m, closingDay)
        const due = dueDate(m, { closingDay, dueDay })
        expect(isISODate(due)).toBe(true)
        expect(due > close, m).toBe(true)
        expect(daysBetween(close, due), m).toBeLessThanOrEqual(31)
        expect(due.slice(8, 10) === dayInMonth(due.slice(0, 7), dueDay).slice(8, 10), m).toBe(true)
      }
    })
  })
})
