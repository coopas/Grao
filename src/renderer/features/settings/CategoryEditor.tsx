import { useId, useState, type FormEvent } from 'react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { CATEGORY_ICON } from '../transaction-form/options'
import styles from './CategoryEditor.module.css'

/** Toda arte de categoria do manifesto (despesa e receita), na ordem dele. */
export const CATEGORY_ART_KEYS = ART_KEYS.filter((key) => key.startsWith('categorias/'))

/** "contas-de-casa" -> "Contas de casa": o nome da arte para quem usa leitor de tela. */
export function artLabel(key: ArtKey): string {
  const text = key.slice(key.indexOf('/') + 1).replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface CategoryEditorProps {
  /** Quais campos aparecem: criar mostra os dois, renomear só o nome, trocar a arte só a arte. */
  fields: { name: boolean; art: boolean }
  initialName: string
  initialArt: ArtKey | null
  submitLabel: string
  onSubmit(value: { name: string; artKey: ArtKey | null }): Promise<string | null>
  onClose(): void
}

/** Conteúdo do modal de criar, renomear e trocar a arte de uma categoria. */
export function CategoryEditor({ fields, initialName, initialArt, submitLabel, onSubmit, onClose }: CategoryEditorProps) {
  const ids = { name: useId(), error: useId(), art: useId() }
  const [name, setName] = useState(initialName)
  const [art, setArt] = useState<ArtKey | null>(initialArt)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    if (fields.name && name.trim().length === 0) {
      setError('Dê um nome à categoria (até 60 caracteres)')
      return
    }
    setSaving(true)
    try {
      setError(await onSubmit({ name: name.trim(), artKey: art }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {fields.name && (
        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.name}>
            Nome
          </label>
          <input
            id={ids.name}
            className={styles.text}
            type="text"
            autoComplete="off"
            autoFocus
            placeholder="Ex.: Padaria"
            value={name}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? ids.error : undefined}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
          {error && (
            <p id={ids.error} className={styles.error} role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      {fields.art && (
        <div className={styles.field}>
          <span className={styles.label} id={ids.art}>
            Arte
          </span>
          <div className={styles.grid} role="radiogroup" aria-labelledby={ids.art}>
            {CATEGORY_ART_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={art === key}
                aria-label={artLabel(key)}
                title={artLabel(key)}
                className={styles.tile}
                data-selected={art === key || undefined}
                onClick={() => setArt(key)}
              >
                <Art name={key} size={44} fallbackIcon={CATEGORY_ICON} label="" />
              </button>
            ))}
          </div>
          {!fields.name && error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      <div className={styles.actions}>
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
