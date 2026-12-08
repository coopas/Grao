import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

// O que cabe embaixo da navegação do menu aberto, pela altura que sobra (medida), nesta ordem: o contador de
// pendentes (no item Lançamentos, sempre), o cartão "Este mês" (inteiro ou compacto) e "Suas contas" (as
// linhas inteiras que cabem, contas antes dos cartões; "ver todas (N)" no cabeçalho quando falta alguma).
// Com cartão ativo, sempre há pelo menos uma linha sobre eles: o rótulo "Cartões" com as linhas que cabem,
// ou, sem lugar para nenhuma, uma linha só com o devido de hoje de todos ("Cartões · R$ X devido hoje").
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
  /** O rótulo "Cartões" (com "ver todos (N)" ao lado, quando falta algum), ou a linha só com o devido. */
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
  /** Nenhuma linha de cartão coube: uma linha só, "Cartões · R$ X devido hoje", que leva aos cartões. */
  cardsLine: boolean
}

/** Sem medida: tudo à vista (testes sem layout, ou antes da primeira medida). */
export const SHOW_ALL: SidebarFit = {
  month: 'full', block: true, accounts: Number.MAX_SAFE_INTEGER, accountsMore: false, cards: Number.MAX_SAFE_INTEGER, cardsMore: false,
  cardsLine: false
}

type Rows = Omit<SidebarFit, 'month'>

function allocate(space: number, input: FitInput): Rows {
  const none = { block: false, accounts: 0, accountsMore: false, cards: 0, cardsMore: false, cardsLine: false }
  // Com cartão, a linha deles fica reservada: as contas cedem uma linha se for preciso.
  const reserve = input.cards > 0 ? input.groupHead : 0
  if (space < input.chrome + input.row + reserve) return none
  let left = space - input.chrome
  const accounts = Math.min(input.accounts, Math.floor((left - reserve) / input.row))
  left -= accounts * input.row
  const accountsMore = accounts < input.accounts
  // Linhas de cartão só com todas as contas à vista (as contas vêm antes).
  const cards = accountsMore || input.cards === 0 ? 0 : Math.min(input.cards, Math.floor((left - input.groupHead) / input.row))
  return {
    block: true, accounts, accountsMore, cards,
    cardsMore: cards > 0 && cards < input.cards,
    cardsLine: input.cards > 0 && cards === 0
  }
}

const same = (a: Rows, b: Rows) =>
  a.block === b.block && a.accounts === b.accounts && a.cards === b.cards && a.cardsLine === b.cardsLine

/**
 * "Este mês" inteiro sempre que ele não custa nenhuma linha (as mesmas linhas que com ele compacto: o espaço
 * que sobraria fica com ele, e não vazio); senão compacto (e, sem lugar nem para isso, nada). "Suas contas"
 * fica com o resto.
 */
export function fitSidebar(input: FitInput): SidebarFit {
  if (input.available <= 0) return { ...SHOW_ALL, accounts: input.accounts, cards: input.cards }
  if (input.monthCompact > input.available) return { month: 'none', ...allocate(input.available, input) }
  const compact = allocate(input.available - input.monthCompact, input)
  if (input.monthFull <= input.available) {
    const full = allocate(input.available - input.monthFull, input)
    if (same(full, compact)) return { month: 'full', ...full }
  }
  return { month: 'compact', ...compact }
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

  // A cada desenho (os dados ou a forma do mês mudaram); quando a janela muda de altura ou o próprio "Este mês"
  // muda de altura (observados); e quando as fontes terminam de carregar (as linhas mudam de medida).
  const observer = useRef<ResizeObserver | null>(null)
  const watched = useRef<Element | null>(null)
  useLayoutEffect(() => {
    measure()
    const o = observer.current
    if (o && month.current !== watched.current) {
      if (watched.current) o.unobserve(watched.current)
      if (month.current) o.observe(month.current)
      watched.current = month.current
    }
  })
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(measure)
    observer.current = o
    if (area.current) o.observe(area.current)
    if (month.current) o.observe(month.current)
    watched.current = month.current
    let alive = true
    void document.fonts?.ready.then(() => alive && measure())
    return () => {
      alive = false
      o.disconnect()
      observer.current = null
    }
  }, [area, month, measure])

  const el = area.current
  const metrics = el
    ? { chrome: px(el, '--sidebar-chrome'), row: px(el, '--sidebar-row'), groupHead: px(el, '--sidebar-group') }
    : { chrome: 0, row: 0, groupHead: 0 }
  // A forma ainda não medida: a compacta conta como zero (se ela mudaria alguma linha, aparece e é medida); a
  // inteira, como a compacta (aparece, é medida e a conta se refaz). Tudo antes de pintar.
  const full = counts.monthShown ? heights.full || heights.compact : 0
  const compact = counts.monthShown ? heights.compact : 0
  const fit = metrics.row > 0 ? fitSidebar({ available, monthFull: full, monthCompact: compact, ...metrics, accounts: counts.accounts, cards: counts.cards }) : SHOW_ALL

  // A forma que vai aparecer ainda não foi medida: aparece, é medida, e a conta se refaz antes de pintar.
  const wanted = fit.month === 'compact' ? 'compact' : 'full'
  useLayoutEffect(() => {
    if (wanted !== variant) setVariant(wanted)
  }, [wanted, variant])

  return { ...fit, month: fit.month === 'none' ? 'none' : variant }
}
