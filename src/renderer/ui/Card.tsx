import { motion, type HTMLMotionProps } from 'motion/react'
import { spring, useReducedMotion } from './motion'
import styles from './Card.module.css'

interface CardProps extends Omit<HTMLMotionProps<'section'>, 'title' | 'children'> {
  /** Rótulo pequeno em cinza no topo do cartão. */
  label?: string
  children?: React.ReactNode
}

/** Painel claro e fosco; sobe 3px no hover. */
export function Card({ label, children, className, ...rest }: CardProps) {
  const reduced = useReducedMotion()
  return (
    <motion.section
      className={[styles.card, className].filter(Boolean).join(' ')}
      whileHover={reduced ? undefined : { y: -3 }}
      transition={spring.soft}
      {...rest}
    >
      {label && <h2 className={styles.label}>{label}</h2>}
      {children}
    </motion.section>
  )
}
