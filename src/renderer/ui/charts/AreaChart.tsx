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

/**
 * Escala vertical com o zero sempre dentro: uma área se lê como quantidade medida a
 * partir da base, então cortar a base exageraria a variação. Aguenta valores todos
 * iguais, um só ponto diferente de zero e negativos.
 */
export function scaleY(values: number[], top: number, bottom: number): (v: number) => number {
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  if (!(max > min)) return () => (top + bottom) / 2
  const pad = (max - min) * 0.08
  const lo = min < 0 ? min - pad : 0
  const hi = max > 0 ? max + pad : 0
  return (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top)
}

/** Área com degradê suave, rótulos embaixo e o último ponto destacado com o valor. */
export function AreaChart({ points, label, height = 170, format = formatBRL }: AreaChartProps) {
  const reduced = useReducedMotion()
  const [ref, width, ready] = useWidth<HTMLDivElement>(420)
  // Mouse e teclado em separado: o mouse só mostra; só o teclado muda o valor anunciado.
  const [hovered, setHovered] = useState<number | null>(null)
  const [cursor, setCursor] = useState<number | null>(null) // posição do teclado, com o foco no gráfico
  const id = `area-${useId().replace(/[^a-zA-Z0-9]/g, '')}`

  const n = ready ? points.length : 0
  const inRange = (i: number | null) => (i !== null && i < n ? i : null)
  const active = inRange(hovered) ?? inRange(cursor)
  const bottom = height - BOTTOM
  const floor = bottom - 6
  const step = n <= 1 ? 0 : (width - 2 * PAD_X) / (n - 1)
  const xOf = (i: number) => (n <= 1 ? width / 2 : PAD_X + i * step)
  const values = points.map((p) => p.value)
  const yOf = n > 0 ? scaleY(values, TOP, floor) : () => floor
  const pts: Pt[] = points.map((p, i) => [xOf(i), yOf(p.value)])
  const line = monotonePath(pts)
  // A área fecha na linha do zero: acima dela o que é positivo, abaixo o negativo.
  const zeroY = r(yOf(0))
  const area = n > 0 ? `${line}L${r(pts[n - 1][0])},${zeroY}L${r(pts[0][0])},${zeroY}Z` : ''
  const hasNegative = n > 0 && Math.min(...values) < 0

  const last = n - 1
  const shown = active ?? last
  const pointText = (i: number) => `${points[i].label} · ${format(points[i].value)}`
  const tagText = active === null || active === last ? format(points[last]?.value ?? 0) : pointText(active)
  const half = (tagText.length * CHAR_PX) / 2 + 12
  const tagLeft = n > 0 ? Math.min(Math.max(pts[shown][0], half), Math.max(half, width - half)) : 0

  const draw = { duration: 0.9, ease: [0.22, 1, 0.36, 1] as const }
  const fillTransition = reduced ? { d: { duration: 0 }, opacity: reducedFade } : { d: spring.soft, opacity: { duration: 0.7, delay: 0.35 } }

  /** Ponto mais próximo do cursor na horizontal. */
  function onMouseMove(event: React.MouseEvent<HTMLDivElement>): void {
    if (n === 0) return
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left
    setHovered(n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round((x - PAD_X) / step))))
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (n === 0) return
    const current = inRange(cursor) ?? last
    const next =
      event.key === 'ArrowLeft' ? current - 1 : event.key === 'ArrowRight' ? current + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? last : null
    if (next === null) return
    event.preventDefault()
    setHovered(null)
    setCursor(Math.min(last, Math.max(0, next)))
  }

  return (
    <figure className={styles.figure} role="group" aria-label={label}>
      <div
        ref={ref}
        className={styles.area}
        style={{ height }}
        // Um controle que anda pelos meses com as setas: o leitor de tela anuncia o mês e o
        // valor a cada tecla (aria-valuetext), e nada quando o mouse passa.
        role={n > 0 ? 'slider' : undefined}
        aria-label={n > 0 ? `${label} por mês` : undefined}
        aria-orientation={n > 0 ? 'horizontal' : undefined}
        aria-valuemin={n > 0 ? 0 : undefined}
        aria-valuemax={n > 0 ? last : undefined}
        aria-valuenow={n > 0 ? (inRange(cursor) ?? last) : undefined}
        aria-valuetext={n > 0 ? pointText(inRange(cursor) ?? last) : undefined}
        tabIndex={n > 0 ? 0 : undefined}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setHovered(null)}
        onFocus={() => setCursor((current) => current ?? last)}
        onBlur={() => setCursor(null)}
        onKeyDown={onKeyDown}
      >
        {n > 0 && (
          <svg className={styles.svg} width={width} height={height} aria-hidden focusable="false">
            <defs>
              {/* Degradê mais forte longe do zero, dos dois lados. */}
              <linearGradient id={`${id}-up`} gradientUnits="userSpaceOnUse" x1="0" y1={TOP} x2="0" y2={zeroY}>
                <stop offset="0%" className={styles.fillStrong} />
                <stop offset="100%" className={styles.fillFaint} />
              </linearGradient>
              <linearGradient id={`${id}-down`} gradientUnits="userSpaceOnUse" x1="0" y1={zeroY} x2="0" y2={floor}>
                <stop offset="0%" className={styles.fillFaint} />
                <stop offset="100%" className={styles.fillStrong} />
              </linearGradient>
              <clipPath id={`${id}-above`}>
                <rect x={0} y={0} width={width} height={Math.max(0, zeroY)} />
              </clipPath>
              <clipPath id={`${id}-below`}>
                <rect x={0} y={zeroY} width={width} height={Math.max(0, height - zeroY)} />
              </clipPath>
            </defs>
            {/* Entrada: a linha se desenha da esquerda para a direita e o degradê aparece por baixo. */}
            <motion.path
              className={styles.areaFill}
              fill={`url(#${id}-up)`}
              clipPath={`url(#${id}-above)`}
              initial={{ d: area, opacity: 0 }}
              animate={{ d: area, opacity: 1 }}
              transition={fillTransition}
            />
            {hasNegative && (
              <motion.path
                className={styles.areaFill}
                fill={`url(#${id}-down)`}
                clipPath={`url(#${id}-below)`}
                initial={{ d: area, opacity: 0 }}
                animate={{ d: area, opacity: 1 }}
                transition={fillTransition}
              />
            )}
            {hasNegative && <line className={styles.zero} x1={0} x2={width} y1={zeroY} y2={zeroY} />}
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
            <span key={i} style={{ left: pts[i][0] }} data-last={i === last || undefined} data-active={i === active || undefined}>
              {p.label}
            </span>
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
