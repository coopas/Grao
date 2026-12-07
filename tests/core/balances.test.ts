import { expect, test } from 'vitest'
import { accountBalance, totalBalance } from '@core/balances'
import { A, B, C, futuro, pendente, tx, txs } from './fixtures'

test('saldo soma receitas, subtrai despesas, move transferências', () => {
  // A: +620.000 salário, −8.640 mercado, −200.000 transferência para B
  expect(accountBalance(A, txs, '2026-12-31')).toBe(511_360)
  expect(accountBalance(B, txs, '2026-12-31')).toBe(200_000)
})
test('pendente não mexe no saldo', () => expect(accountBalance(A, [...txs, pendente], '2026-12-31')).toBe(511_360))
test('pago com data futura não entra no saldo de hoje', () => expect(accountBalance(A, [...txs, futuro], '2026-12-07')).toBe(accountBalance(A, txs, '2026-12-07')))
test('lançamento na própria data asOf entra; no dia seguinte não', () => {
  const t = tx({ kind: 'despesa', date: '2026-12-07', amountCents: 1_000, accountId: A.id })
  expect(accountBalance(A, [t], '2026-12-07')).toBe(99_000)
  expect(accountBalance(A, [t], '2026-12-06')).toBe(100_000)
})
test('lançamento de outra conta não afeta o saldo', () => {
  expect(accountBalance(C, txs, '2026-12-31')).toBe(50_000)
})
test('sem lançamentos o saldo é o inicial', () => expect(accountBalance(A, [], '2026-12-31')).toBe(100_000))
test('total ignora conta arquivada', () => expect(totalBalance([A, B, C], txs, '2026-12-31')).toBe(711_360))
test('transferência entre conta ativa e arquivada conta só o lado ativo', () => {
  const saindo = tx({ kind: 'transferencia', date: '2026-12-10', amountCents: 10_000, accountId: A.id, destAccountId: C.id })
  const entrando = tx({ kind: 'transferencia', date: '2026-12-10', amountCents: 7_000, accountId: C.id, destAccountId: B.id })
  expect(totalBalance([A, C], [saindo], '2026-12-31')).toBe(90_000)
  expect(totalBalance([B, C], [entrando], '2026-12-31')).toBe(7_000)
})
test('total sem contas é zero', () => expect(totalBalance([], txs, '2026-12-31')).toBe(0))
