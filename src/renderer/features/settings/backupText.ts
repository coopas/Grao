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
