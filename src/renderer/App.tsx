import { lazy, Suspense, useLayoutEffect, useRef, type RefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { SavedMotionPref } from './features/settings/motionPref'
import { SavedThemePref } from './features/settings/themePref'
import { QuickEntry } from './features/transaction-form/QuickEntry'
import { SCREEN_INFO, useNav, type Screen } from './nav'
import { Calendario } from './screens/Calendario'
import { Cartoes } from './screens/Cartoes'
import { Configuracoes } from './screens/Configuracoes'
import { Contas } from './screens/Contas'
import { Inicio } from './screens/Inicio'
import { Investimentos } from './screens/Investimentos'
import { Lancamentos } from './screens/Lancamentos'
import { Metas } from './screens/Metas'
import { Pessoas } from './screens/Pessoas'
import { Planejar } from './screens/Planejar'
import { Recorrentes } from './screens/Recorrentes'
import { MotionPrefsProvider, reducedFade, useReducedMotion } from './ui/motion'
import { Sidebar } from './ui/Sidebar'
import { BottomNav } from './ui/BottomNav'
import { useNarrow } from './ui/narrow'
import { useKeyboardInset } from './ui/keyboardInset'
import { ToastProvider } from './ui/Toast'
import { useTitleBar } from './theme'
import { DataChangeSync } from './remote'
import { LinkBanner } from './ui/LinkBanner'
import { CloseNotice } from './features/background/CloseNotice'
import { UpdateBanner } from './features/update/UpdateBanner'
import styles from './App.module.css'

const SCREENS: Record<Screen, () => React.JSX.Element> = {
  inicio: Inicio,
  lancamentos: Lancamentos,
  calendario: Calendario,
  contas: Contas,
  cartoes: Cartoes,
  recorrentes: Recorrentes,
  investimentos: Investimentos,
  planejar: Planejar,
  metas: Metas,
  pessoas: Pessoas,
  configuracoes: Configuracoes
}

// Só em desenvolvimento: `?vitrine` na URL mostra os componentes dentro da casca.
// O import dinâmico some do build de produção.
const Vitrine =
  import.meta.env.DEV && new URLSearchParams(window.location.search).has('vitrine')
    ? lazy(() => import('./dev/Vitrine').then((m) => ({ default: m.Vitrine })))
    : null

/**
 * Tela nova começa do alto: ao entrar (montada de novo a cada troca de tela), volta a rolagem do conteúdo para
 * o topo. Fechar uma gaveta ou abrir um cartão dentro da mesma tela não mexe na rolagem.
 */
function ScrollToTop({ target }: { target: RefObject<HTMLDivElement | null> }) {
  useLayoutEffect(() => {
    if (target.current) target.current.scrollTop = 0
  }, [target])
  return null
}

function Shell() {
  const { screen } = useNav()
  const reduced = useReducedMotion()
  useTitleBar(reduced)
  const narrow = useNarrow()
  useKeyboardInset(narrow)
  const Current = Vitrine ?? SCREENS[screen]
  const scroll = useRef<HTMLDivElement>(null)

  return (
    <div className={styles.app}>
      <div className={styles.titlebar} aria-hidden />
      <div className={styles.body}>
        {!narrow && <Sidebar />}
        <main className={styles.content} aria-label={Vitrine ? 'Vitrine' : SCREEN_INFO[screen].label}>
          <div ref={scroll} className={styles.scroll}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={Vitrine ? 'vitrine' : screen}
                className={styles.screen}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(6px)' }}
                // Sem filtro depois de entrar: um `blur(0px)` que fica faz a tela inteira ser
                // redesenhada a cada quadro de rolagem (4x mais lento numa lista longa).
                animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)', transitionEnd: { filter: 'none' } }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(4px)' }}
                transition={reduced ? reducedFade : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                <ScrollToTop target={scroll} />
                <Suspense fallback={null}>
                  <Current />
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>
      <QuickEntry />
      {narrow && <BottomNav />}
      <LinkBanner />
      <UpdateBanner />
      <CloseNotice />
    </div>
  )
}

export function App() {
  return (
    <MotionPrefsProvider>
      <SavedMotionPref />
      <SavedThemePref />
      <DataChangeSync />
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </MotionPrefsProvider>
  )
}
