import { describe, expect, test } from 'vitest'
import { isCardArt, validateAccount, validateCard, validatePayment, validateTransaction } from '../../../src/shared/validate'
import { MAX_CENTS } from '../../../src/shared/money'
import type { Account, Card, CardInput, Category, Invoice, PaymentInput, Transaction, TransactionInput } from '../../../src/shared/types'

// As contas, categorias e cartões que o banco de teste do TypeScript (`makeEnv` de tests/main/repo/fixtures.ts,
// mais o cartão "Velho" arquivado) dava a estes testes, copiados dele antes de o processo principal do 0.2 sair: as 32
// categorias da migração 1, três contas (a terceira arquivada) e dois cartões (o segundo arquivado).
const CATEGORIES: [string, Category['kind'], string][] = [
  ['Mercado', 'despesa', 'mercado'], ['Restaurante', 'despesa', 'restaurante'], ['Delivery', 'despesa', 'delivery'],
  ['Transporte', 'despesa', 'transporte'], ['Combustível', 'despesa', 'combustivel'], ['Carro', 'despesa', 'carro'],
  ['Moradia', 'despesa', 'moradia'], ['Aluguel', 'despesa', 'aluguel'], ['Contas de casa', 'despesa', 'contas-de-casa'],
  ['Internet e telefone', 'despesa', 'internet-telefone'], ['Saúde', 'despesa', 'saude'], ['Farmácia', 'despesa', 'farmacia'],
  ['Educação', 'despesa', 'educacao'], ['Lazer', 'despesa', 'lazer'], ['Viagem', 'despesa', 'viagem'],
  ['Assinaturas', 'despesa', 'assinaturas'], ['Compras', 'despesa', 'compras'], ['Roupas', 'despesa', 'roupas'],
  ['Pets', 'despesa', 'pets'], ['Presentes', 'despesa', 'presentes'], ['Cuidados pessoais', 'despesa', 'cuidados-pessoais'],
  ['Academia', 'despesa', 'academia'], ['Impostos e taxas', 'despesa', 'impostos-taxas'], ['Outros', 'despesa', 'outros-despesa'],
  ['Salário', 'receita', 'salario'], ['Freelance', 'receita', 'freelance'], ['Rendimentos', 'receita', 'rendimentos'],
  ['Presente recebido', 'receita', 'presente-recebido'], ['Reembolso', 'receita', 'reembolso'], ['Venda', 'receita', 'venda'],
  ['Aluguel recebido', 'receita', 'aluguel-recebido'], ['Outros', 'receita', 'outros-receita']
]
const categories: Category[] = CATEGORIES.map(([name, kind, art], i) => ({
  id: i + 1, name, kind, parentId: null, artKey: `categorias/${art}`, archived: false
}))
const conta: Account = { id: 1, name: 'Conta', type: 'corrente', initialBalanceCents: 0, archived: false }
const destino: Account = { id: 2, name: 'Poupança', type: 'poupanca', initialBalanceCents: 0, archived: false }
const arquivadaId = 3
const accounts: Account[] = [conta, destino, { id: arquivadaId, name: 'Antiga', type: 'dinheiro', initialBalanceCents: 0, archived: true }]
const cartao: Card = { id: 1, name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null, archived: false }
const arquivado: Card = { id: 2, name: 'Velho', limitCents: 0, closingDay: 5, dueDay: 15, payAccountId: null, artKey: null, archived: true }
const byName = (name: string, kind: Category['kind']) => categories.find((c) => c.name === name && c.kind === kind)!
const mercado = byName('Mercado', 'despesa')
const salarioId = byName('Salário', 'receita').id
const reembolso = byName('Reembolso', 'receita')
const despesa: TransactionInput = {
  kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1500, accountId: conta.id, cardId: null,
  destAccountId: null, categoryId: mercado.id, description: 'Padaria do bairro', notes: '', tags: []
}
const transf: TransactionInput = {
  kind: 'transferencia', status: 'pago', date: '2026-12-02', amountCents: 5000, accountId: conta.id, cardId: null,
  destAccountId: destino.id, categoryId: null, description: 'Reserva', notes: '', tags: []
}
const compra: TransactionInput = {
  kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 30_000, accountId: null, cardId: cartao.id,
  destAccountId: null, categoryId: mercado.id, description: 'Fone de ouvido', notes: '', tags: []
}
const ctx = { accounts, categories, cards: [cartao, arquivado] }
const cartaoInput: CardInput = { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null }
const gravada: Transaction = {
  ...compra, id: 1, destCardId: null, invoiceId: 1, invoiceMoved: false, installment: null, recurrence: null
}

