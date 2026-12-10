import { closeCard, MENU_SECTIONS, SCREEN_INFO, useNav, type Screen } from '../nav'
import styles from './BottomNav.module.css'

const SCREENS: Screen[] = [...MENU_SECTIONS.flatMap((s) => s.screens), 'configuracoes']

/** No celular, o menu é esta barra embaixo: um ícone por tela, com o nome só da tela aberta. */
export function BottomNav() {
  const nav = useNav()
  return (
    <nav className={styles.bar} aria-label="Menu">
      {SCREENS.map((screen) => {
        const { label, icon: Icon } = SCREEN_INFO[screen]
        const active = nav.screen === screen
        return (
          <button
            key={screen}
            type="button"
            className={styles.item}
            data-active={active || undefined}
            aria-current={active ? 'page' : undefined}
            aria-label={label}
            onClick={() => {
              if (screen === 'cartoes') closeCard()
              nav.go(screen)
            }}
          >
            <Icon size={21} strokeWidth={1.75} aria-hidden />
            {active && <span className={styles.label}>{label}</span>}
          </button>
        )
      })}
    </nav>
  )
}
