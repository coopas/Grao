import { useCallback, useEffect, useRef, useState, type FocusEvent, type MouseEvent } from 'react'
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  useTransform,
  type Transition
} from 'motion/react'
import { PanelLeft, PanelLeftClose, Sprout } from 'lucide-react'
import { MENU_SECTIONS, SCREEN_INFO, useNav, type Screen } from '../nav'
import { Art } from './Art'
import { isAnyDialogOpen } from './dialog'
import { reducedFade, spring, useReducedMotion } from './motion'
import styles from './Sidebar.module.css'

// Um só menu lateral com dois estados (referência 2): fechado é o trilho escuro só
// com ícones; aberto é o painel claro com seções, rótulos e pílula ativa.
//
// A superfície tem duas camadas (grafite e clara) no mesmo elemento. A opacidade da
// clara segue a largura e troca numa faixa estreita no meio do caminho, então nenhum
// quadro fica num cinza intermediário; as cores de texto e ícone trocam nesse mesmo ponto.

const STORAGE_KEY = 'grao.sidebar'
const WIDTH_OPEN = 240
const WIDTH_CLOSED = 64
const CROSSOVER = (WIDTH_OPEN + WIDTH_CLOSED) / 2
const CROSSFADE = 12 // meia faixa da troca de camadas, em px de largura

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

/** Texto que entra depois de a largura começar a abrir e sai antes de ela fechar. */
function Reveal({ show, className, children }: { show: boolean; className?: string; children: React.ReactNode }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.span
          className={className}
          initial={reduced ? { opacity: 0 } : { opacity: 0, x: -6, filter: 'blur(4px)' }}
          animate={
            reduced
              ? { opacity: 1, transition: reducedFade }
              : { opacity: 1, x: 0, filter: 'blur(0px)', transition: { delay: 0.09, duration: 0.24, ease: [0.22, 1, 0.36, 1] } }
          }
          exit={
            reduced
              ? { opacity: 0, transition: reducedFade }
              : { opacity: 0, x: -4, filter: 'blur(3px)', transition: { duration: 0.1, ease: 'easeIn' } }
          }
        >
          {children}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

interface TipHandlers {
  onTipShow(el: HTMLElement, label: string): void
  onTipHide(): void
}

function NavItem({ screen, open, onTipShow, onTipHide }: { screen: Screen; open: boolean } & TipHandlers) {
  const nav = useNav()
  const reduced = useReducedMotion()
  const { label, icon: Icon } = SCREEN_INFO[screen]
  const active = nav.screen === screen

  // Foco vindo do mouse já tem a dica pelo hover; o resto (teclado) mostra a dica.
  const pointerFocus = useRef(false)

  function onFocus(event: FocusEvent<HTMLButtonElement>): void {
    if (!pointerFocus.current) onTipShow(event.currentTarget, label)
    pointerFocus.current = false
  }

  return (
    <button
      type="button"
      className={styles.item}
      data-active={active || undefined}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      onClick={() => nav.go(screen)}
      onMouseEnter={(e: MouseEvent<HTMLButtonElement>) => onTipShow(e.currentTarget, label)}
      onMouseLeave={onTipHide}
      onPointerDown={() => {
        pointerFocus.current = true
      }}
      onFocus={onFocus}
      onBlur={onTipHide}
    >
      {active && (
        <motion.span
          layoutId="sidebar-active"
          className={styles.indicator}
          transition={reduced ? { duration: 0 } : spring.snappy}
          aria-hidden
        />
      )}
      <Icon className={styles.icon} size={20} strokeWidth={1.5} aria-hidden />
      <Reveal show={open} className={styles.label}>
        {label}
      </Reveal>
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

export function Sidebar() {
  const [open, toggle] = useSidebarOpen()
  const reduced = useReducedMotion()
  const width = useMotionValue(open ? WIDTH_OPEN : WIDTH_CLOSED)
  const lightOpacity = useTransform(width, [CROSSOVER - CROSSFADE, CROSSOVER + CROSSFADE], [0, 1])
  const [lightSurface, setLightSurface] = useState(open)
  // Estado em que a largura parou por último: dica e foco do estado fechado só valem
  // depois que a barra terminou de fechar.
  const [settledOpen, setSettledOpen] = useState(open)
  const [tip, setTip] = useState<{ el: HTMLElement; label: string } | null>(null)
  const firstRun = useRef(true)

  useMotionValueEvent(width, 'change', (w) => setLightSurface(w >= CROSSOVER))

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

  const showTip = !open && !settledOpen && tip
  const tipRect = showTip ? tip.el.getBoundingClientRect() : null
  const tipHandlers: TipHandlers = {
    onTipShow: (el, label) => setTip({ el, label }),
    onTipHide: () => setTip(null)
  }

  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        aria-label={open ? 'Recolher menu' : 'Expandir menu'}
        title={`${open ? 'Recolher menu' : 'Expandir menu'} (Ctrl+B)`}
        onClick={toggle}
      >
        {open ? <PanelLeftClose size={18} strokeWidth={1.5} aria-hidden /> : <PanelLeft size={18} strokeWidth={1.5} aria-hidden />}
      </button>

      <motion.nav
        className={styles.sidebar}
        data-surface={lightSurface ? 'light' : 'dark'}
        aria-label="Menu"
        style={{ width }}
      >
        <span className={`${styles.surface} ${styles.surfaceDark}`} aria-hidden />
        <motion.span className={`${styles.surface} ${styles.surfaceLight}`} style={{ opacity: lightOpacity }} aria-hidden />

        <div className={styles.brand}>
          <Art name="logo/simbolo" size={30} fallbackIcon={Sprout} label="Grão" className={styles.brandArt} />
          <Reveal show={open} className={styles.brandName}>
            Grão
          </Reveal>
        </div>

        {MENU_SECTIONS.map((section) => (
          <section key={section.label} className={styles.section} aria-label={section.label}>
            <SectionHead label={section.label} open={open} />
            {section.screens.map((screen) => (
              <NavItem key={screen} screen={screen} open={open} {...tipHandlers} />
            ))}
          </section>
        ))}

        <div className={styles.bottom}>
          <SectionHead open={open} />
          <NavItem screen="configuracoes" open={open} {...tipHandlers} />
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
