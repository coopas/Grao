import { useEffect, useRef } from 'react'
import { animate, useMotionValue, useMotionValueEvent } from 'motion/react'
import { formatBRL } from '@shared/money'
import { useReducedMotion } from './motion'
import styles from './RollingNumber.module.css'

/** Separa `− R$ 12.480,00` em sinal, inteiro e centavos para tamanhos diferentes. */
function parts(cents: number): { sign: string; whole: string; fraction: string } {
  const text = formatBRL(Math.round(cents))
  const match = /^(\u2212\s)?R\$\s([\d.]+),(\d{2})$/.exec(text)
  if (!match) return { sign: '', whole: text, fraction: '' }
  return { sign: match[1] ? '\u2212' : '', whole: match[2], fraction: match[3] }
}

interface RollingNumberProps {
  cents: number
  className?: string
}

/** Valor em reais que rola até o novo número, com desfoque de movimento ao mudar. */
export function RollingNumber({ cents, className }: RollingNumberProps) {
  const reduced = useReducedMotion()
  const value = useMotionValue(cents)
  const signRef = useRef<HTMLSpanElement>(null)
  const wholeRef = useRef<HTMLSpanElement>(null)
  const fractionRef = useRef<HTMLSpanElement>(null)
  const digitsRef = useRef<HTMLSpanElement>(null)
  const initial = parts(cents)

  useMotionValueEvent(value, 'change', (latest) => {
    const p = parts(latest)
    if (signRef.current) signRef.current.textContent = p.sign
    if (wholeRef.current) wholeRef.current.textContent = p.whole
    if (fractionRef.current) fractionRef.current.textContent = p.fraction
  })

  useEffect(() => {
    if (value.get() === cents) return
    if (reduced) {
      value.set(cents)
      return
    }
    const roll = animate(value, cents, { duration: 0.7, ease: [0.22, 1, 0.36, 1] })
    const digits = digitsRef.current
    const blur = digits
      ? animate(
          digits,
          { filter: ['blur(0px)', 'blur(3px)', 'blur(0px)'] },
          { duration: 0.6, times: [0, 0.3, 1], ease: 'easeOut' }
        )
      : undefined
    // No fim, tira o `filter: blur(0px)` que ficaria no elemento (e o manteria numa camada própria da GPU).
    void blur?.finished.then(() => {
      if (digits) digits.style.filter = ''
    })
    return () => {
      roll.stop()
      blur?.stop()
    }
  }, [cents, reduced, value])

  return (
    <span className={[styles.number, className].filter(Boolean).join(' ')}>
      <span className="visually-hidden">{formatBRL(cents)}</span>
      <span className={styles.digits} ref={digitsRef} aria-hidden>
        <span ref={signRef} className={styles.sign}>
          {initial.sign}
        </span>
        <span className={styles.currency}>R$</span>
        <span ref={wholeRef}>{initial.whole}</span>
        <span className={styles.fraction}>
          ,<span ref={fractionRef}>{initial.fraction}</span>
        </span>
      </span>
    </span>
  )
}