describe('validateTransaction', () => {
  test('transferência para a mesma conta', () => expect(validateTransaction({ ...transf, destAccountId: conta.id }, ctx)).toContain('destino'))
  test('despesa com categoria de receita', () => expect(validateTransaction({ ...despesa, categoryId: salarioId }, ctx)).toContain('categoria'))
  test('conta arquivada', () => expect(validateTransaction({ ...despesa, accountId: arquivadaId }, ctx)).toContain('conta'))
  test.each([0, -1, 1.5, MAX_CENTS + 1, NaN])('valor %s inválido', (v) => expect(validateTransaction({ ...despesa, amountCents: v }, ctx)).toContain('valor'))
  test('lançamento válido', () => expect(validateTransaction(despesa, ctx)).toEqual([]))
  test('sem conta e sem cartão', () => expect(validateTransaction({ ...despesa, accountId: null }, ctx)).toContain('conta'))
  test('transferência válida', () => expect(validateTransaction(transf, ctx)).toEqual([]))
  test.each(['0001-01-01', '1899-12-31', '3000-01-01', '9999-12-31'])('data %s fora de 1900–2999', (d) =>
    expect(validateTransaction({ ...despesa, date: d }, ctx)).toContain('data'))
  test.each(['1900-01-01', '2999-12-31'])('data %s no limite vale', (d) => expect(validateTransaction({ ...despesa, date: d }, ctx)).toEqual([]))
  test('data inexistente', () => expect(validateTransaction({ ...despesa, date: '2026-02-30' }, ctx)).toContain('data'))
  test('transferência com categoria', () => expect(validateTransaction({ ...transf, categoryId: despesa.categoryId }, ctx)).toContain('categoria'))
  test('transferência sem destino ou com destino arquivado', () => {
    expect(validateTransaction({ ...transf, destAccountId: null }, ctx)).toContain('destino')
    expect(validateTransaction({ ...transf, destAccountId: arquivadaId }, ctx)).toContain('destino')
  })
  test('despesa com destino', () => expect(validateTransaction({ ...despesa, destAccountId: conta.id }, ctx)).toContain('destino'))
  test('despesa sem categoria', () => expect(validateTransaction({ ...despesa, categoryId: null }, ctx)).toContain('categoria'))
  test('descrição: 140 aparada vale, 141 não', () => {
    expect(validateTransaction({ ...despesa, description: ` ${'a'.repeat(140)} ` }, ctx)).toEqual([])
    expect(validateTransaction({ ...despesa, description: 'a'.repeat(141) }, ctx)).toContain('descricao')
  })
})

describe('validateTransaction com lançamento gravado', () => {
  test('conta arquivada igual à gravada é aceita; outra arquivada não', () => {
    const stored = { ...despesa, id: 1, accountId: arquivadaId, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null }
    expect(validateTransaction({ ...stored }, { ...ctx, stored })).toEqual([])
    expect(validateTransaction({ ...despesa, accountId: arquivadaId }, ctx)).toContain('conta')
  })
})

