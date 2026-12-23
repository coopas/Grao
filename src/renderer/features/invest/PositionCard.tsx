import { ArrowDownToLine, ArrowUpFromLine, PiggyBank } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import type { ISODate } from '@shared/dates'
import type { Position } from '@shared/invest'
import { gainBp, shareBp, shortDate } from '@core/invest'
import { formatPercentBp } from '@core/planning'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { accountArt } from '../banks/bankArt'
import { useAvailableBanks } from '../banks/useBanks'
import { ProgressBar } from '../planning/BudgetRows'
import { Money } from './Money'
import { liquidityText, needsCare, productText, shownCents, statusText, valueLabel } from './text'
import styles from './Invest.module.css'

/** "+0,14%" ou "−0,02%". */
export const signedPercent = (bp: number): string => `${bp < 0 ? '−' : '+'}${formatPercentBp(Math.abs(bp))}`

/** O andamento da meta de uma caixinha. */
export function GoalLine({ position: p }: { position: Position }) {
  if (p.goalCents === null || p.goalPercent === null) return null
  return (
    <div className={styles.goal}>
      <ProgressBar percent={p.goalPercent} label={`${p.name}: ${p.goalPercent}% da meta`} tone={p.goalPercent >= 100 ? 'done' : 'ok'} />
      <p className={styles.quiet}>
        {`${Math.min(p.goalPercent, 999)}% de `}
        <Money cents={p.goalCents} />
        {p.goalBasis === 'principal' && ' (sobre o aplicado)'}
      </p>
    </div>
  )
}

/** Uma caixinha na lista: o valor, a meta, quando dá para resgatar e a situação. O resto fica no detalhe. */
export function PositionCard({ position: p, today, percent, totalCents, onOpen, onContribute, onRedeem }: {
  position: Position; today: ISODate; percent: boolean; totalCents: number
  onOpen(): void; onContribute(): void; onRedeem(): void
}) {
  const banks = useAvailableBanks()
  const gain = gainBp(p)
  const share = shareBp(p.grossCents, totalCents)
  return (
    <Card className={styles.position}>
      <div className={styles.positionTop}>
        <Art name={(p.goalArt as ArtKey | null) ?? accountArt({ type: 'investimento', bank: p.bank ?? undefined }, banks)} size={48} fallbackIcon={PiggyBank} label="" />
        <div className={styles.titles}>
          <h2 className={styles.name}>
            <button type="button" className={styles.nameButton} onClick={onOpen}>
              {p.name}
            </button>
          </h2>
          <p className={styles.quiet}>{[p.institution, productText(p)].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {percent && p.mode === 'cdi' ? (
        <div>
          <p className={styles.figure}>{gain === null ? 'Sem estimativa' : signedPercent(gain)}</p>
          <p className={styles.quiet}>{`rendimento bruto sobre o aplicado${share === null ? '' : ` · ${formatPercentBp(share)} do total`}`}</p>
        </div>
      ) : (
        <div>
          <p className={styles.figure}>{percent ? (share === null ? '0%' : formatPercentBp(share)) : <Money cents={shownCents(p)} />}</p>
          <p className={styles.quiet}>{percent ? 'do total guardado' : valueLabel(p)}</p>
        </div>
      )}
      <GoalLine position={p} />
      <p className={styles.quiet}>{liquidityText(p, today)}</p>
      <p className={styles.status} data-care={needsCare(p) || undefined}>
        {p.toReconcile ? 'Há um resgate a conciliar' : statusText(p, today)}
      </p>
      {p.inTransitCents > 0 && (
        <p className={styles.quiet}>
          <Money cents={p.inTransitCents} /> a caminho{p.inTransitOn ? `, deve cair em ${shortDate(p.inTransitOn, today)}` : ''}
        </p>
      )}
      <div className={styles.buttons}>
        <Button variant="secondary" icon={ArrowDownToLine} onClick={onContribute}>
          Aporte
        </Button>
        <Button variant="ghost" icon={ArrowUpFromLine} onClick={onRedeem}>
          Resgate
        </Button>
      </div>
    </Card>
  )
}
