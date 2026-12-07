import { Banknote, Landmark, PiggyBank, TrendingUp, Wallet, type LucideIcon } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import type { AccountType } from '@shared/types'

export const ACCOUNT_TYPE_INFO: Record<AccountType, { label: string; art: ArtKey; icon: LucideIcon }> = {
  corrente: { label: 'Conta corrente', art: 'contas/corrente', icon: Landmark },
  poupanca: { label: 'Poupança', art: 'contas/poupanca', icon: PiggyBank },
  dinheiro: { label: 'Dinheiro', art: 'contas/dinheiro', icon: Banknote },
  carteira: { label: 'Carteira digital', art: 'contas/carteira', icon: Wallet },
  investimento: { label: 'Investimento', art: 'contas/investimento', icon: TrendingUp }
}

export const ACCOUNT_TYPE_ORDER: AccountType[] = ['corrente', 'poupanca', 'dinheiro', 'carteira', 'investimento']
