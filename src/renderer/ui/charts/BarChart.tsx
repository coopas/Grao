import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Shapes } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import { formatBRL } from '@shared/money'
import { Art } from '../Art'
import { reducedFade, spring, useReducedMotion } from '../motion'
import { useWidth } from './useWidth'
import styles from './Charts.module.css'

export interface BarDatum {
  /** Identidade estável entre trocas de dados (padrão: o rótulo). */
  key?: string | number
  label: string
  /** Valor em centavos; negativo desenha como zero. */
  value: number
  /** Barra em ciano, com o valor sempre visível. */
  highlight?: boolean
  /** Arte mostrada sob a barra, junto do rótulo. */
  art?: ArtKey
  /** Com `onSelect`, `false` deixa só esta barra sem clique (ex.: "Sem categoria"). */
  selectable?: boolean
}

interface BarChartProps {
  data: BarDatum[]
  /** Nome do gráfico para leitores de tela (legenda da tabela de valores). */
  label: string
  /** Quantas barras no máximo; as primeiras de `data`. */
  limit?: number
  /** Altura da área das barras, em px. */
  height?: number
  format?(value: number): string
  /** Com isto, cada barra vira um botão (clique, Enter e espaço). */
  onSelect?(datum: BarDatum, index: number): void
  /** Texto acessível de cada botão; padrão: "rótulo: valor". */
  selectLabel?(datum: BarDatum, formatted: string): string
}

const TAG_ROOM = 26 // espaço acima da barra mais alta para o valor
const MIN_BAR = 3 // valor positivo pequeno ainda aparece
const ART_SIZE = 28
const MIN_SLOTS = 5
const CHAR_PX = 7 // largura média de um caractere do rótulo flutuante, para não sair do gráfico

