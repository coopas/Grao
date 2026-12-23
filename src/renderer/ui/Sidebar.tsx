import { useCallback, useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { AnimatePresence, animate, motion, useMotionValue, type Transition } from 'motion/react'
import { PanelLeftClose, PanelLeftOpen, Sprout } from 'lucide-react'
import { closeCard, closeInvestment, MENU_SECTIONS, SCREEN_INFO, useNav, type Screen } from '../nav'
import { Art } from './Art'
import { isAnyDialogOpen } from './dialog'
import { reducedFade, spring, useReducedMotion } from './motion'
import { AccountsBlock, MonthCard, usePendingCount, useSidebarCounts } from './SidebarBlocks'
import { useSidebarFit } from './sidebarFit'
import styles from './Sidebar.module.css'

// Um só menu lateral claro com dois estados (referências 1 e 2). Fechado é a faixa estreita só
// com ícones; aberto é o painel com marca, seções, contador, a lista de contas e o resumo do mês.
// O botão de abrir e fechar mora no próprio menu: no aberto, no canto direito da linha da marca;
// no fechado, logo abaixo do símbolo. A navegação aparece sempre inteira; embaixo dela, "Suas contas" e
// "Este mês" dividem a altura que sobra (`useSidebarFit`), sem linha cortada e sem o menu rolar.
// Decidido pelo dono em 2026-12-07, depois do primeiro uso (antes: faixa escura e botão na
// barra de título).

const STORAGE_KEY = 'grao.sidebar'
const WIDTH_OPEN = 248 // igual a --sidebar-open
const WIDTH_CLOSED = 64
/** Cabeçalho: só a linha da marca (aberto) ou marca + botão empilhados (fechado). */
const HEADER_OPEN = 48
const HEADER_CLOSED = 88
const TOGGLE_TOP_OPEN = 8
const TOGGLE_TOP_CLOSED = 52

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'closed'
  } catch {
    return true
  }
}

function useSidebarOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(readOpen)
  const toggle = useCallback(() => setOpen((v) => !v), [])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, open ? 'open' : 'closed')
    } catch {
      // Sem armazenamento: o estado vale só nesta sessão.
    }
  }, [open])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'b') return
      // Com gaveta ou modal aberta o menu fica atrás do fundo escurecido: não mexe nele.
      if (isAnyDialogOpen()) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggle])

  return [open, toggle]
}

const revealIn = { delay: 0.09, duration: 0.24, ease: [0.22, 1, 0.36, 1] } as const
const revealOut = { duration: 0.1, ease: 'easeIn' } as const

/** Texto que entra depois de a largura começar a abrir e sai antes de ela fechar. */
function Reveal({ show, className, children }: { show: boolean; className?: string; children: ReactNode }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.span
          className={className}
          initial={reduced ? { opacity: 0 } : { opacity: 0, x: -6, filter: 'blur(4px)' }}
          animate={reduced ? { opacity: 1, transition: reducedFade } : { opacity: 1, x: 0, filter: 'blur(0px)', transition: revealIn }}
          exit={reduced ? { opacity: 0, transition: reducedFade } : { opacity: 0, x: -4, filter: 'blur(3px)', transition: revealOut }}
        >
          {children}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** Bloco do menu aberto (contas, resumo do mês): entra um pouco depois dos rótulos. */
function Block({ show, className, children }: { show: boolean; className?: string; children: ReactNode }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          className={className}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4, filter: 'blur(4px)' }}
          animate={
            reduced
              ? { opacity: 1, transition: reducedFade }
              : { opacity: 1, y: 0, filter: 'blur(0px)', transitionEnd: { filter: 'none' }, transition: { ...revealIn, delay: 0.14 } }
          }
          exit={reduced ? { opacity: 0, transition: reducedFade } : { opacity: 0, filter: 'blur(3px)', transition: revealOut }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

interface TipHandlers {
  onTipShow(el: HTMLElement, label: string): void
  onTipHide(): void
}

/** Dica no hover e no foco de teclado (foco vindo do mouse já tem a dica pelo hover). */
function useTipEvents(label: string, { onTipShow, onTipHide }: TipHandlers) {
  const pointerFocus = useRef(false)
  return {
    onMouseEnter: (e: MouseEvent<HTMLButtonElement>) => onTipShow(e.currentTarget, label),
    onMouseLeave: onTipHide,
    onPointerDown: () => {
      pointerFocus.current = true
    },
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      if (!pointerFocus.current) onTipShow(event.currentTarget, label)
      pointerFocus.current = false
    },
    onBlur: onTipHide
  }
}

