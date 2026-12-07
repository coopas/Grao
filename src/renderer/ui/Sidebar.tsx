import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, motion, type Transition } from 'motion/react'
import { PanelLeft, PanelLeftClose, Sprout } from 'lucide-react'
import { MENU_SECTIONS, SCREEN_INFO, useNav, type Screen } from '../nav'
import { Art } from './Art'
import { reducedFade, spring, useReducedMotion } from './motion'
import styles from './Sidebar.module.css'

// Um só menu lateral com dois estados (referência 2): fechado é o trilho escuro só
// com ícones; aberto é o painel claro com seções, rótulos e pílula ativa.

const STORAGE_KEY = 'grao.sidebar'
const WIDTH_OPEN = 240
const WIDTH_CLOSED = 64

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
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
        event.preventDefault()
        toggle()
      }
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

function NavItem({ screen, open }: { screen: Screen; open: boolean }) {
  const nav = useNav()
  const reduced = useReducedMotion()
  const { label, icon: Icon } = SCREEN_INFO[screen]
  const active = nav.screen === screen
  return (
    <button
      type="button"
      className={styles.item}
      data-active={active || undefined}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      onClick={() => nav.go(screen)}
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
      {!open && (
        <span className={styles.tooltip} aria-hidden>
          {label}
        </span>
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

export function Sidebar() {
  const [open, toggle] = useSidebarOpen()
  const reduced = useReducedMotion()

  // Abrindo: a largura sai na frente e os rótulos entram depois.
  // Fechando: os rótulos saem primeiro e a largura vem logo atrás.
  const widthTransition: Transition = reduced ? { duration: 0 } : open ? spring.soft : { ...spring.soft, delay: 0.08 }

  return (
    <motion.nav
      className={styles.sidebar}
      data-open={open || undefined}
      aria-label="Menu"
      initial={false}
      animate={{ width: open ? WIDTH_OPEN : WIDTH_CLOSED }}
      transition={widthTransition}
    >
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
            <NavItem key={screen} screen={screen} open={open} />
          ))}
        </section>
      ))}

      <div className={styles.bottom}>
        <SectionHead open={open} />
        <NavItem screen="configuracoes" open={open} />
      </div>
    </motion.nav>
  )
}
