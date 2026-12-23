import { useState } from 'react'
import type { CurveRange, InvestCurve } from '@shared/invest'
import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import { shortDate } from '@core/invest'
import { useInvestCurve } from '../../queries'
import { useToday } from '../../today'
import { useWidth } from '../../ui/charts/useWidth'
import { Button } from '../../ui/Button'
import { Segmented } from '../../ui/Segmented'
import { Money, useHidden } from './Money'
import styles from './Invest.module.css'

const RANGES: { value: CurveRange; label: string }[] = [
  { value: '30d', label: '30 dias' },
  { value: '6m', label: '6 meses' },
  { value: '1a', label: '1 ano' },
  { value: 'tudo', label: 'Tudo' }
]
const HEIGHT = 200
const TOP = 12
const BOTTOM = 26
const LEFT = 4

/**
 * Principal e bruto no tempo. A escala não parte do zero (o rendimento é pequeno perto do aplicado): por isso são
 * linhas, com os limites escritos no eixo. Aportes e resgates são marcados embaixo.
 */
function Lines({ curve, today }: { curve: InvestCurve; today: ISODate }) {
  const [ref, width, ready] = useWidth<HTMLDivElement>(420)
  const [active, setActive] = useState<number | null>(null)
  const hidden = useHidden()
  const pts = curve.points
  const last = pts.length - 1
  const at = active === null || active > last ? last : active
  const values = pts.flatMap((p) => [p.principalCents, p.grossCents])
  const min = Math.min(...values)
  const max = Math.max(...values)
  const floor = HEIGHT - BOTTOM
  const day = (d: ISODate) => Date.parse(`${d}T00:00:00Z`) / 86_400_000
  const start = day(pts[0].date)
  const span = Math.max(1, day(pts[last].date) - start)
  const x = (d: ISODate) => (last === 0 ? width / 2 : LEFT + ((day(d) - start) / span) * (width - 2 * LEFT))
  const y = (v: number) => (max === min ? (TOP + floor) / 2 : floor - 6 - ((v - min) / (max - min)) * (floor - 6 - TOP))
  const path = (pick: (p: (typeof pts)[number]) => number) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(pick(p)).toFixed(1)}`).join('')
  const point = pts[at]
  const say = (i: number) =>
    `${shortDate(pts[i].date, today)}: ${hidden ? 'valores ocultos' : `bruto ${formatBRL(pts[i].grossCents)}, principal ${formatBRL(pts[i].principalCents)}`}`

  function nearest(clientX: number, box: DOMRect): void {
    const target = start + ((clientX - box.left - LEFT) / Math.max(1, width - 2 * LEFT)) * span
    let best = 0
    pts.forEach((p, i) => {
      if (Math.abs(day(p.date) - target) < Math.abs(day(pts[best].date) - target)) best = i
    })
    setActive(best)
  }

  return (
    <>
      <div className={styles.legend} aria-hidden>
        <span className={styles.legendDate}>{shortDate(point.date, today)}</span>
        <span className={styles.legendItem} data-series="bruto">
          Bruto <Money cents={point.grossCents} />
        </span>
        <span className={styles.legendItem} data-series="principal">
          Principal <Money cents={point.principalCents} />
        </span>
      </div>
      <div
        ref={ref}
        className={styles.plot}
        style={{ height: HEIGHT }}
        role="slider"
        aria-label="Principal e bruto no tempo"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={say(at)}
        tabIndex={0}
        onPointerMove={(e) => nearest(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[e.key]
          if (next === undefined) return
          e.preventDefault()
          setActive(Math.min(last, Math.max(0, next)))
        }}
      >
        {ready && (
          <svg width={width} height={HEIGHT} aria-hidden focusable="false">
            <line className={styles.axis} x1={0} x2={width} y1={floor} y2={floor} />
            {active !== null && <line className={styles.axis} x1={x(point.date)} x2={x(point.date)} y1={TOP} y2={floor} />}
            {curve.flows.map((f, i) => (
              <path
                key={i}
                className={styles.flow}
                data-kind={f.kind}
                d={f.kind === 'aporte' ? `M${x(f.date)},${floor - 8}l4,7h-8z` : `M${x(f.date)},${floor - 1}l4,-7h-8z`}
              />
            ))}
            <path className={styles.line} data-series="principal" d={path((p) => p.principalCents)} />
            <path className={styles.line} data-series="bruto" d={path((p) => p.grossCents)} />
            <circle className={styles.point} data-series="principal" r={4} cx={x(point.date)} cy={y(point.principalCents)} />
            <circle className={styles.point} data-series="bruto" r={4} cx={x(point.date)} cy={y(point.grossCents)} />
          </svg>
        )}
        <span className={styles.axisText} style={{ left: 0 }} aria-hidden>
          {shortDate(pts[0].date, today)}
        </span>
        <span className={styles.axisText} style={{ right: 0 }} aria-hidden>
          {shortDate(pts[last].date, today)}
        </span>
      </div>
      <p className={styles.hint}>
        {hidden ? 'A escala não começa do zero.' : `A escala vai de ${formatBRL(min)} a ${formatBRL(max)}, não começa do zero.`} Triângulo para cima: aporte; para baixo: resgate.
        {curve.partial && ' Faltam taxas: o fim da linha repete o último valor calculado.'}
      </p>
      <details className={styles.details}>
        <summary>Ver em tabela</summary>
        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Dia</th>
                <th scope="col">Principal</th>
                <th scope="col">Bruto</th>
              </tr>
            </thead>
            <tbody>
              {[...pts].reverse().map((p) => (
                <tr key={p.date}>
                  <th scope="row">{shortDate(p.date, today)}</th>
                  <td>
                    <Money cents={p.principalCents} />
                  </td>
                  <td>
                    <Money cents={p.grossCents} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  )
}

function Curve({ accountId }: { accountId: number | null }) {
  const today = useToday()
  const [range, setRange] = useState<CurveRange>('6m')
  const curve = useInvestCurve(accountId, range)
  return (
    <div className={styles.form}>
      <Segmented label="Período do gráfico" options={RANGES} value={range} onChange={(v) => setRange(v as CurveRange)} />
      {curve.isError && (
        <p className={styles.error} role="alert">
          {curve.error.message}
        </p>
      )}
      {curve.data && (curve.data.points.length > 1 ? (
        <Lines curve={curve.data} today={today} />
      ) : (
        <p className={styles.note}>O gráfico aparece com pelo menos dois dias de acompanhamento.</p>
      ))}
    </div>
  )
}

/** O gráfico, que só é calculado quando a pessoa abre. */
export function GrowthChart({ accountId }: { accountId: number | null }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Fechar gráfico' : 'Ver gráfico'}
      </Button>
      {open && <Curve accountId={accountId} />}
    </>
  )
}
