// A lista de bancos cujos logos o app sabe baixar (do repositório Tgentil/Bancos-em-SVG, num commit fixo). Os
// logos em si nunca vêm no app nem no repositório: o dono os baixa em Configurações › Bancos, e eles ficam na
// pasta de dados. O mesmo `bank-list.json` é lido pelo núcleo em Rust (`grao_data::banks`).
import list from './bank-list.json'

export interface Bank {
  /** Nome curto estável, gravado na conta (`accounts.bank`) e na arte do cartão (`bancos/<id>`). */
  id: string
  /** O nome que o dono conhece. */
  name: string
  /** Outros nomes para a busca (razão social, siglas). */
  aliases: string[]
  /** O caminho do arquivo no Bancos-em-SVG. */
  path: string
  /** Logo só branco: aparece sobre fundo escuro. */
  dark?: boolean
}

export const BANKS: readonly Bank[] = list as Bank[]

export const BANK_IDS: ReadonlySet<string> = new Set(BANKS.map((b) => b.id))

export function findBank(id: string | null | undefined): Bank | undefined {
  return id ? BANKS.find((b) => b.id === id) : undefined
}

/** Sem acento, minúsculo, espaços simples. */
const fold = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Os bancos cujo nome ou apelido contém o texto (sem acento e sem maiúscula). Texto vazio: todos. */
export function searchBanks(query: string): Bank[] {
  const q = fold(query)
  if (!q) return [...BANKS]
  return BANKS.filter((b) => [b.name, ...b.aliases].some((n) => fold(n).includes(q)))
}
