import styles from './Switch.module.css'

/** Interruptor de ligar e desligar ("Repetir todo mês", "Lançar automaticamente"). */
export function Switch({ checked, onChange, children }: { checked: boolean; onChange(v: boolean): void; children: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={styles.switch} onClick={() => onChange(!checked)}>
      <span className={styles.track} aria-hidden>
        <span className={styles.thumb} />
      </span>
      {children}
    </button>
  )
}