function NavItem({ screen, open, count = 0, tips }: { screen: Screen; open: boolean; count?: number; tips: TipHandlers }) {
  const nav = useNav()
  const reduced = useReducedMotion()
  const countId = useId()
  const { label, icon: Icon } = SCREEN_INFO[screen]
  const active = nav.screen === screen
  const tipEvents = useTipEvents(label, tips)

  return (
    <button
      type="button"
      className={styles.item}
      data-active={active || undefined}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      aria-describedby={count > 0 ? countId : undefined}
      onClick={() => {
        // O item Cartões sempre mostra a lista (um cartão aberto antes fica para trás); `openCard`, de outras
        // telas, continua levando direto a um cartão.
        if (screen === 'cartoes') closeCard()
        if (screen === 'investimentos') closeInvestment()
        nav.go(screen)
      }}
      {...tipEvents}
    >
      {active && (
        <motion.span
          layoutId="sidebar-active"
          className={styles.indicator}
          transition={reduced ? { duration: 0 } : spring.snappy}
          aria-hidden
        />
      )}
      <span className={styles.iconBox}>
        <Icon className={styles.icon} size={20} strokeWidth={1.5} aria-hidden />
        <AnimatePresence initial={false}>
          {!open && count > 0 && (
            <motion.span
              className={styles.dot}
              initial={{ opacity: 0, scale: reduced ? 1 : 0.4 }}
              animate={{ opacity: 1, scale: 1, transition: reduced ? reducedFade : { ...spring.snappy, delay: 0.12 } }}
              exit={{ opacity: 0, transition: reduced ? reducedFade : revealOut }}
              aria-hidden
            />
          )}
        </AnimatePresence>
      </span>
      <Reveal show={open} className={styles.label}>
        {label}
      </Reveal>
      {count > 0 && (
        <>
          <Reveal show={open} className={styles.count}>
            {count > 99 ? '99+' : count}
          </Reveal>
          <span id={countId} className="visually-hidden">
            {count === 1 ? '1 pendente' : `${count} pendentes`}
          </span>
        </>
      )}
    </button>
  )
}

/** Divisor no lugar do rótulo quando fechado; mesma altura nos dois estados. */
function SectionHead({ label, open }: { label?: string; open: boolean }) {
  return (
    <div className={styles.sectionHead}>
      {label && (
        <Reveal show={open} className={styles.sectionLabel}>
          {label}
        </Reveal>
      )}
      <span className={styles.divider} data-hidden={(open && label) || undefined} aria-hidden />
    </div>
  )
}

function SidebarToggle({ open, onToggle, tips }: { open: boolean; onToggle(): void; tips: TipHandlers }) {
  const reduced = useReducedMotion()
  const label = open ? 'Recolher menu' : 'Expandir menu'
  const tipEvents = useTipEvents(`${label} · Ctrl+B`, tips)
  const Icon = open ? PanelLeftClose : PanelLeftOpen
  return (
    <motion.button
      type="button"
      className={styles.toggle}
      aria-expanded={open}
      aria-label={label}
      initial={false}
      animate={{ top: open ? TOGGLE_TOP_OPEN : TOGGLE_TOP_CLOSED }}
      transition={reduced ? { duration: 0 } : spring.soft}
      {...tipEvents}
      onClick={() => {
        tips.onTipHide()
        onToggle()
      }}
    >
      <Icon size={18} strokeWidth={1.5} aria-hidden />
    </motion.button>
  )
}

