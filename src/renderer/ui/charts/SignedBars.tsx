import { formatBRL } from '@shared/money'
import { useWidth } from './useWidth'
import styles from './SignedBars.module.css'

export interface SignedDatum {
  key: string
  label: string
  /** Centavos, com sinal: acima da linha do zero quando positivo, abaixo quando negativo. */
  value: number
}

const LABEL_ROOM = 18 // o valor acima (ou abaixo) da barra
const MIN_BAR = 2

/**
 * Barras com sinal em volta da linha do zero (a sobra de cada mês: positiva para cima, em verde; negativa para
 * baixo, em vermelho), com o valor de cada uma e o nome embaixo. Para leitores de tela, a mesma tabela de valores dos
 * outros gráficos.
 */
export function SignedBars({ data, label, height = 140 }: { data: SignedDatum[]; label: string; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>(420)
  const n = data.length
  const maxUp = Math.max(0, ...data.map((d) => d.value))
  const maxDown = Math.max(0, ...data.map((d) => -d.value))
  const span = maxUp + maxDown
  // A linha do zero divide a altura na proporção do que sobe e do que desce (sem nada, no meio).
  const up = span === 0 ? height / 2 : (height * maxUp) / span
  const zero = LABEL_ROOM + up
  const total = height + LABEL_ROOM * 2
  const slot = n > 0 ? width / n : width
  const barWidth = Math.max(10, Math.min(36, slot * 0.5))
  const size = (v: number) => (span === 0 || v === 0 ? 0 : Math.max(MIN_BAR, (Math.abs(v) / span) * height))
  const short = (v: number) => formatBRL(v).replace(/,\d\d$/, '')
  return (
    <figure className={styles.figure} role="group" aria-label={label}>
      <div ref={ref} className={styles.plot}>
        <svg className={styles.svg} width={width} height={total} aria-hidden focusable="false">
          <line x1={0} x2={width} y1={zero} y2={zero} className={styles.zero} />
          {data.map((d, i) => {
            const h = size(d.value)
            const x = slot * i + (slot - barWidth) / 2
            const y = d.value >= 0 ? zero - h : zero
            const ty = d.value >= 0 ? y - 5 : y + h + 13
            return (
              <g key={d.key} data-sign={Math.sign(d.value)}>
                <rect x={x} y={y} width={barWidth} height={h} rx={Math.min(6, barWidth / 2)} className={d.value < 0 ? styles.down : styles.up} />
                <text x={slot * i + slot / 2} y={ty} textAnchor="middle" className={styles.value}>
                  {d.value === 0 ? '0' : short(d.value)}
                </text>
              </g>
            )
          })}
        </svg>
        <div className={styles.labels} style={{ gridTemplateColumns: `repeat(${Math.max(1, n)}, 1fr)` }} aria-hidden>
          {data.map((d) => (
            <span key={d.key}>{d.label}</span>
          ))}
        </div>
      </div>
      <table className="visually-hidden">
        <caption>{label}</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.key}>
              <th scope="row">{d.label}</th>
              <td>{formatBRL(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
