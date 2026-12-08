import type { LucideIcon } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import { Art } from './Art'
import { Button } from './Button'
import styles from './EmptyState.module.css'

/** A única ação de um estado vazio: sempre o botão principal. */
export interface EmptyAction {
  label: string
  icon?: LucideIcon
  onClick(): void
}

interface EmptyStateProps {
  /** Arte do Nino para o vazio (do manifesto). */
  art: ArtKey
  fallbackIcon: LucideIcon
  title: string
  /** Uma frase: o que aparece aqui e como começar. */
  text?: string
  action?: EmptyAction
  /**
   * `page` (padrão): no meio da tela, arte pequena em cima. `band`: uma faixa baixa (arte ao lado), para caber
   * dentro de outro bloco sem empurrá-lo (o mês vazio do calendário, a busca sem resultado).
   */
  variant?: 'page' | 'band'
}

/**
 * O estado vazio do app, um só formato em toda tela (Contas, Cartões, Contas fixas, Lançamentos, o mês vazio do
 * Calendário): a arte pequena do Nino, o título, uma frase e uma ação principal. O convite da primeira abertura
 * no Início é outra coisa (o boas-vindas, maior).
 */
export function EmptyState({ art, fallbackIcon, title, text, action, variant = 'page' }: EmptyStateProps) {
  return (
    <div className={styles.empty} data-variant={variant}>
      <Art name={art} size={variant === 'band' ? 72 : 120} fallbackIcon={fallbackIcon} label={title} className={styles.art} />
      <div className={styles.body}>
        <h2 className={styles.title}>{title}</h2>
        {text && <p className={styles.text}>{text}</p>}
        {action && (
          <div className={styles.action}>
            <Button variant="primary" icon={action.icon} onClick={action.onClick}>
              {action.label}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
