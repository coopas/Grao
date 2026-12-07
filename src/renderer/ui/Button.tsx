import { motion, type HTMLMotionProps } from 'motion/react'
import type { LucideIcon } from 'lucide-react'
import { spring, useReducedMotion } from './motion'
import styles from './Button.module.css'

type Variant = 'primary' | 'secondary' | 'ghost'

interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: Variant
  icon?: LucideIcon
  children?: React.ReactNode
}

export function Button({ variant = 'secondary', icon: Icon, children, className, type = 'button', ...rest }: ButtonProps) {
  const reduced = useReducedMotion()
  return (
    <motion.button
      type={type}
      className={[styles.button, styles[variant], className].filter(Boolean).join(' ')}
      whileHover={reduced ? undefined : { y: -1 }}
      whileTap={reduced ? undefined : { scale: 0.97 }}
      transition={spring.snappy}
      {...rest}
    >
      {Icon && <Icon size={17} strokeWidth={1.75} aria-hidden />}
      {children}
    </motion.button>
  )
}