describe('validateTransaction no cartão', () => {
  test('compra e estorno válidos (o estorno leva uma categoria de despesa: abate o gasto dela)', () => {
    expect(validateTransaction(compra, ctx)).toEqual([])
    expect(validateTransaction({ ...compra, kind: 'receita' }, ctx)).toEqual([])
    expect(validateTransaction({ ...compra, installments: 24, invoiceMonth: '2027-01' }, ctx)).toEqual([])
  })
  test('estorno novo com categoria de receita é recusado; o já gravado com ela continua valendo ao editar e ao desfazer', () => {
    expect(validateTransaction({ ...compra, kind: 'receita', categoryId: reembolso.id }, ctx)).toEqual(['categoria'])
    const stored = { ...compra, kind: 'receita' as const, categoryId: reembolso.id, id: 1, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null }
    expect(validateTransaction({ ...compra, kind: 'receita', categoryId: reembolso.id, amountCents: 900 }, { ...ctx, stored })).toEqual([])
    // Receita em conta continua com categoria de receita.
    expect(validateTransaction({ ...despesa, kind: 'receita', categoryId: salarioId }, ctx)).toEqual([])
    expect(validateTransaction({ ...despesa, kind: 'receita', categoryId: compra.categoryId }, ctx)).toEqual(['categoria'])
  })
  test('despesa com conta e cartão, ou sem nenhum', () => {
    expect(validateTransaction({ ...compra, accountId: conta.id }, ctx)).toContain('conta')
    expect(validateTransaction({ ...compra, cardId: null }, ctx)).toContain('conta')
  })
  test('compra pendente no cartão', () => expect(validateTransaction({ ...compra, status: 'pendente' }, ctx)).toContain('cartao'))
  test('cartão inexistente', () => expect(validateTransaction({ ...compra, cardId: 9999 }, ctx)).toContain('cartao'))
  test('transferência não sai de cartão', () => expect(validateTransaction({ ...transf, accountId: null, cardId: cartao.id }, ctx)).toContain('conta'))
  test('parcelas: fora de 1..24, em conta, em receita ou na edição', () => {
    expect(validateTransaction({ ...compra, installments: 25 }, ctx)).toContain('parcelas')
    expect(validateTransaction({ ...despesa, installments: 2 }, ctx)).toContain('parcelas')
    expect(validateTransaction({ ...compra, kind: 'receita', installments: 2 }, ctx)).toContain('parcelas')
    expect(validateTransaction({ ...compra, installments: 3, amountCents: 2 }, ctx)).toContain('parcelas')
  })
  test('parcelas: zero, fracionária, ou mais de uma ao editar', () => {
    expect(validateTransaction({ ...compra, installments: 0 }, ctx)).toContain('parcelas')
    expect(validateTransaction({ ...compra, installments: 1.5 }, ctx)).toContain('parcelas')
    expect(validateTransaction({ ...compra, installments: 2 }, { ...ctx, stored: gravada })).toContain('parcelas')
    expect(validateTransaction({ ...compra, installments: 1 }, { ...ctx, stored: gravada })).toEqual([])
    expect(validateTransaction({ ...despesa, installments: 1 }, ctx)).toEqual([])
  })
  test('fatura escolhida: só no cartão e no formato AAAA-MM', () => {
    expect(validateTransaction({ ...despesa, invoiceMonth: '2026-12' }, ctx)).toContain('fatura')
    for (const m of ['2026-13', '2026-1', '26-12', '2026-12-01', '1899-12']) expect(validateTransaction({ ...compra, invoiceMonth: m }, ctx)).toContain('fatura')
    expect(validateTransaction({ ...compra, invoiceMonth: null }, ctx)).toEqual([])
  })
  test('cartão arquivado vale só se já era o do lançamento', () => {
    expect(validateTransaction({ ...compra, cardId: arquivado.id }, ctx)).toContain('cartao')
    expect(validateTransaction({ ...compra, cardId: arquivado.id }, { ...ctx, stored: { ...gravada, cardId: arquivado.id } })).toEqual([])
  })
})

