import { AnimatePresence, motion } from 'motion/react'
import { CircleUser } from 'lucide-react'
import { Art } from '../ui/Art'
import { useAnyDialogOpen } from '../ui/dialog'
import { useCornerNinoHidden } from './presence'
import { reducedFade, spring, useReducedMotion } from '../ui/motion'
import styles from './NinoCorner.module.css'

const NINO_SIZE = 64 // igual a --nino-size

/**
 * Nino parado no canto inferior direito, flutuando de leve. Some com gaveta ou modal aberta
 * e quando a tela já mostra o Nino grande.
 */
export function NinoCorner() {
  const dialogOpen = useAnyDialogOpen()
  const screenHides = useCornerNinoHidden()
  const hidden = dialogOpen || screenHides
  const reduced = useReducedMotion()

  return (
    <AnimatePresence>
      {!hidden && (
        <motion.div
          className={styles.corner}
          initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8, filter: 'blur(4px)' }}
          animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, filter: 'blur(0px)' }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8, filter: 'blur(4px)' }}
          transition={reduced ? reducedFade : spring.soft}
        >
          <motion.div
            animate={reduced ? { y: 0 } : { y: [0, -5, 0] }}
            transition={reduced ? { duration: 0 } : { duration: 3.2, ease: 'easeInOut', repeat: Infinity }}
          >
            <Art name="nino/parado" size={NINO_SIZE} fallbackIcon={CircleUser} label="Nino" className={styles.art} />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
