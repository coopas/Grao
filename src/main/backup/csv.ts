import type { Transaction } from '@shared/types'
import type { Db } from '../db/connection'
import { listAccounts } from '../repo/accounts'
import { listCards, listInvoices } from '../repo/cards'
import { listCategories } from '../repo/categories'
import { allTransactions } from '../repo/transactions'

// Planilha dos lançamentos para pt-BR: UTF-8 com BOM (o Excel reconhece os acentos), separador ";",
// vírgula decimal, datas dd/mm/aaaa e linhas terminadas em CRLF.
//
// As colunas da primeira entrega ficam no mesmo lugar (planilhas já montadas sobre elas continuam
// valendo); as da entrega 2 vêm depois delas:
// - cartao: o cartão da compra ou do estorno, ou o que recebe o pagamento da fatura (a conta que paga
//   fica em `conta`);
// - fatura: o mês (mm/aaaa) em que fecha a fatura do lançamento (compra, estorno ou pagamento);
// - parcela: "k de n" (nunca "k/n", que o Excel lê como data);
// - total_parcelas_restantes: a soma das parcelas do grupo que ainda existem (as apagadas não entram; o
//   total original da compra não é guardado);
// - fatura_movida: "sim" se a pessoa mudou a compra de fatura;
// - conta_fixa: o nome da conta fixa (recorrência) que gerou o lançamento.

const COLUMNS = [
  'data', 'tipo', 'situacao', 'descricao', 'categoria', 'conta', 'conta_destino', 'valor', 'etiquetas', 'observacao',
  'cartao', 'fatura', 'parcela', 'total_parcelas_restantes', 'fatura_movida', 'conta_fixa'
]

/**
 * Começo que a planilha pode ler como fórmula: `=`, `+`, `-` ou `@`, mesmo depois de espaços, também nas
 * formas de largura total (U+FF1D, U+FF0B, U+FF0D, U+FF20), que algumas planilhas convertem; ou tabulação e
 * retorno de carro, que ela pode descartar antes de ler o "=".
 */
const FORMULA_START = /^(\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[\t\r])/

/** Célula de texto: neutraliza fórmula (apóstrofo na frente) e põe entre aspas o que precisa. */
function text(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value
  return quote(safe)
}

function quote(value: string): string {
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
/** 'AAAA-MM' → 'mm/aaaa'. */
const brMonth = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`

/** Centavos com vírgula decimal, sem separador de milhar; `negative` põe o sinal de menos. */
function cents(value: number, negative: boolean): string {
  const abs = Math.abs(value)
  const body = `${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`
  return negative ? `-${body}` : body
}

/** Valor do lançamento: despesa negativa. */
const amount = (t: Transaction): string => cents(t.amountCents, t.kind === 'despesa')

export function transactionsCsv(db: Db): string {
  const accounts = new Map(listAccounts(db).map((a) => [a.id, a.name]))
  const categories = new Map(listCategories(db).map((c) => [c.id, c.name]))
  const cardList = listCards(db)
  const cards = new Map(cardList.map((c) => [c.id, c.name]))
  const invoiceMonths = new Map(cardList.flatMap((c) => listInvoices(db, c.id)).map((i) => [i.id, i.closeMonth]))
  const fixedBills = new Map(db.all<{ id: number; description: string }>('SELECT id, description FROM recurrences').map((r) => [r.id, r.description]))
  const name = (map: Map<number, string>, id: number | null) => (id === null ? '' : (map.get(id) ?? ''))
  const txs = allTransactions(db)
  const groupTotals = new Map<number, number>()
  for (const t of txs) if (t.installment) groupTotals.set(t.installment.group, (groupTotals.get(t.installment.group) ?? 0) + t.amountCents)

  // Da mais antiga para a mais recente, como numa planilha de controle.
  const rows = txs.reverse().map((t) => {
    const month = t.invoiceId === null ? undefined : invoiceMonths.get(t.invoiceId)
    const inst = t.installment
    return [
      brDate(t.date),
      t.kind,
      t.status,
      text(t.description),
      text(name(categories, t.categoryId)),
      text(name(accounts, t.accountId)),
      text(name(accounts, t.destAccountId)),
      amount(t),
      text(t.tags.join(', ')),
      text(t.notes),
      text(name(cards, t.cardId ?? t.destCardId)),
      month ? brMonth(month) : '',
      inst ? `${inst.number} de ${inst.count}` : '',
      inst ? cents(groupTotals.get(inst.group)!, t.kind === 'despesa') : '',
      t.invoiceMoved ? 'sim' : '',
      t.recurrence ? text(fixedBills.get(t.recurrence.id) ?? '') : ''
    ].join(';')
  })
  return `\uFEFF${[COLUMNS.join(';'), ...rows].join('\r\n')}\r\n`
}
