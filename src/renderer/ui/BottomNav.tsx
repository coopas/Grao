import { useState } from 'react'
import { Ellipsis, Plus } from 'lucide-react'
import { openQuickEntry } from '../features/transaction-form/QuickEntry'
import { closeCard, closeInvestment, MENU_SECTIONS, SCREEN_INFO, useNav, type Screen } from '../nav'
import { Drawer } from './Drawer'
import { usePendingCount } from './SidebarBlocks'
import styles from './BottomNav.module.css'

/**
 * As telas da barra: as de todo dia, ao alcance do polegar. As outras ficam em "Mais", com os grupos do menu
 * lateral do PC.
 */
export const BAR_SCREENS: Screen[] = ['inicio', 'lancamentos', 'cartoes']
/** As telas de "Mais", nos grupos do menu lateral (sem as da barra), e Configurações no fim. */
export const MORE_SECTIONS: { label: string; screens: Screen[] }[] = [
  ...MENU_SECTIONS.map((s) => ({ label: s.label, screens: s.screens.filter((x) => !BAR_SCREENS.includes(x)) })).filter((s) => s.screens.length > 0),
  { label: 'Grão', screens: ['configuracoes'] }
]

function open(screen: Screen, go: (s: Screen) => void): void {
  if (screen === 'cartoes') closeCard()
  if (screen === 'investimentos') closeInvestment()
  go(screen)
}

/**
 * No celular, o menu é esta barra embaixo: Início, Lançamentos, o "Lançar" no meio, Cartões e "Mais" (uma folha
 * com as outras telas). Todos com o nome embaixo do ícone; a aberta (ou "Mais", quando a aberta está nela) em
 * destaque.
 */
export function BottomNav() {
  const nav = useNav()
  const [more, setMore] = useState(false)
  const pending = usePendingCount()
  const inMore = !BAR_SCREENS.includes(nav.screen)

  const item = (screen: Screen) => {
    const { label, icon: Icon } = SCREEN_INFO[screen]
    const active = nav.screen === screen
    const count = screen === 'lancamentos' ? pending : 0
    return (
      <button
        key={screen}
        type="button"
        className={styles.item}
        data-active={active || undefined}
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        aria-description={count > 0 ? `${count} ${count === 1 ? 'pendente' : 'pendentes'}` : undefined}
        onClick={() => open(screen, nav.go)}
      >
        <span className={styles.icon}>
          <Icon size={22} strokeWidth={active ? 2 : 1.75} aria-hidden />
          {count > 0 && <span className={styles.badge} aria-hidden />}
        </span>
        <span className={styles.label} aria-hidden>
          {label}
        </span>
      </button>
    )
  }

  return (
    <>
      <nav className={styles.bar} aria-label="Menu">
        {item('inicio')}
        {item('lancamentos')}
        <button type="button" className={styles.launch} aria-label="Novo lançamento" onClick={() => openQuickEntry()}>
          <span className={styles.launchDisc}>
            <Plus size={24} strokeWidth={2} aria-hidden />
          </span>
        </button>
        {item('cartoes')}
        <button
          type="button"
          className={styles.item}
          data-active={inMore || undefined}
          aria-label="Mais"
          aria-haspopup="dialog"
          aria-expanded={more}
          aria-description={inMore ? `Aberta: ${SCREEN_INFO[nav.screen].label}` : undefined}
          onClick={() => setMore(true)}
        >
          <span className={styles.icon}>
            <Ellipsis size={22} strokeWidth={inMore ? 2 : 1.75} aria-hidden />
          </span>
          <span className={styles.label} aria-hidden>
            {inMore ? SCREEN_INFO[nav.screen].label : 'Mais'}
          </span>
        </button>
      </nav>

      <Drawer open={more} onClose={() => setMore(false)} title="Mais">
        <div className={styles.sections}>
          {MORE_SECTIONS.map((section) => (
            <section key={section.label} aria-label={section.label}>
              <ul className={styles.list}>
                {section.screens.map((screen) => {
                  const { label, icon: Icon } = SCREEN_INFO[screen]
                  const active = nav.screen === screen
                  return (
                    <li key={screen}>
                      <button
                        type="button"
                        className={styles.row}
                        data-active={active || undefined}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          setMore(false)
                          open(screen, nav.go)
                        }}
                      >
                        <span className={styles.rowIcon}>
                          <Icon size={20} strokeWidth={1.75} aria-hidden />
                        </span>
                        <span className={styles.rowLabel}>{label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      </Drawer>
    </>
  )
}
