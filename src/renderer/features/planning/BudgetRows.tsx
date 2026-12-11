import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import { formatBRL } from '@shared/money'
import type { BudgetLine } from '@core/planning'
import { Art } from '../../ui/Art'
import { CATEGORY_ICON } from '../transaction-form/options'
import styles from './Planning.module.css'

const ART_SET = new Set<string>(ART_KEYS)

/** A barra de um valor contra um alvo: cheia em 100% (o que passa fica na frase), com o tom pelo andamento. */
export function ProgressBar({ percent, label, tone }: { percent: number; label: string; tone?: 'ok' | 'near' | 'over' | 'done' }) {
  const shown = Math.max(0, Math.min(100, percent))
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      data-tone={tone ?? (percent >= 100 ? 'over' : percent >= 80 ? 'near' : 'ok')}
    >
      <span className={styles.fill} style={{ width: `${shown}%` }} />
    </div>
  )
}

/** As categorias com limite: gasto de limite, a barra e "sobram" ou "passou". */
export function BudgetRows({ lines }: { lines: BudgetLine[] }) {
  return (
    <ul className={styles.budgets}>
      {lines.map((l) => (
        <li key={l.categoryId} className={styles.budget}>
          <Art
            name={l.artKey && ART_SET.has(l.artKey) ? (l.artKey as ArtKey) : 'categorias/outros-despesa'}
            size={32}
            fallbackIcon={CATEGORY_ICON}
            label=""
          />
          <div className={styles.budgetBody}>
            <div className={styles.budgetLine}>
              <span className={styles.budgetName}>{l.name}</span>
              <span className={styles.budgetAmounts}>
                {`${formatBRL(l.spentCents)} de ${formatBRL(l.limitCents)}`}
              </span>
            </div>
            <ProgressBar percent={l.percent} label={`${l.name}: ${l.percent}% do limite`} />
            <p className={styles.budgetNote} data-over={l.overCents > 0 || undefined}>
              {l.overCents > 0 ? `Passou ${formatBRL(l.overCents)}` : l.leftCents === 0 ? 'No limite' : `Sobram ${formatBRL(l.leftCents)}`}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}
