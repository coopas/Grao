import type { ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { openQuickEntry } from '../features/transaction-form/QuickEntry'
import { Button } from '../ui/Button'
import styles from './ScreenHeader.module.css'

/** Título da tela; à direita, as ações dela e o "+ Lançar", presente em todas as telas. */
export function ScreenHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className={styles.header}>
      <div className={styles.text}>
        <h1 className={styles.title}>{title}</h1>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
      <div className={styles.actions}>
        {actions}
        <Button variant="primary" icon={Plus} onClick={() => openQuickEntry()} title="Novo lançamento (Ctrl+N)">
          Lançar
        </Button>
      </div>
    </header>
  )
}
