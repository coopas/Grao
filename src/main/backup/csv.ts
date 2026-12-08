import type { Transaction } from '@shared/types'
import type { Db } from '../db/connection'
import { listAccounts } from '../repo/accounts'
import { listCategories } from '../repo/categories'
import { allTransactions } from '../repo/transactions'

// Planilha dos lançamentos para pt-BR: UTF-8 com BOM (o Excel reconhece os acentos), separador ";",
// vírgula decimal, datas dd/mm/aaaa e linhas terminadas em CRLF.

const COLUMNS = ['data', 'tipo', 'situacao', 'descricao', 'categoria', 'conta', 'conta_destino', 'valor', 'etiquetas', 'observacao']

/**
 * Célula de texto: neutraliza fórmula (apóstrofo na frente, também antes de tabulação ou retorno de
 * carro, que a planilha pode descartar antes de ler o "=") e põe entre aspas o que precisa.
 */
function text(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return quote(safe)
}

function quote(value: string): string {
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** Centavos com vírgula decimal, sem separador de milhar; despesa negativa. */
function amount(t: Transaction): string {
  const abs = Math.abs(t.amountCents)
  const body = `${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`
  return t.kind === 'despesa' ? `-${body}` : body
}

export function transactionsCsv(db: Db): string {
  const accounts = new Map(listAccounts(db).map((a) => [a.id, a.name]))
  const categories = new Map(listCategories(db).map((c) => [c.id, c.name]))
  const name = (map: Map<number, string>, id: number | null) => (id === null ? '' : (map.get(id) ?? ''))
  // Da mais antiga para a mais recente, como numa planilha de controle.
  const rows = allTransactions(db).reverse().map((t) =>
    [
      brDate(t.date),
      t.kind,
      t.status,
      text(t.description),
      text(name(categories, t.categoryId)),
      text(name(accounts, t.accountId)),
      text(name(accounts, t.destAccountId)),
      amount(t),
      text(t.tags.join(', ')),
      text(t.notes)
    ].join(';')
  )
  return `\uFEFF${[COLUMNS.join(';'), ...rows].join('\r\n')}\r\n`
}
