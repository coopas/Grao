import { COPY_KIND_TEXT, type AutoBackup, type InspectReason, type KeptCopy } from '@shared/backup'
import type { ISODate } from '@shared/dates'

const LONG = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

const local = (date: ISODate) => new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))

/** "segunda-feira, 7 de dezembro de 2026". */
export function longDate(date: ISODate): string {
  return LONG.format(local(date))
}

/** "07/12/2026". */
export function shortDate(date: ISODate): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
}

/** Período do backup em uma linha. */
export function rangeText(first: ISODate | null, last: ISODate | null): string {
  if (!first || !last) return 'Nenhum lançamento'
  return first === last ? shortDate(first) : `${shortDate(first)} a ${shortDate(last)}`
}

/** Só o nome do arquivo, sem a pasta. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`

const UNUSABLE: Record<InspectReason, string> = {
  ilegivel: 'o arquivo não se lê como banco de dados',
  corrompido: 'o arquivo está danificado',
  'nao-e-grao': 'o arquivo não é do Grão',
  'versao-mais-nova': 'feita por uma versão mais nova do Grão',
  incompleto: 'o arquivo está incompleto'
}

/** Uma linha sobre o conteúdo da cópia: dá para ver de longe a vazia e a que não abre. */
export function copySummary(b: AutoBackup): string {
  if (!b.check.ok) return `Não dá para usar: ${UNUSABLE[b.check.reason]}.`
  const { transactions, accounts, firstDate, lastDate } = b.check.info
  if (transactions + accounts === 0) return 'Vazia: sem contas nem lançamentos.'
  if (transactions === 0) return `${plural(accounts, 'conta', 'contas')}, nenhum lançamento.`
  return `${plural(transactions, 'lançamento', 'lançamentos')}, de ${rangeText(firstDate, lastDate)}.`
}

/** O limite da cópia do dia, dito igual em todo lugar. */
export const SAME_DAY_NOTE = 'A cópia é feita na primeira vez que o Grão abre no dia: o que foi lançado depois disso não está nela.'

/** O resumo dentro de uma frase: sem o ponto final e começando em minúscula. */
export function inlineSummary(b: AutoBackup): string {
  const s = copySummary(b).replace(/\.$/, '')
  return s.charAt(0).toLowerCase() + s.slice(1)
}

/** "segunda-feira, 7 de dezembro de 2026, 14:30" (sem a hora quando ela não é conhecida). */
export function copyWhen(c: KeptCopy): string {
  const time = c.at.slice(11, 16)
  return time && time !== '00:00' ? `${longDate(c.date)}, ${time}` : longDate(c.date)
}

/** "Antes de uma importação · 3 lançamentos, de ...". */
export function keptSummary(c: KeptCopy): string {
  return `${COPY_KIND_TEXT[c.kind]} · ${copySummary(c)}`
}
