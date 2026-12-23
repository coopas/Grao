import { useSyncExternalStore } from 'react'
import { House, ArrowLeftRight, CalendarDays, Wallet, CreditCard, Repeat, Settings, UsersRound, Target, PiggyBank, Sprout, type LucideIcon } from 'lucide-react'

export type Screen = 'inicio' | 'lancamentos' | 'calendario' | 'contas' | 'cartoes' | 'recorrentes' | 'investimentos' | 'planejar' | 'metas' | 'pessoas' | 'configuracoes'

export const SCREEN_INFO: Record<Screen, { label: string; icon: LucideIcon }> = {
  inicio: { label: 'Início', icon: House },
  lancamentos: { label: 'Lançamentos', icon: ArrowLeftRight },
  calendario: { label: 'Calendário', icon: CalendarDays },
  contas: { label: 'Contas', icon: Wallet },
  cartoes: { label: 'Cartões', icon: CreditCard },
  recorrentes: { label: 'Contas fixas', icon: Repeat },
  investimentos: { label: 'Investimentos', icon: Sprout },
  planejar: { label: 'Planejar', icon: Target },
  metas: { label: 'Metas', icon: PiggyBank },
  pessoas: { label: 'Pessoas', icon: UsersRound },
  configuracoes: { label: 'Configurações', icon: Settings }
}

/** Seções do menu lateral. Só entram telas que já existem. */
export const MENU_SECTIONS: { label: string; screens: Screen[] }[] = [
  { label: 'Visão', screens: ['inicio', 'lancamentos', 'calendario'] },
  { label: 'Dinheiro', screens: ['contas', 'cartoes', 'recorrentes', 'investimentos'] },
  { label: 'Planejar', screens: ['planejar', 'metas', 'pessoas'] }
]

let current: Screen = 'inicio'
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Troca de tela também fora de componentes (atalhos que levam a outra tela já filtrada). */
export function go(screen: Screen): void {
  if (screen === current) return
  current = screen
  listeners.forEach((l) => l())
}

export function useNav(): { screen: Screen; go(s: Screen): void } {
  const screen = useSyncExternalStore(subscribe, () => current)
  return { screen, go }
}

/** Cartão aberto em Cartões (e, se dada, a fatura); `null` mostra a lista de cartões. */
export interface CardFocus {
  cardId: number
  invoiceId?: number
}

let cardFocus: CardFocus | null = null
const focusListeners = new Set<() => void>()

function setCardFocus(next: CardFocus | null): void {
  cardFocus = next
  focusListeners.forEach((l) => l())
}

/** Abre Cartões já num cartão e, se dado, numa fatura. */
export function openCard(cardId: number, invoiceId?: number): void {
  setCardFocus(invoiceId === undefined ? { cardId } : { cardId, invoiceId })
  go('cartoes')
}

/** Volta de um cartão para a lista de cartões. */
export function closeCard(): void {
  setCardFocus(null)
}

export function useCardFocus(): CardFocus | null {
  return useSyncExternalStore(
    (l) => {
      focusListeners.add(l)
      return () => focusListeners.delete(l)
    },
    () => cardFocus
  )
}

/** O que fazer ao abrir uma caixinha em Investimentos. */
export type InvestAction = 'aporte' | 'resgate' | 'conferir' | 'plano'
export interface InvestFocus {
  accountId: number
  action?: InvestAction
}

let investFocus: InvestFocus | null = null
const investListeners = new Set<() => void>()

function setInvestFocus(next: InvestFocus | null): void {
  investFocus = next
  investListeners.forEach((l) => l())
}

/** Abre Investimentos já no detalhe de uma caixinha (e, se dada, na ação). */
export function openInvestment(accountId: number, action?: InvestAction): void {
  setInvestFocus(action ? { accountId, action } : { accountId })
  go('investimentos')
}

/** Volta de uma caixinha para a lista. */
export function closeInvestment(): void {
  if (investFocus !== null) setInvestFocus(null)
}

export function useInvestFocus(): InvestFocus | null {
  return useSyncExternalStore(
    (l) => {
      investListeners.add(l)
      return () => investListeners.delete(l)
    },
    () => investFocus
  )
}

/** Conta fixa a abrir em Contas fixas (o detalhe dela); `null` depois de aberta. */
let billFocus: number | null = null
const billListeners = new Set<() => void>()

function setBillFocus(next: number | null): void {
  billFocus = next
  billListeners.forEach((l) => l())
}

/** Abre Contas fixas já no detalhe de uma conta fixa. */
export function openBill(id: number): void {
  setBillFocus(id)
  go('recorrentes')
}

/** A tela já abriu o detalhe pedido. */
export function clearBillFocus(): void {
  if (billFocus !== null) setBillFocus(null)
}

export function useBillFocus(): number | null {
  return useSyncExternalStore(
    (l) => {
      billListeners.add(l)
      return () => billListeners.delete(l)
    },
    () => billFocus
  )
}
