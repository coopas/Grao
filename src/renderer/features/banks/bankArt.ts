import type { ArtKey, ArtName } from '@shared/art-manifest'
import type { Account } from '@shared/types'
import { BANK_IDS } from '@shared/banks'
import { CARD_ART_KEYS } from '@shared/validate'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'

// Que arte mostrar para uma conta ou um cartão. O logo do banco só quando o banco está na lista e o logo foi
// baixado; senão, a arte de sempre (do tipo da conta; a escolhida ou a padrão do cartão).

/** Arte mostrada quando o cartão não escolheu uma (ou a escolhida não pode ser mostrada). */
export const DEFAULT_CARD_ART: ArtKey = 'contas/corrente'

const bankArt = (id: string, available: ReadonlySet<string>): ArtName | null =>
  BANK_IDS.has(id) && available.has(id) ? `bancos/${id}` : null

export function accountArt(account: Pick<Account, 'type' | 'bank'>, available: ReadonlySet<string>): ArtName {
  return (account.bank ? bankArt(account.bank, available) : null) ?? ACCOUNT_TYPE_INFO[account.type].art
}

export function cardArt(artKey: string | null, available: ReadonlySet<string>): ArtName {
  if (artKey === null) return DEFAULT_CARD_ART
  if (artKey.startsWith('bancos/')) return bankArt(artKey.slice('bancos/'.length), available) ?? DEFAULT_CARD_ART
  return CARD_ART_KEYS.includes(artKey) ? (artKey as ArtKey) : DEFAULT_CARD_ART
}
