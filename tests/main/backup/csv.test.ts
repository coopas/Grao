import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../../../src/main/db/connection'
import { migrate } from '../../../src/main/db/migrate'
import { transactionsCsv } from '../../../src/main/backup/csv'
import { createAccount } from '../../../src/main/repo/accounts'
import { listCategories } from '../../../src/main/repo/categories'
import { createCard, ensureInvoice } from '../../../src/main/repo/cards'
import { createRecurrence } from '../../../src/main/repo/recurrences'
import { allTransactions, createTransaction, payInvoice } from '../../../src/main/repo/transactions'
import { invoiceMonthFor } from '../../../src/core/cycle'
import { addDays } from '../../../src/shared/dates'
import { CARDS_TODAY, seedCardsDb } from './helpers'

// A planilha da entrega 2: as colunas da primeira entrega continuam no mesmo lugar e as novas vêm no fim.

const OLD_COLUMNS = 'data;tipo;situacao;descricao;categoria;conta;conta_destino;valor;etiquetas;observacao'
const HEADER = `${OLD_COLUMNS};cartao;fatura;parcela;total_parcelas_restantes;fatura_movida;conta_fixa`
const COLUMN_COUNT = HEADER.split(';').length

/**
 * Leitor RFC 4180 estrito (com ";" no lugar da vírgula): campo entre aspas com "" para aspas; fora de
 * aspas, nada de aspas nem de quebra de linha; cada registro termina em CRLF. Lança no que não for isso.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let i = 0
  while (i < text.length) {
    const row: string[] = []
    for (;;) {
      let field = ''
      if (text[i] === '"') {
        i++
        for (;;) {
          if (i >= text.length) throw new Error('aspas sem fechar')
          if (text[i] === '"') {
            if (text[i + 1] === '"') { field += '"'; i += 2; continue }
            i++
            break
          }
          field += text[i++]
        }
        if (i < text.length && text[i] !== ';' && text.slice(i, i + 2) !== '\r\n') throw new Error(`lixo depois das aspas em ${i}`)
      } else {
        while (i < text.length && text[i] !== ';' && text.slice(i, i + 2) !== '\r\n') {
          if (text[i] === '"' || text[i] === '\n' || text[i] === '\r') throw new Error(`caractere ${JSON.stringify(text[i])} fora de aspas em ${i}`)
          field += text[i++]
        }
      }
      row.push(field)
      if (text[i] === ';') { i++; continue }
      if (text.slice(i, i + 2) === '\r\n') { i += 2; break }
      if (i >= text.length) throw new Error('último registro sem CRLF')
    }
    rows.push(row)
  }
  return rows
}

let db: Db
const lines = () => transactionsCsv(db).slice(1).split('\r\n')

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  db = openDb(':memory:')
  migrate(db)
  seedCardsDb(db)
})
afterAll(() => vi.restoreAllMocks())

describe('csv com cartões, parcelas e contas fixas', () => {
  test('colunas da primeira entrega no mesmo lugar; as novas no fim', () => {
    expect(lines()[0]).toBe(HEADER)
    expect(HEADER.startsWith(`${OLD_COLUMNS};`)).toBe(true)
    // Linha de conta, sem nada de cartão: as colunas novas vazias.
    expect(lines()).toContain('03/11/2026;despesa;pago;Padaria;Mercado;Conta;;-15,00;casa;;;;;;;')
  })

  test('csv: compra parcelada e pagamento', () => {
    // Parcela: o cartão, a fatura em que cai, "k/n" e o total do grupo.
    expect(transactionsCsv(db)).toContain(';-33,34;')
    expect(transactionsCsv(db)).not.toMatch(/;\d{1,2}\/\d{1,2};/) // "k/n" o Excel leria como data
    expect(lines()).toContain('20/11/2026;despesa;pago;Fone;Mercado;;;-33,34;eletrônicos;;Nubank;12/2026;1 de 3;-100,00;;')
    expect(lines()).toContain('20/12/2026;despesa;pago;Fone;Mercado;;;-33,33;eletrônicos;;Nubank;01/2027;2 de 3;-100,00;;')
    // Pagamento de fatura: a conta que paga E o cartão que recebe, com a fatura paga.
    expect(lines()).toContain('25/11/2026;transferencia;pago;Pagamento da fatura · Nubank;;Conta;;50,00;;;Nubank;11/2026;;;;')
    expect(lines()).toContain('02/12/2026;transferencia;pago;Pagamento da fatura · Nubank;;Poupança;;10,00;;;Nubank;12/2026;;;;')
  })

  test('grupo com parcelas apagadas: "k de n" de cada uma e o total das que sobraram', () => {
    const cadeira = lines().filter((l) => l.includes(';Cadeira;'))
    expect(cadeira).toEqual([
      '15/10/2026;despesa;pago;Cadeira;Mercado;;;-100,00;;;Inter;10/2026;1 de 4;-200,00;;',
      '15/11/2026;despesa;pago;Cadeira;Mercado;;;-100,00;;;Inter;11/2026;2 de 4;-200,00;;'
    ])
  })

  test('compra movida de fatura, estorno e cartão arquivado', () => {
    expect(lines()).toContain('08/11/2026;despesa;pago;Tênis;Mercado;;;-80,00;;;Nubank;12/2026;;;sim;')
    expect(lines()).toContain('12/11/2026;receita;pago;Estorno;Reembolso;;;20,00;;;Nubank;12/2026;;;;')
    expect(lines()).toContain('02/09/2026;despesa;pago;No velho;Mercado;;;-30,00;;;Velho;10/2026;;;;')
  })

  test('cobranças de contas fixas levam o nome da conta fixa, em conta e no cartão', () => {
    expect(lines()).toContain('05/12/2026;despesa;pago;Aluguel;Aluguel;Conta;;-1500,00;;;;;;;;Aluguel')
    expect(lines()).toContain('15/11/2026;despesa;pendente;Luz;Aluguel;Conta;;-180,00;;;;;;;;Luz')
    expect(lines()).toContain('07/11/2026;despesa;pago;Streaming;Aluguel;;;-39,90;;;Nubank;11/2026;;;;Streaming')
    // A cobrança da conta fixa excluída ficou sem ela (a linha paga continua, desligada).
    expect(lines().some((l) => l.endsWith(';Some'))).toBe(false)
  })

  test('nome de cartão e de conta fixa começando com =, +, - ou @ ganha apóstrofo', () => {
    const conta = createAccount(db, { name: 'Outra', type: 'corrente', initialBalanceCents: 0 })
    const mercado = listCategories(db).find((c) => c.name === 'Mercado')!
    const card = createCard(db, { name: '=HIPERLINK("x")', limitCents: 0, closingDay: 5, dueDay: 15, payAccountId: conta.id, artKey: null })
    createTransaction(db, {
      kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 100, accountId: null, cardId: card.id,
      destAccountId: null, categoryId: mercado.id, description: 'x', notes: '', tags: []
    })
    createRecurrence(db, {
      kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: mercado.id, description: '-Fixa',
      notes: '', unit: 'mes', every: 1, startDate: '2026-12-01', endDate: null, auto: true, amountCents: 100
    }, CARDS_TODAY)
    const csv = transactionsCsv(db)
    expect(csv).toContain(`;"'=HIPERLINK(""x"")";`)
    expect(csv).toContain(";'-Fixa\r\n")
    expect(csv).not.toMatch(/;=HIPERLINK/)
  })

  test('fórmula depois de espaços e nas formas de largura total também ganha apóstrofo, também nas colunas novas', () => {
    const conta = createAccount(db, { name: 'Outra', type: 'corrente', initialBalanceCents: 0 })
    const mercado = listCategories(db).find((c) => c.name === 'Mercado')!
    const card = createCard(db, { name: '＋Cartão', limitCents: 0, closingDay: 5, dueDay: 15, payAccountId: conta.id, artKey: null })
    const base = {
      kind: 'despesa' as const, status: 'pago' as const, date: '2026-12-01', amountCents: 100, accountId: conta.id, cardId: null,
      destAccountId: null, categoryId: mercado.id, tags: []
    }
    createTransaction(db, { ...base, description: 'espaço', notes: '  =1+1' })
    createTransaction(db, { ...base, description: 'arroba', notes: ' @x' })
    createTransaction(db, { ...base, description: '＝SOMA(A1)', notes: '－2' })
    createTransaction(db, { ...base, accountId: null, cardId: card.id, description: 'no cartão', notes: '' })
    createRecurrence(db, { ...base, cardId: null, description: '＠Fixa', notes: '', unit: 'mes', every: 1, startDate: '2026-12-01',
      endDate: null, auto: true, amountCents: 100 }, CARDS_TODAY)
    const rows = parseCsv(transactionsCsv(db).slice(1))
    const by = (d: string) => rows.find((r) => r[3] === d)!
    expect(by('espaço')[9]).toBe("'  =1+1")
    expect(by('arroba')[9]).toBe("' @x")
    expect(by("'＝SOMA(A1)")[9]).toBe("'－2")
    expect(by('no cartão')[10]).toBe("'＋Cartão")
    expect(by("'＠Fixa")[15]).toBe("'＠Fixa")
    // Texto comum, mesmo com espaço na frente ou sinal no meio, fica como está.
    expect(by('Padaria')[3]).toBe('Padaria')
  })

  test('o leitor de teste é estrito de verdade', () => {
    expect(parseCsv('a;"b""c";d\r\n')).toEqual([['a', 'b"c', 'd']])
    expect(() => parseCsv('a;b"c\r\n')).toThrow()
    expect(() => parseCsv('a;b\nc\r\n')).toThrow()
    expect(() => parseCsv('a;"b"x\r\n')).toThrow()
    expect(() => parseCsv('a;"b\r\n')).toThrow()
    expect(() => parseCsv('a;b')).toThrow()
  })

  test('um leitor RFC 4180 estrito lê o arquivo inteiro, com separador, aspas, quebras de linha e emoji nos textos', () => {
    const conta = createAccount(db, { name: 'Conta; "a da casa"', type: 'corrente', initialBalanceCents: 0 })
    const mercado = listCategories(db).find((c) => c.name === 'Mercado')!
    const texts = ['a;b;c', 'disse "oi"', 'linha 1\r\nlinha 2\nlinha 3\rfim', 'grão 🌱 açaí 🍇', '=1+1', '"', ';', ' espaço ']
    for (const description of texts) {
      createTransaction(db, {
        kind: 'despesa', status: 'pago', date: '2026-12-07', amountCents: 123, accountId: conta.id, cardId: null,
        destAccountId: null, categoryId: mercado.id, description, notes: description, tags: [description.replace(/[\r\n]/g, ' ')]
      })
    }
    const csv = transactionsCsv(db)
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const rows = parseCsv(csv.slice(1))
    expect(rows[0].join(';')).toBe(HEADER)
    for (const r of rows) expect(r).toHaveLength(COLUMN_COUNT)
    expect(rows).toHaveLength(allTransactions(db).length + 1)
    const mine = rows.filter((r) => r[5] === 'Conta; "a da casa"')
    // `createTransaction` tira os espaços das pontas da descrição.
    const expected = texts.map((t) => (/^[=+\-@\t\r]/.test(t) ? `'${t}` : t.trim()))
    expect(mine.map((r) => r[3]).sort()).toEqual(expected.sort())
    expect(mine.find((r) => r[3] === 'grão 🌱 açaí 🍇')![9]).toBe('grão 🌱 açaí 🍇')
    expect(mine.find((r) => r[3].startsWith('linha 1'))![9]).toBe('linha 1\r\nlinha 2\nlinha 3\rfim')
  })
})

test('10.000 lançamentos com cartões, parcelas e pagamentos: a planilha sai dentro do limite das leituras completas', () => {
  const big = openDb(':memory:')
  migrate(big)
  const conta = createAccount(big, { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  const mercado = listCategories(big).find((c) => c.name === 'Mercado')!
  const cards = [
    createCard(big, { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null }),
    createCard(big, { name: 'Inter', limitCents: 800_000, closingDay: 28, dueDay: 5, payAccountId: conta.id, artKey: null })
  ]
  big.transaction(() => {
    const start = '2024-12-16'
    for (let i = 0; i < 6_000; i++) {
      big.run(
        `INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
         VALUES ('despesa', ?, ?, ?, ?, ?, 'Compra; "x"', '')`,
        i % 50 === 0 ? 'pendente' : 'pago', addDays(start, i % 730), 1_000 + (i % 97), conta.id, mercado.id
      )
    }
    for (let i = 0; i < 3_700; i++) {
      const card = cards[i % 2]
      const date = addDays(start, (i * 7) % 730)
      const inv = ensureInvoice(big, card.id, invoiceMonthFor(date, card.closingDay, []))
      big.run(
        `INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id, description, notes)
         VALUES ('despesa', 'pago', ?, ?, ?, ?, ?, 'Cartão', '')`,
        date, 500 + (i % 53), card.id, inv.id, mercado.id
      )
    }
  })
  for (let i = 0; i < 25; i++) {
    createTransaction(big, {
      kind: 'despesa', status: 'pago', date: addDays('2025-01-01', i * 20), amountCents: 12_000, accountId: null, cardId: cards[i % 2].id,
      destAccountId: null, categoryId: mercado.id, description: 'Parcelada', notes: '', tags: [], installments: 12
    })
  }
  const inv = ensureInvoice(big, cards[0].id, '2026-11')
  payInvoice(big, { cardId: cards[0].id, invoiceId: inv.id, accountId: conta.id, amountCents: 1_000, date: '2026-11-25' }, '2026-12-15')
  const n = big.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions')!.n
  expect(n).toBeGreaterThanOrEqual(10_000)
  transactionsCsv(big) // aquece
  const t0 = performance.now()
  const csv = transactionsCsv(big)
  const ms = performance.now() - t0
  expect(csv.split('\r\n').length).toBe(n + 2) // cabeçalho, linhas e o fim
  expect(ms).toBeLessThan(1500) // o mesmo limite do painel, que também lê todos os lançamentos
  big.close()
})
