import { useId, useState } from 'react'
import { motion } from 'motion/react'
import { formatBRL } from '@shared/money'
import { reducedFade, spring, useReducedMotion } from '../motion'
import { useWidth } from './useWidth'
import styles from './Charts.module.css'

export interface AreaPoint {
  label: string
  /** Valor em centavos; pode ser negativo. */
  value: number
}

interface AreaChartProps {
  points: AreaPoint[]
  /** Nome do gráfico para leitores de tela (legenda da tabela de valores). */
  label: string
  /** Altura total, em px (inclui o valor do último ponto e os rótulos de baixo). */
  height?: number
  format?(value: number): string
}

const TOP = 34 // espaço para o valor do último ponto
const BOTTOM = 26 // rótulos dos pontos
const PAD_X = 16
const CHAR_PX = 7

type Pt = [number, number]

/** Curva monótona (sem passar acima nem abaixo dos pontos), em cúbicas de Bézier. */
export function monotonePath(pts: Pt[]): string {
  if (pts.length === 0) return ''
  if (pts.length === 1) return `M${pts[0][0]},${pts[0][1]}`
  const n = pts.length
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0]
    slopes.push(dx === 0 ? 0 : (pts[i + 1][1] - pts[i][1]) / dx)
  }
  const tangents = pts.map((_, i) => {
    if (i === 0) return slopes[0]
    if (i === n - 1) return slopes[n - 2]
    const a = slopes[i - 1]
    const b = slopes[i]
    return a * b <= 0 ? 0 : Math.sign(a) * Math.min(Math.abs(a), Math.abs(b), Math.abs((a + b) / 2))
  })
  let d = `M${r(pts[0][0])},${r(pts[0][1])}`
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]
    const [x1, y1] = pts[i + 1]
    const h = (x1 - x0) / 3
    d += `C${r(x0 + h)},${r(y0 + tangents[i] * h)},${r(x1 - h)},${r(y1 - tangents[i + 1] * h)},${r(x1)},${r(y1)}`
  }
  return d
}

const r = (v: number) => Math.round(v * 10) / 10

/** Escala vertical que aguenta valores todos iguais, um só ponto diferente de zero e negativos. */
export function scaleY(values: number[], top: number, bottom: number): (v: number) => number {
  const min = Math.min(...values)
  const max = Math.max(...values)
  if (!(max > min)) return () => (top + bottom) / 2
  const pad = (max - min) * 0.12
  const lo = min - pad
  const hi = max + pad
  return (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top)
}

/** Área com degradê suave, rótulos embaixo e o último ponto destacado com o valor. */
export function AreaChart({ points, label, height = 170, format = formatBRL }: AreaChartProps) {
  const reduced = useReducedMotion()
  const [ref, width, ready] = useWidth<HTMLDivElement>(420)
  const [hovered, setActive] = useState<number | null>(null)
  const gradientId = `area-${useId().replace(/[^a-zA-Z0-9]/g, '')}`

  const n = ready ? points.length : 0
  const active = hovered !== null && hovered < n ? hovered : null
  const bottom = height - BOTTOM
  const xOf = (i: number) => (n <= 1 ? width / 2 : PAD_X + (i * (width - 2 * PAD_X)) / (n - 1))
  const yOf = n > 0 ? scaleY(points.map((p) => p.value), TOP, bottom - 6) : () => bottom
  const pts: Pt[] = points.map((p, i) => [xOf(i), yOf(p.value)])
  const line = monotonePath(pts)
  const area = n > 0 ? `${line}L${r(pts[n - 1][0])},${bottom}L${r(pts[0][0])},${bottom}Z` : ''
  const values = points.map((p) => p.value)
  const crossesZero = n > 1 && Math.min(...values) < 0 && Math.max(...values) > 0
  const zeroY = crossesZero ? yOf(0) : null

  const last = n - 1
  const shown = active ?? last
  const tagText = active === null || active === last ? format(points[last]?.value ?? 0) : `${points[active].label} · ${format(points[active].value)}`
  const half = (tagText.length * CHAR_PX) / 2 + 12
  const tagLeft = n > 0 ? Math.min(Math.max(pts[shown][0], half), Math.max(half, width - half)) : 0

  const draw = { duration: 0.9, ease: [0.22, 1, 0.36, 1] as const }

  return (
    <figure className={styles.figure} role="group" aria-label={label}>
      <div ref={ref} className={styles.area} style={{ height }} onMouseLeave={() => setActive(null)}>
        {n > 0 && (
          <svg className={styles.svg} width={width} height={height} aria-hidden focusable="false">
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" className={styles.fillTop} />
                <stop offset="100%" className={styles.fillBottom} />
              </linearGradient>
            </defs>
            {zeroY !== null && <line className={styles.zero} x1={0} x2={width} y1={zeroY} y2={zeroY} />}
            {/* Entrada: a linha se desenha da esquerda para a direita e o degradê aparece por baixo. */}
            <motion.path
              className={styles.areaFill}
              fill={`url(#${gradientId})`}
              initial={{ d: area, opacity: 0 }}
              animate={{ d: area, opacity: 1 }}
              transition={reduced ? { d: { duration: 0 }, opacity: reducedFade } : { d: spring.soft, opacity: { duration: 0.7, delay: 0.35 } }}
            />
            <motion.path
              className={styles.areaLine}
              initial={reduced ? { d: line, opacity: 0 } : { d: line, pathLength: 0 }}
              animate={reduced ? { d: line, opacity: 1 } : { d: line, pathLength: 1 }}
              transition={reduced ? { d: { duration: 0 }, opacity: reducedFade } : { d: spring.soft, pathLength: draw }}
            />
            {active !== null && <line className={styles.guide} x1={pts[active][0]} x2={pts[active][0]} y1={TOP - 4} y2={bottom} />}
            <motion.circle
              className={active !== null && active !== last ? styles.dotMuted : styles.dot}
              r={4.5}
              initial={reduced ? { opacity: 0, cx: pts[last][0], cy: pts[last][1] } : { opacity: 0, scale: 0, cx: pts[last][0], cy: pts[last][1] }}
              animate={{ opacity: 1, scale: 1, cx: pts[last][0], cy: pts[last][1] }}
              transition={reduced ? reducedFade : { ...spring.soft, opacity: { duration: 0.2, delay: 0.7 }, scale: { ...spring.soft, delay: 0.7 } }}
            />
            {active !== null && active !== last && <circle className={styles.dot} r={4.5} cx={pts[active][0]} cy={pts[active][1]} />}
          </svg>
        )}

        {n > 0 && (
          <motion.span
            className={active !== null && active !== last ? styles.tip : styles.tag}
            style={{ left: tagLeft, top: 0, x: '-50%' }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: Math.max(0, pts[shown][1] - 30) }}
            transition={reduced ? { y: { duration: 0 }, opacity: reducedFade } : { y: { duration: active === null ? 0.4 : 0 }, opacity: { duration: 0.25, delay: active === null ? 0.6 : 0 } }}
            aria-hidden
          >
            {tagText}
          </motion.span>
        )}

        <div className={styles.areaLabels} aria-hidden>
          {points.map((p, i) => (
            <span key={i} style={{ left: pts[i][0] }} data-last={i === last || undefined}>
              {p.label}
            </span>
          ))}
        </div>

        <div className={styles.hits} aria-hidden>
          {points.map((p, i) => (
            <span key={i} className={styles.hit} onMouseEnter={() => setActive(i)} />
          ))}
        </div>
      </div>

      <table className="visually-hidden">
        <caption>{label}</caption>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <th scope="row">{p.label}</th>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
