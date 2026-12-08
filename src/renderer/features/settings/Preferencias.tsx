import { HardDrive, Wind } from 'lucide-react'
import { Button } from '../../ui/Button'
import { useMotionPrefs } from '../../ui/motion'
import { useToast } from '../../ui/Toast'
import { saveReduceMotion } from './motionPref'
import styles from './Preferencias.module.css'

/** `onOpenBackup` troca para a aba Backup das configurações. */
export function Preferencias({ onOpenBackup }: { onOpenBackup?(): void }) {
  const { reduceMotion, setReduceMotion } = useMotionPrefs()
  const toast = useToast()

  async function toggle(): Promise<void> {
    const next = !reduceMotion
    setReduceMotion(next) // vale na hora; se a gravação falhar, volta
    const result = await saveReduceMotion(next)
    if (!result.ok) {
      setReduceMotion(!next)
      toast.show(result.error)
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.panel} aria-labelledby="pref-aparencia">
        <h2 id="pref-aparencia" className={styles.heading}>
          Aparência
        </h2>
        <div className={styles.row}>
          <span className={styles.icon} aria-hidden>
            <Wind size={18} strokeWidth={1.75} />
          </span>
          <div className={styles.text}>
            <span id="pref-movimento" className={styles.label}>
              Reduzir movimento
            </span>
            <span id="pref-movimento-desc" className={styles.hint}>
              Para as molas, os desfoques e as transições: as telas trocam sem animação.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={reduceMotion}
            aria-labelledby="pref-movimento"
            aria-describedby="pref-movimento-desc"
            className={styles.switch}
            onClick={toggle}
          >
            <span className={styles.track} aria-hidden>
              <span className={styles.thumb} />
            </span>
          </button>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="pref-dados">
        <h2 id="pref-dados" className={styles.heading}>
          Dados
        </h2>
        <div className={styles.row}>
          <span className={styles.icon} aria-hidden>
            <HardDrive size={18} strokeWidth={1.75} />
          </span>
          <div className={styles.text}>
            <span className={styles.label}>Seus dados ficam neste computador</span>
            <span className={styles.hint}>
              Nada é enviado pela internet. Na aba Backup você exporta uma cópia e vê as cópias automáticas.
            </span>
          </div>
          {onOpenBackup && <Button onClick={onOpenBackup}>Abrir Backup</Button>}
        </div>
      </section>
    </div>
  )
}
