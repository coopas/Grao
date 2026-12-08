import type { ArtKey } from '@shared/art-manifest'
import { CARD_ART_KEYS } from '@shared/validate'

/** Arte mostrada quando o cartão não escolheu uma. */
export const DEFAULT_CARD_ART: ArtKey = 'contas/corrente'

/** A arte do cartão: a escolhida (uma de `contas/*`) ou a padrão. */
export const cardArt = (artKey: string | null): ArtKey =>
  artKey !== null && CARD_ART_KEYS.includes(artKey) ? (artKey as ArtKey) : DEFAULT_CARD_ART
