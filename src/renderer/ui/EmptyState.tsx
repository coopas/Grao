import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import { Art } from './Art'
import styles from './EmptyState.module.css'

interface EmptyStateProps {
  art: ArtKey
  fallbackIcon: LucideIcon
  title: string
  text?: string
  action?: ReactNode
  /** Arte menor e menos respiro: para caber abaixo de filtros em janelas baixas. */
  compact?: boolean
}

export function EmptyState({ art, fallbackIcon, title, text, action, compact = false }: EmptyStateProps) {
  return (
    <div className={styles.empty} data-compact={compact || undefined}>
      <Art name={art} size={compact ? 120 : 168} fallbackIcon={fallbackIcon} label={title} className={styles.art} />
      <h2 className={styles.title}>{title}</h2>
      {text && <p className={styles.text}>{text}</p>}
      {action && <div className={styles.action}>{action}</div>}
    </div>
  )
}