export function Sidebar() {
  const [open, toggle] = useSidebarOpen()
  const reduced = useReducedMotion()
  const pendingCount = usePendingCount()
  const width = useMotionValue(open ? WIDTH_OPEN : WIDTH_CLOSED)
  // Estado em que a largura parou por último: a dica dos itens só vale com a barra já fechada.
  const [settledOpen, setSettledOpen] = useState(open)
  const [tip, setTip] = useState<{ el: HTMLElement; label: string } | null>(null)
  const firstRun = useRef(true)
  const area = useRef<HTMLDivElement>(null)
  const monthRef = useRef<HTMLElement>(null)
  const fit = useSidebarFit(area, monthRef, useSidebarCounts())

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      return
    }
    const target = open ? WIDTH_OPEN : WIDTH_CLOSED
    if (reduced) {
      width.set(target)
      setSettledOpen(open)
      return
    }
    // Abrindo: a largura sai na frente e os rótulos entram depois.
    // Fechando: os rótulos saem primeiro e a largura vem logo atrás.
    const transition: Transition = open ? spring.soft : { ...spring.soft, delay: 0.08 }
    const controls = animate(width, target, { ...transition, onComplete: () => setSettledOpen(open) })
    return () => controls.stop()
  }, [open, reduced, width])

  // Itens: dica só com o menu fechado. Botão do menu: dica nos dois estados (diz o atalho).
  const isToggleTip = tip?.el.hasAttribute('aria-expanded') ?? false
  const showTip = tip && (isToggleTip || (!open && !settledOpen))
  const tipRect = showTip ? tip.el.getBoundingClientRect() : null
  const tips: TipHandlers = {
    onTipShow: (el, label) => setTip({ el, label }),
    onTipHide: () => setTip(null)
  }

  return (
    <div className={styles.wrap}>
      <motion.nav className={styles.sidebar} data-open={open || undefined} aria-label="Menu" style={{ width }}>
        <motion.div
          className={styles.header}
          initial={false}
          animate={{ height: open ? HEADER_OPEN : HEADER_CLOSED }}
          transition={reduced ? { duration: 0 } : spring.soft}
        >
          <div className={styles.brand}>
            <Art name="logo/simbolo" size={30} fallbackIcon={Sprout} label="Grão" className={styles.brandArt} />
            <Reveal show={open} className={styles.brandName}>
              Grão
            </Reveal>
          </div>
          <SidebarToggle open={open} onToggle={toggle} tips={tips} />
        </motion.div>

        {MENU_SECTIONS.map((section) => (
          <section key={section.label} className={styles.section} aria-label={section.label}>
            <SectionHead label={section.label} open={open} />
            {section.screens.map((screen) => (
              <NavItem key={screen} screen={screen} open={open} count={screen === 'lancamentos' ? pendingCount : 0} tips={tips} />
            ))}
          </section>
        ))}

        {/* O que sobra da altura: as contas no alto, o mês embaixo, só o que cabe inteiro. */}
        <div ref={area} className={styles.area}>
          <Block show={open && fit.block} className={styles.block}>
            <AccountsBlock fit={fit} />
          </Block>
          <Block show={open && fit.month !== 'none'} className={styles.monthBlock}>
            <MonthCard ref={monthRef} compact={fit.month === 'compact'} />
          </Block>
        </div>

        <div className={styles.bottom}>
          {/* Aberto, o cartão do mês já separa Configurações do resto: o divisor fica só no fechado. */}
          {!open && <SectionHead open={open} />}
          <NavItem screen="configuracoes" open={open} tips={tips} />
        </div>
      </motion.nav>

      {showTip && tipRect && (
        <span className={styles.tooltip} style={{ top: tipRect.top + tipRect.height / 2, left: tipRect.right + 14 }} aria-hidden>
          {tip.label}
        </span>
      )}
    </div>
  )
}
