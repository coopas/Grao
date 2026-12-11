import type { ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { openQuickEntry } from '../features/transaction-form/QuickEntry'
import { Button } from '../ui/Button'
import { useNarrow } from '../ui/narrow'
import styles from './ScreenHeader.module.css'

/**
 * Título da tela; à direita, as ações dela e o "+ Lançar". Uma tela mostra um botão principal só: enquanto ela
 * mostra o seu estado vazio (com a ação principal dele), o "Lançar" fica secundário (`launch="secondary"`); se a
 * ação do vazio já é lançar, ele sai (`launch="none"`). No celular ele sai sempre: o "Lançar" fica no meio da barra
 * de baixo, em todas as telas.
 */
export function ScreenHeader({ title, subtitle, actions, launch = 'primary' }: {
  title: string; subtitle?: ReactNode; actions?: ReactNode; launch?: 'primary' | 'secondary' | 'none'
}) {
  const narrow = useNarrow()
  return (
    <header className={styles.header}>
      <div className={styles.text}>
        <h1 className={styles.title}>{title}</h1>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
      <div className={styles.actions}>
        {actions}
        {launch !== 'none' && !narrow && (
          <Button variant={launch} icon={Plus} onClick={() => openQuickEntry()} title="Novo lançamento (Ctrl+N)">
            Lançar
          </Button>
        )}
      </div>
    </header>
  )
}