/** Barras verticais em SVG próprio: arte e nome embaixo, valor do destaque sempre visível. */
export function BarChart({ data, label, limit = 7, height = 150, format = formatBRL, onSelect, selectLabel }: BarChartProps) {
  const reduced = useReducedMotion()
  const [ref, width, ready] = useWidth<HTMLDivElement>(480)
  const [hovered, setActive] = useState<number | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
  }, [])

  const bars = data.slice(0, Math.max(0, limit))
  const n = bars.length
  // A barra sob o cursor pode sumir numa troca de dados.
  const active = hovered !== null && hovered < n ? hovered : null
  // Poucas barras não se espalham pelo gráfico todo: ao menos 5 vagas, o grupo centrado.
  const slot = width / Math.max(n, MIN_SLOTS)
  const offset = (width - slot * n) / 2
  const barWidth = Math.max(10, Math.min(40, slot * 0.52))
  const radius = Math.min(9, barWidth / 2)
  const max = Math.max(0, ...bars.map((d) => d.value))
  const base = TAG_ROOM + height
  const heightOf = (v: number) => (max <= 0 || v <= 0 ? 0 : Math.max(MIN_BAR, (v / max) * height))
  const centerOf = (i: number) => offset + slot * i + slot / 2
  const columns = n > 0 ? { gridTemplateColumns: `repeat(${n}, ${slot}px)` } : undefined
  const clipId = `bars-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  // Um rótulo flutuante centrado na barra, mas sem passar das bordas do gráfico.
  const clampCenter = (i: number, text: string) => {
    const half = (text.length * CHAR_PX) / 2 + 10
    return Math.min(Math.max(centerOf(i), half), Math.max(half, width - half))
  }

  const geometry = reduced ? { duration: 0 } : spring.soft
  const highlightIndex = bars.findIndex((d) => d.highlight)
  const tags = [ready ? highlightIndex : -1, active].filter((i, pos, all): i is number => i !== null && i >= 0 && all.indexOf(i) === pos)

  return (
    <figure className={styles.figure} role="group" aria-label={label}>
      <div className={styles.barBody}>
        <div ref={ref} className={styles.plot} style={{ height: base }}>
          <svg className={styles.svg} width={width} height={base} aria-hidden focusable="false">
            <defs>
              <clipPath id={clipId}>
                <rect x={0} y={0} width={width} height={base} />
              </clipPath>
            </defs>
            <line className={styles.baseline} x1={0} x2={width} y1={base - 0.5} y2={base - 0.5} />
            {/* Cada barra passa da linha de base pelo raio e é cortada nela: só o topo fica arredondado. */}
            <g clipPath={`url(#${clipId})`}>
              <AnimatePresence initial={!reduced}>
                {(ready ? bars : []).map((d, i) => {
                  const h = heightOf(d.value)
                  const tall = h > 0 ? h + radius : 0
                  const x = centerOf(i) - barWidth / 2
                  return (
                    <motion.rect
                      key={d.key ?? d.label}
                      className={styles.bar}
                      data-bar-shape
                      data-highlight={d.highlight || undefined}
                      data-active={active === i || undefined}
                      rx={radius}
                      initial={reduced ? { opacity: 0, x, width: barWidth, y: base - h, height: tall } : { opacity: 1, x, width: barWidth, y: base, height: 0 }}
                      animate={{ opacity: 1, x, width: barWidth, y: base - h, height: tall }}
                      exit={reduced ? { opacity: 0 } : { y: base, height: 0, opacity: 0 }}
                      transition={
                        reduced
                          ? { ...geometry, opacity: reducedFade }
                          : { ...geometry, delay: mounted.current ? 0 : i * 0.045, opacity: { duration: 0.2 } }
                      }
                    />
                  )
                })}
              </AnimatePresence>
            </g>
          </svg>

          {tags.map((i) => {
            const d = bars[i]
            const value = format(d.value)
            const isTip = i === active
            const text = isTip ? `${d.label} · ${value}` : value
            return (
              <motion.span
                key={isTip ? 'tip' : 'tag'}
                className={isTip ? styles.tip : styles.tag}
                style={{ bottom: 0, x: '-50%' }}
                initial={isTip || reduced ? false : { left: clampCenter(i, text), y: -6, opacity: 0 }}
                animate={{ left: clampCenter(i, text), y: -heightOf(d.value) - 6, opacity: 1 }}
                transition={isTip ? { duration: 0 } : { ...geometry, delay: mounted.current ? 0 : i * 0.045 }}
                aria-hidden
              >
                {text}
              </motion.span>
            )
          })}
        </div>

        <div className={styles.legend} style={columns} aria-hidden>
          {bars.map((d, i) => (
            <motion.span
              key={d.key ?? d.label}
              layout={reduced ? false : 'position'}
              className={styles.legendItem}
              data-highlight={d.highlight || undefined}
              data-active={active === i || undefined}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={reduced ? reducedFade : { ...spring.soft, opacity: { duration: 0.3, delay: mounted.current ? 0.1 : i * 0.045 } }}
            >
              {d.art && <Art name={d.art} size={ART_SIZE} fallbackIcon={Shapes} label="" />}
              <span className={styles.legendText}>{d.label}</span>
            </motion.span>
          ))}
        </div>

        <div className={styles.hits} style={columns} onMouseLeave={() => setActive(null)}>
          {bars.map((d, i) => {
            const common = {
              className: styles.hit,
              onMouseEnter: () => setActive(i),
              onFocus: () => setActive(i),
              onBlur: () => setActive((current) => (current === i ? null : current))
            }
            return onSelect && d.selectable !== false ? (
              <button
                key={d.key ?? d.label}
                type="button"
                {...common}
                data-bar
                aria-label={selectLabel ? selectLabel(d, format(d.value)) : `${d.label}: ${format(d.value)}`}
                onClick={() => onSelect(d, i)}
              />
            ) : (
              <span key={d.key ?? d.label} {...common} aria-hidden />
            )
          })}
        </div>
      </div>

      <table className="visually-hidden">
        <caption>{label}</caption>
        <tbody>
          {bars.map((d) => (
            <tr key={d.key ?? d.label}>
              <th scope="row">{d.label}</th>
              <td>{format(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
