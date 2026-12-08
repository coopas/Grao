import { useId, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Pencil, Tag, Trash2 } from 'lucide-react'
import { TAG_MAX } from '@shared/limits'
import { callApi, grao } from '../../api'
import { invalidateAll, keys } from '../../queries'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import styles from './Categorias.module.css'
import editor from './CategoryEditor.module.css'
import confirmStyles from './DeleteCategory.module.css'

interface TagUsage {
  name: string
  count: number
}

type Dialog =
  { type: 'rename'; tag: TagUsage } | { type: 'merge'; tag: TagUsage; into: TagUsage; typed: string } | { type: 'delete'; tag: TagUsage }

const TITLES: Record<Dialog['type'], string> = {
  rename: 'Renomear etiqueta',
  merge: 'Juntar etiquetas?',
  delete: 'Excluir etiqueta?'
}

const NAME_ERROR = `Dê um nome à etiqueta (até ${TAG_MAX} caracteres)`
const lower = (s: string) => s.toLocaleLowerCase('pt-BR')
const launches = (n: number) => (n === 1 ? '1 lançamento' : `${n.toLocaleString('pt-BR')} lançamentos`)

/** Configurações › Etiquetas: cada etiqueta em uso, com renomear (ou juntar) e excluir. */
export function Etiquetas() {
  const toast = useToast()
  const { data: tags, isError } = useQuery({ queryKey: keys.tagsUsage, queryFn: () => grao.tags.listWithUsage() })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  // Durante a saída do modal o conteúdo continua o mesmo.
  const last = useRef<Dialog | null>(null)
  if (dialog) last.current = dialog
  const shown = dialog ?? last.current

  /** Depois de uma falha: some o modal se a etiqueta sumiu; senão o aviso explica. */
  async function failed(result: { error: string; codes?: string[] }): Promise<void> {
    toast.show(result.error)
    if (result.codes?.includes('nao-encontrado')) {
      await invalidateAll()
      setDialog(null)
    }
  }

  async function rename(tag: TagUsage, to: string, merge: boolean): Promise<string | null> {
    setBusy(true)
    try {
      const result = await callApi(() => (merge ? grao.tags.rename(tag.name, to, true) : grao.tags.rename(tag.name, to)))
      if (result.ok) {
        await invalidateAll()
        toast.show(result.value.merged ? 'Etiquetas juntadas' : 'Etiqueta renomeada')
        setDialog(null)
        return null
      }
      if (result.codes?.includes('nome')) return NAME_ERROR
      // Outra etiqueta com esse nome apareceu enquanto o modal estava aberto: pede para juntar.
      if (result.codes?.includes('existe')) {
        await invalidateAll()
        const fresh = await grao.tags.listWithUsage().catch(() => [] as TagUsage[])
        const into = fresh.find((t) => lower(t.name) === lower(to.trim()))
        if (into) {
          setDialog({ type: 'merge', tag, into, typed: to })
          return null
        }
      }
      await failed(result)
      return null
    } finally {
      setBusy(false)
    }
  }

  async function remove(tag: TagUsage): Promise<void> {
    setBusy(true)
    try {
      const result = await callApi(() => grao.tags.remove(tag.name))
      if (result.ok) {
        await invalidateAll()
        toast.show(`“${tag.name}” foi excluída`)
        setDialog(null)
        return
      }
      await failed(result)
    } finally {
      setBusy(false)
    }
  }

  /** O nome pedido é de outra etiqueta? Então confirma antes de juntar. */
  function submitName(tag: TagUsage, to: string): Promise<string | null> | string | null {
    const name = to.trim()
    if (name.length < 1 || name.length > TAG_MAX) return NAME_ERROR
    const into = (tags ?? []).find((t) => t.name !== tag.name && lower(t.name) === lower(name))
    if (into) {
      setDialog({ type: 'merge', tag, into, typed: name })
      return null
    }
    if (name === tag.name) {
      setDialog(null)
      return null
    }
    return rename(tag, name, false)
  }

  return (
    <>
      {isError && <p className={styles.notice}>Não foi possível carregar as etiquetas.</p>}
      {tags && (
        <div className={styles.columns}>
          <section className={styles.column} aria-labelledby="etiquetas-titulo">
            <header className={styles.columnHeader}>
              <h2 id="etiquetas-titulo" className={styles.columnTitle}>
                Etiquetas
              </h2>
            </header>
            {tags.length === 0 ? (
              <p className={styles.empty}>
                Nenhuma etiqueta em uso. Elas aparecem aqui quando você marca um lançamento com uma etiqueta (ex.: viagem, casa).
              </p>
            ) : (
              <ul className={styles.tree}>
                {tags.map((tag) => (
                  <li key={tag.name}>
                    <div className={styles.row}>
                      <span className={styles.art}>
                        <span className={styles.badge} style={{ width: 40, height: 40 }} aria-hidden>
                          <Tag size={18} strokeWidth={1.75} />
                        </span>
                      </span>
                      <span className={styles.name}>{tag.name}</span>
                      <span className={styles.count}>{launches(tag.count)}</span>
                      <div className={styles.tools}>
                        <button
                          type="button"
                          className={styles.tool}
                          aria-label={`Renomear ${tag.name}`}
                          title="Renomear"
                          onClick={() => setDialog({ type: 'rename', tag })}
                        >
                          <Pencil size={16} strokeWidth={1.75} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className={styles.tool}
                          aria-label={`Excluir ${tag.name}`}
                          title="Excluir"
                          onClick={() => setDialog({ type: 'delete', tag })}
                        >
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <Modal open={dialog !== null} onClose={() => !busy && setDialog(null)} title={shown ? TITLES[shown.type] : ''}>
        {shown?.type === 'rename' && (
          <RenameForm
            key={shown.tag.name}
            initial={shown.tag.name}
            busy={busy}
            onSubmit={(to) => submitName(shown.tag, to)}
            onClose={() => setDialog(null)}
          />
        )}
        {shown?.type === 'merge' && (
          <>
            <p className={confirmStyles.text}>
              “{shown.tag.name}” ({launches(shown.tag.count)}) passa a ser “{shown.into.name}” ({launches(shown.into.count)}). Um lançamento
              que tinha as duas fica com uma só. Não dá para separar depois.
            </p>
            <div className={confirmStyles.actions}>
              <Button variant="ghost" onClick={() => setDialog({ type: 'rename', tag: shown.tag })}>
                Voltar
              </Button>
              <Button variant="primary" disabled={busy} autoFocus onClick={() => void rename(shown.tag, shown.typed, true)}>
                Juntar
              </Button>
            </div>
          </>
        )}
        {shown?.type === 'delete' && (
          <>
            <p className={confirmStyles.text}>
              “{shown.tag.name}” sai de {launches(shown.tag.count)}. Os lançamentos continuam; só perdem a etiqueta. Esta ação não pode ser
              desfeita.
            </p>
            <div className={confirmStyles.actions}>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancelar
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void remove(shown.tag)}>
                Excluir
              </Button>
            </div>
          </>
        )}
      </Modal>
    </>
  )
}

interface RenameFormProps {
  initial: string
  busy: boolean
  onSubmit(name: string): Promise<string | null> | string | null
  onClose(): void
}

function RenameForm({ initial, busy, onSubmit, onClose }: RenameFormProps) {
  const ids = { name: useId(), error: useId() }
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    setError(await onSubmit(name))
  }

  return (
    <form className={editor.form} onSubmit={submit} noValidate>
      <div className={editor.field}>
        <label className={editor.label} htmlFor={ids.name}>
          Nome
        </label>
        <input
          id={ids.name}
          className={editor.text}
          type="text"
          autoComplete="off"
          autoFocus
          maxLength={TAG_MAX}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? ids.error : undefined}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
        />
        {error && (
          <p id={ids.error} className={editor.error} role="alert">
            {error}
          </p>
        )}
      </div>
      <div className={editor.actions}>
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          Salvar
        </Button>
      </div>
    </form>
  )
}