describe('validateCard', () => {
  test('válido, com e sem conta e arte', () => {
    expect(validateCard(cartaoInput, ctx)).toEqual([])
    expect(validateCard({ ...cartaoInput, payAccountId: null, artKey: 'contas/corrente', limitCents: 0 }, ctx)).toEqual([])
    expect(validateCard({ ...cartaoInput, limitCents: MAX_CENTS, closingDay: 31, dueDay: 1 }, ctx)).toEqual([])
  })
  test.each([['nome', { name: '' }], ['limite', { limitCents: -1 }], ['fechamento', { closingDay: 32 }], ['vencimento', { dueDay: 0 }], ['arte', { artKey: 'categorias/mercado' }]])(
    'cartão: %s', (code, patch) => expect(validateCard({ ...cartaoInput, ...patch } as CardInput, ctx)).toContain(code))
  test.each([
    ['nome', { name: '   ' }], ['nome', { name: 'a'.repeat(61) }], ['limite', { limitCents: 1.5 }], ['limite', { limitCents: MAX_CENTS + 1 }],
    ['limite', { limitCents: NaN }], ['fechamento', { closingDay: 0 }], ['fechamento', { closingDay: 10.5 }], ['vencimento', { dueDay: 32 }],
    ['vencimento', { dueDay: 2.5 }], ['conta', { payAccountId: 9999 }], ['conta', { payAccountId: arquivadaId }], ['arte', { artKey: 'contas/nada' }]
  ])('cartão: %s em %o', (code, patch) => expect(validateCard({ ...cartaoInput, ...patch } as CardInput, ctx)).toContain(code))
  test('arte: o logo de um banco da lista vale; fora da lista, não', () => {
    for (const ok of ['contas/poupanca', 'bancos/nubank', 'bancos/itau']) {
      expect(isCardArt(ok)).toBe(true)
      expect(validateCard({ ...cartaoInput, artKey: ok }, ctx)).toEqual([])
    }
    for (const bad of ['bancos/nao-existe', 'bancos/', 'bancos', 'categorias/mercado']) {
      expect(isCardArt(bad)).toBe(false)
      expect(validateCard({ ...cartaoInput, artKey: bad }, ctx)).toEqual(['arte'])
    }
  })
  test('fechamento e vencimento no mesmo dia valem (o vencimento cai no mês seguinte)', () =>
    expect(validateCard({ ...cartaoInput, closingDay: 30, dueDay: 30 }, ctx)).toEqual([]))
  test('conta arquivada vale só se já era a do cartão', () => {
    const stored: Card = { ...cartaoInput, id: 1, payAccountId: arquivadaId, archived: false }
    expect(validateCard({ ...cartaoInput, payAccountId: arquivadaId }, { ...ctx, stored })).toEqual([])
    expect(validateCard({ ...cartaoInput, payAccountId: arquivadaId }, { ...ctx, stored: { ...stored, payAccountId: conta.id } })).toContain('conta')
  })
})

describe('validatePayment', () => {
  const invoices: Invoice[] = [
    { id: 1, cardId: cartao.id, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
    { id: 2, cardId: arquivado.id, closeMonth: '2026-12', closingDate: '2026-12-05', dueDate: '2026-12-15' }
  ]
  const pctx = { ...ctx, invoices, today: '2026-12-15' }
  const ok: PaymentInput = { cardId: cartao.id, invoiceId: 1, accountId: conta.id, amountCents: 100, date: '2026-12-15' }
  test('válido, inclusive no limite do valor e em cartão arquivado', () => {
    expect(validatePayment(ok, pctx)).toEqual([])
    expect(validatePayment({ ...ok, amountCents: MAX_CENTS }, pctx)).toEqual([])
    expect(validatePayment({ ...ok, cardId: arquivado.id, invoiceId: 2 }, pctx)).toEqual([])
  })
  test.each([
    ['valor', { amountCents: 0 }], ['valor', { amountCents: 1.5 }], ['valor', { amountCents: MAX_CENTS + 1 }],
    ['data', { date: '2026-12-16' }], ['data', { date: '2026-02-30' }], ['data', { date: '1899-12-31' }],
    ['conta', { accountId: arquivadaId }], ['conta', { accountId: 9999 }],
    ['fatura', { invoiceId: 2 }], ['fatura', { invoiceId: 9999 }]
  ])('pagamento: %s em %o', (code, patch) => expect(validatePayment({ ...ok, ...patch } as PaymentInput, pctx)).toEqual([code]))
  test('cartão que não existe: a fatura também não é dele', () =>
    expect(validatePayment({ ...ok, cardId: 9999 }, pctx)).toEqual(['cartao', 'fatura']))
})

describe('validateAccount', () => {
  const ok = { name: 'Nubank', type: 'corrente', initialBalanceCents: -500 }
  test('válida, com saldo negativo', () => expect(validateAccount(ok)).toEqual([]))
  test('nome vazio, só espaços ou com mais de 60', () => {
    for (const name of ['', '   ', 'a'.repeat(61)]) expect(validateAccount({ ...ok, name })).toContain('nome')
    expect(validateAccount({ ...ok, name: 'a'.repeat(60) })).toEqual([])
  })
  test('tipo desconhecido', () => expect(validateAccount({ ...ok, type: 'x' })).toContain('tipo'))
  test('saldo fora do limite ou fracionário', () => {
    expect(validateAccount({ ...ok, initialBalanceCents: MAX_CENTS + 1 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: -MAX_CENTS - 1 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: 1.5 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: -MAX_CENTS })).toEqual([])
  })
})
