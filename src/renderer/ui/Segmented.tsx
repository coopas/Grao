import { useId, useRef, type KeyboardEvent } from 'react'
import { motion } from 'motion/react'
import { spring, useReducedMotion } from './motion'
import styles from './Segmented.module.css'

interface SegmentedProps {
  options: { value: string; label: string }[]
  value: string
  onChange(value: string): void
  label?: string
}

/** Seletor segmentado com pílula deslizante em mola. Setas movem a seleção. */
export function Segmented({ options, value, onChange, label }: SegmentedProps) {
  const pillId = useId()
  const reduced = useReducedMotion()
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(event: KeyboardEvent, index: number): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = (index + step + options.length) % options.length
    onChange(options[next].value)
    refs.current[next]?.focus()
  }

  return (
    <div className={styles.group} role="radiogroup" aria-label={label}>
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            ref={(el) => {
              refs.current[index] = el
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={styles.option}
            data-selected={selected || undefined}
            onClick={() => onChange(option.value)}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            {selected && (
              <motion.span
                layoutId={pillId}
                className={styles.pill}
                transition={reduced ? { duration: 0 } : spring.snappy}
                aria-hidden
              />
            )}
            <span className={styles.text}>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
