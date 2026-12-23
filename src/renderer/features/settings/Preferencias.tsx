import { HardDrive, SunMoon, Wind } from 'lucide-react'
import { Button } from '../../ui/Button'
import { useMotionPrefs } from '../../ui/motion'
import { Segmented } from '../../ui/Segmented'
import { getThemePref, setThemePref, useThemePref, type ThemePref } from '../../theme'
import { useToast } from '../../ui/Toast'
import { saveReduceMotion } from './motionPref'
import { saveThemePref } from './themePref'
import { Atualizacoes } from './Atualizacoes'
import { CaixinhasPrefs } from './CaixinhasPrefs'
import { SegundoPlano } from './SegundoPlano'
import { VerificarDados } from './VerificarDados'
import { backgroundAvailable } from '../background/backgroundAvailable'
import { updateAvailable } from '../update/updateStore'
import styles from './Preferencias.module.css'

const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: 'sistema', label: 'Sistema' },
  { value: 'claro', label: 'Claro' },
  { value: 'escuro', label: 'Escuro' }
]

/** `onOpenBackup` troca para a aba Backup das configurações. */
export function Preferencias({ onOpenBackup }: { onOpenBackup?(): void }) {
  const { reduceMotion, setReduceMotion } = useMotionPrefs()
  const toast = useToast()
  const themePref = useThemePref()

  async function chooseTheme(value: string): Promise<void> {
    const previous = getThemePref()
    const next = value as ThemePref
    if (next === previous) return
    setThemePref(next) // vale na hora; se a gravação falhar, volta
    const result = await saveThemePref(next)
    if (!result.ok) {
      setThemePref(previous)
      toast.show(result.error)
    }
  }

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
            <SunMoon size={18} strokeWidth={1.75} />
          </span>
          <div className={styles.text}>
            <span id="pref-tema" className={styles.label}>
              Tema
            </span>
            <span className={styles.hint}>Sistema acompanha o claro ou escuro do Windows.</span>
          </div>
          <Segmented options={THEME_OPTIONS} value={themePref} onChange={chooseTheme} label="Tema" />
        </div>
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
              O Grão não envia os seus dados pela internet. Com uma caixinha do CDI, ele busca as taxas no Banco Central, sem mandar nada seu. Só uma IA que você ligar na aba IA pode lê-los. Na aba Backup você exporta uma cópia e vê as cópias
              automáticas.
            </span>
          </div>
          {onOpenBackup && <Button onClick={onOpenBackup}>Abrir Backup</Button>}
        </div>
        <div className={styles.spaced}>
          <VerificarDados />
        </div>
      </section>

      <CaixinhasPrefs />

      {backgroundAvailable() && <SegundoPlano />}

      {updateAvailable() && <Atualizacoes />}
    </div>
  )
}
