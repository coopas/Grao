import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

// O que cabe embaixo da navegação do menu aberto, pela altura que sobra (medida), nesta ordem: o contador de
// pendentes (no item Lançamentos, sempre), o cartão "Este mês" (inteiro ou compacto) e "Suas contas" (as
// linhas inteiras que cabem, contas antes dos cartões; "ver todas (N)" no cabeçalho quando falta alguma).
// Nada é cortado no meio de uma linha e o menu nunca rola.

export interface FitInput {
  /** Altura da área abaixo da navegação, em px; 0 = ainda não medida (mostra tudo). */
  available: number
  /** Altura do "Este mês" inteiro e compacto (com a margem dele); 0 quando ele não aparece. */
  monthFull: number
  monthCompact: number
  /** Cabeçalho "Suas contas" mais o respiro e o acolchoado do poço da lista. */
  chrome: number
  /** Uma linha de conta ou de cartão. */
  row: number
  /** O rótulo "Cartões" (com "ver todos (N)" ao lado, quando falta algum) antes das linhas dos cartões. */
  groupHead: number
  accounts: number
  cards: number
}

export interface SidebarFit {
  month: 'full' | 'compact' | 'none'
  /** O bloco "Suas contas" aparece (o cabeçalho e pelo menos uma linha). */
  block: boolean
  /** Quantas contas e quantos cartões mostrar, e se cada grupo leva "ver todas" (as que não couberam). */
  accounts: number
  accountsMore: boolean
  cards: number
  cardsMore: boolean
}

/** Sem medida: tudo à vista (testes sem layout, ou antes da primeira medida). */
export const SHOW_ALL: SidebarFit = { month: 'full', block: true, accounts: Number.MAX_SAFE_INTEGER, accountsMore: false, cards: Number.MAX_SAFE_INTEGER, cardsMore: false }

function allocate(space: number, input: FitInput): Omit<SidebarFit, 'month'> {
  const none = { block: false, accounts: 0, accountsMore: false, cards: 0, cardsMore: false }
  if (space < input.chrome + input.row) return none
  let left = space - input.chrome
  const accounts = Math.min(input.accounts, Math.floor(left / input.row))
  left -= accounts * input.row
  const accountsMore = accounts < input.accounts
  // Os cartões só entram com todas as contas à vista (as contas vêm antes). Só o rótulo, com "ver todos", se
  // não couber nenhuma linha.
  let cards = 0
  let cardsMore = false
  if (!accountsMore && input.cards > 0 && left >= input.groupHead) {
    cards = Math.min(input.cards, Math.floor((left - input.groupHead) / input.row))
    cardsMore = cards < input.cards
  }
  return { block: true, accounts, accountsMore, cards, cardsMore }
}

/**
 * "Este mês" inteiro quando, com ele, todas as contas e todos os cartões cabem; senão compacto (e, sem lugar
 * nem para isso, nada). "Suas contas" fica com o resto.
 */
export function fitSidebar(input: FitInput): SidebarFit {
  if (input.available <= 0) return { ...SHOW_ALL, accounts: input.accounts, cards: input.cards }
  if (input.monthFull <= input.available) {
    const full = allocate(input.available - input.monthFull, input)
    if (full.block && full.accounts === input.accounts && full.cards === input.cards) return { month: 'full', ...full }
  }
  if (input.monthCompact <= input.available) return { month: 'compact', ...allocate(input.available - input.monthCompact, input) }
  return { month: 'none', ...allocate(input.available, input) }
}

const px = (el: Element, name: string): number => parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0

/** Altura com as margens de cima e de baixo. */
function outerHeight(el: HTMLElement): number {
  const style = getComputedStyle(el)
  return el.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
}

/**
 * Mede a área abaixo da navegação (`area`) e o "Este mês" mostrado (`month`), e decide o que cabe. As
 * medidas das linhas vêm dos tokens (`--sidebar-row`, `--sidebar-group`, `--sidebar-chrome`);
 * as duas formas do "Este mês" são medidas quando aparecem (a outra fica guardada). Sem `ResizeObserver` ou
 * sem altura (jsdom), mostra tudo.
 */
export function useSidebarFit(
  area: RefObject<HTMLElement | null>, month: RefObject<HTMLElement | null>, counts: { accounts: number; cards: number; monthShown: boolean }
): SidebarFit {
  const [available, setAvailable] = useState(0)
  const [heights, setHeights] = useState<{ full: number; compact: number }>({ full: 0, compact: 0 })
  const [variant, setVariant] = useState<'full' | 'compact'>('full')
  const variantRef = useRef(variant)
  variantRef.current = variant

  const measure = useCallback(() => {
    const el = area.current
    if (!el) return
    setAvailable(el.clientHeight)
    const m = month.current
    if (m && m.offsetHeight > 0) {
      const h = outerHeight(m)
      const key = variantRef.current
      setHeights((prev) => (prev[key] === h ? prev : { ...prev, [key]: h }))
    }
  }, [area, month])

  // A cada desenho (os dados ou a forma do mês mudaram) e quando a janela muda de altura.
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [area, measure])

  const el = area.current
  const metrics = el
    ? { chrome: px(el, '--sidebar-chrome'), row: px(el, '--sidebar-row'), groupHead: px(el, '--sidebar-group') }
    : { chrome: 0, row: 0, groupHead: 0 }
  // A forma ainda não medida conta como a outra (inteira ≥ compacta), até aparecer e ser medida.
  const full = counts.monthShown ? heights.full || heights.compact : 0
  const compact = counts.monthShown ? heights.compact || heights.full : 0
  const fit = metrics.row > 0 ? fitSidebar({ available, monthFull: full, monthCompact: compact, ...metrics, accounts: counts.accounts, cards: counts.cards }) : SHOW_ALL

  // A forma que vai aparecer ainda não foi medida: aparece, é medida, e a conta se refaz antes de pintar.
  const wanted = fit.month === 'compact' ? 'compact' : 'full'
  useLayoutEffect(() => {
    if (wanted !== variant) setVariant(wanted)
  }, [wanted, variant])

  return { ...fit, month: fit.month === 'none' ? 'none' : variant }
}
