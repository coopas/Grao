import { useMemo, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import styles from './TransactionForm.module.css'

// Mesmos limites que o processo principal impõe (src/main/ipc-guards.ts).
export const TAG_MAX = 40
export const TAGS_MAX = 20
const SUGGESTIONS_SHOWN = 6

const lower = (s: string) => s.toLocaleLowerCase('pt-BR')

interface TagsInputProps {
  id: string
  value: string[]
  onChange(tags: string[]): void
  /** Etiquetas já usadas, para sugerir. */
  known: string[]
}

/** Etiquetas como fichas: Enter ou vírgula adiciona, Backspace no campo vazio tira a última. */
export function TagsInput({ id, value, onChange, known }: TagsInputProps) {
  const [text, setText] = useState('')
  const full = value.length >= TAGS_MAX
  const chosen = useMemo(() => new Set(value.map(lower)), [value])

  const suggestions = useMemo(() => {
    const q = lower(text.trim())
    if (!q) return []
    return known.filter((t) => !chosen.has(lower(t)) && lower(t).includes(q)).slice(0, SUGGESTIONS_SHOWN)
  }, [known, chosen, text])

  function add(raw: string): void {
    const name = raw.trim().slice(0, TAG_MAX)
    setText('')
    if (!name || full || chosen.has(lower(name))) return
    // Mesma etiqueta com outra grafia: usa a que já existe.
    onChange([...value, known.find((t) => lower(t) === lower(name)) ?? name])
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey) || event.key === ',') {
      // Com texto, Enter vira ficha; com o campo vazio, Enter segue e salva o lançamento.
      if (event.key === ',' || text.trim()) {
        event.preventDefault()
        event.stopPropagation()
        add(text)
      }
    } else if (event.key === 'Backspace' && text === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  return (
    <div className={styles.tags}>
      <div className={styles.tagBox}>
        {value.map((tag) => (
          <span key={tag} className={styles.tag}>
            {tag}
            <button type="button" aria-label={`Tirar etiqueta ${tag}`} onClick={() => onChange(value.filter((t) => t !== tag))}>
              <X size={13} strokeWidth={2} aria-hidden />
            </button>
          </span>
        ))}
        <input
          id={id}
          type="text"
          className={styles.tagInput}
          autoComplete="off"
          spellCheck={false}
          maxLength={TAG_MAX}
          disabled={full}
          placeholder={full ? `Até ${TAGS_MAX} etiquetas` : value.length ? '' : 'Ex.: viagem, casa'}
          value={text}
          onChange={(event) => setText(event.target.value.replace(',', ''))}
          onKeyDown={onKeyDown}
          onBlur={() => text.trim() && add(text)}
        />
      </div>
      {suggestions.length > 0 && (
        <div className={styles.suggestions} aria-label="Etiquetas já usadas">
          {suggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              className={styles.chip}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => add(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
