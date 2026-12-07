import { useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Archive, ArchiveRestore, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import type { Category, CategoryKind } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll, useCategories } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { reducedFade, useReducedMotion } from '../../ui/motion'
import { useToast } from '../../ui/Toast'
import { categoryArt, CATEGORY_ICON } from '../transaction-form/options'
import { CategoryEditor } from './CategoryEditor'
import { DeleteCategory } from './DeleteCategory'
import styles from './Categorias.module.css'

const COLUMNS: { kind: CategoryKind; title: string; noun: string; defaultArt: ArtKey }[] = [
  { kind: 'despesa', title: 'Despesas', noun: 'despesa', defaultArt: 'categorias/outros-despesa' },
  { kind: 'receita', title: 'Receitas', noun: 'receita', defaultArt: 'categorias/outros-receita' }
]

const ART_SET = new Set<string>(ART_KEYS)
const asArt = (key: string | null | undefined): ArtKey | null => (key && ART_SET.has(key) ? (key as ArtKey) : null)

type Dialog =
  | { type: 'new'; kind: CategoryKind; parent?: Category }
  | { type: 'rename'; category: Category }
  | { type: 'art'; category: Category }
  | { type: 'delete'; category: Category }

/** Como cada janela se chama e se descreve; quem manda é o tipo do diálogo. */
function dialogTitle(dialog: Dialog): string {
  switch (dialog.type) {
    case 'new':
      return dialog.parent ? `Nova subcategoria de ${dialog.parent.name}` : `Nova categoria de ${dialog.kind}`
    case 'rename':
      return 'Renomear categoria'
    case 'art':
      return 'Trocar a arte'
    case 'delete':
      return 'Excluir categoria?'
  }
}

export function Categorias() {
  const { data: categories, isError } = useCategories()
  const toast = useToast()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  // Durante a saída do modal o conteúdo continua o mesmo, em vez de esvaziar no meio da animação.
  const lastDialog = useRef<Dialog | null>(null)
  if (dialog) lastDialog.current = dialog
  const shown = dialog ?? lastDialog.current

  const all = categories ?? []

  async function setArchived(category: Category, archived: boolean): Promise<void> {
    const byId = (id: number | null) => all.find((c) => c.id === id)
    const parent = byId(category.parentId)
    // Arquivar uma mãe leva as subcategorias junto; restaurar uma filha restaura a mãe arquivada.
    const targets = archived
      ? [category, ...all.filter((c) => c.parentId === category.id && !c.archived)]
      : parent?.archived
        ? [parent, category]
        : [category]
    for (const target of targets) {
      const result = await callApi(() => grao.categories.update(target.id, { archived }))
      if (!result.ok) {
        await invalidateAll()
        toast.show(result.error)
        return
      }
    }
    await invalidateAll()
    if (archived) toast.show(`“${category.name}” foi arquivada`)
    else toast.show(parent?.archived ? `“${category.name}” voltou, junto com “${parent.name}”` : `“${category.name}” voltou para as categorias`)
  }

  async function save(d: Dialog, value: { name: string; artKey: ArtKey | null }): Promise<string | null> {
    if (d.type === 'delete') return null
    const result = await callApi(() => {
      if (d.type === 'new') {
        return grao.categories.create({
          name: value.name,
          kind: d.kind,
          parentId: d.parent?.id ?? null,
          artKey: value.artKey
        })
      }
      return grao.categories.update(d.category.id, d.type === 'rename' ? { name: value.name } : { artKey: value.artKey })
    })
    if (result.ok) {
      await invalidateAll()
      toast.show(d.type === 'new' ? 'Categoria criada' : d.type === 'rename' ? 'Categoria renomeada' : 'Arte trocada')
      setDialog(null)
      return null
    }
    if (result.codes?.includes('nome')) return 'Dê um nome à categoria (até 60 caracteres)'
    if (result.codes?.includes('nao-encontrado')) {
      await invalidateAll()
      setDialog(null)
    }
    toast.show(result.error)
    return null
  }

  return (
    <>
      {isError && <p className={styles.notice}>Não foi possível carregar as categorias.</p>}
      {categories && (
        <div className={styles.columns}>
          {COLUMNS.map((column) => (
            <Column
              key={column.kind}
              {...column}
              categories={all.filter((c) => c.kind === column.kind)}
              all={all}
              onNew={(parent) => setDialog({ type: 'new', kind: column.kind, parent })}
              onRename={(category) => setDialog({ type: 'rename', category })}
              onArt={(category) => setDialog({ type: 'art', category })}
              onDelete={(category) => setDialog({ type: 'delete', category })}
              onArchive={setArchived}
            />
          ))}
        </div>
      )}

      <Modal open={dialog !== null} onClose={() => setDialog(null)} title={shown ? dialogTitle(shown) : ''}>
        {shown && shown.type === 'delete' && (
          <DeleteCategory key={shown.category.id} category={shown.category} categories={all} onClose={() => setDialog(null)} />
        )}
        {shown && shown.type !== 'delete' && (
          <CategoryEditor
            key={shown.type === 'new' ? `new-${shown.kind}-${shown.parent?.id ?? 0}` : `${shown.type}-${shown.category.id}`}
            fields={{ name: shown.type !== 'art', art: shown.type !== 'rename' }}
            initialName={shown.type === 'rename' ? shown.category.name : ''}
            initialArt={
              shown.type === 'new'
                ? (asArt(shown.parent?.artKey) ?? COLUMNS.find((c) => c.kind === shown.kind)!.defaultArt)
                : asArt(shown.category.artKey)
            }
            submitLabel={shown.type === 'new' ? 'Criar' : 'Salvar'}
            onSubmit={(value) => save(shown, value)}
            onClose={() => setDialog(null)}
          />
        )}
      </Modal>
    </>
  )
}

interface ColumnProps {
  kind: CategoryKind
  title: string
  noun: string
  categories: Category[]
  all: Category[]
  onNew(parent?: Category): void
  onRename(category: Category): void
  onArt(category: Category): void
  onDelete(category: Category): void
  onArchive(category: Category, archived: boolean): void
}

function Column({ kind, title, noun, categories, all, onNew, onRename, onArt, onDelete, onArchive }: ColumnProps) {
  const reduced = useReducedMotion()
  const [showArchived, setShowArchived] = useState(false)

  const active = categories.filter((c) => !c.archived)
  const archived = categories.filter((c) => c.archived)
  const isTop = (c: Category) => c.parentId == null
  const parentName = (c: Category) => all.find((p) => p.id === c.parentId)?.name
  const listId = `categorias-arquivadas-${kind}`

  const actions = { onRename, onArt, onDelete, onArchive }

  return (
    <section className={styles.column} aria-labelledby={`categorias-${kind}`}>
      <header className={styles.columnHeader}>
        <h2 id={`categorias-${kind}`} className={styles.columnTitle}>
          {title}
        </h2>
        <Button variant="secondary" icon={Plus} onClick={() => onNew()} aria-label={`Nova categoria de ${noun}`}>
          Nova categoria
        </Button>
      </header>

      {active.length === 0 && <p className={styles.empty}>Nenhuma categoria de {noun}.</p>}

      <ul className={styles.tree}>
        {active.filter(isTop).map((category) => (
          <li key={category.id}>
            <Row category={category} all={all} {...actions} onAddChild={() => onNew(category)} />
            <ul className={styles.children}>
              {active
                .filter((c) => c.parentId === category.id)
                .map((child) => (
                  <li key={child.id}>
                    <Row category={child} all={all} child {...actions} />
                  </li>
                ))}
            </ul>
          </li>
        ))}
        {/* Subcategoria ativa cuja mãe sumiu da lista (arquivada à parte): aparece solta. */}
        {active
          .filter((c) => !isTop(c) && !active.some((p) => p.id === c.parentId))
          .map((orphan) => (
            <li key={orphan.id}>
              <Row category={orphan} all={all} {...actions} />
            </li>
          ))}
      </ul>

      {archived.length > 0 && (
        <div className={styles.archived}>
          <button
            type="button"
            className={styles.archivedToggle}
            aria-expanded={showArchived}
            aria-controls={listId}
            onClick={() => setShowArchived(!showArchived)}
          >
            <ChevronDown size={16} strokeWidth={1.75} aria-hidden data-open={showArchived || undefined} />
            Arquivadas ({archived.length})
          </button>
          <AnimatePresence initial={false}>
            {showArchived && (
              <motion.ul
                id={listId}
                className={styles.archivedList}
                initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={reduced ? reducedFade : { duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              >
                {archived.map((category) => (
                  <li key={category.id}>
                    <Row category={category} all={all} archivedRow prefix={parentName(category)} {...actions} />
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
        </div>
      )}
    </section>
  )
}

interface RowProps {
  category: Category
  all: Category[]
  child?: boolean
  archivedRow?: boolean
  /** Nome da mãe, para a subcategoria arquivada ("Mãe › Filha"). */
  prefix?: string
  onRename(category: Category): void
  onArt(category: Category): void
  onDelete(category: Category): void
  onArchive(category: Category, archived: boolean): void
  onAddChild?(): void
}

function Row({ category, all, child = false, archivedRow = false, prefix, onRename, onArt, onDelete, onArchive, onAddChild }: RowProps) {
  const art = categoryArt(category, all)
  const size = child ? 32 : 40
  return (
    <div className={styles.row} data-child={child || undefined}>
      {archivedRow ? (
        <span className={styles.art} data-dim>
          {art ? <Art name={art} size={size} fallbackIcon={CATEGORY_ICON} label="" /> : <Badge size={size} />}
        </span>
      ) : (
        <button type="button" className={styles.art} aria-label={`Trocar a arte de ${category.name}`} onClick={() => onArt(category)}>
          {art ? <Art name={art} size={size} fallbackIcon={CATEGORY_ICON} label="" /> : <Badge size={size} />}
        </button>
      )}
      <span className={styles.name} data-dim={archivedRow || undefined}>
        {prefix && <span className={styles.prefix}>{prefix} › </span>}
        {category.name}
      </span>
      <div className={styles.tools}>
        {archivedRow ? (
          <button type="button" className={styles.tool} aria-label={`Desarquivar ${category.name}`} title="Desarquivar" onClick={() => onArchive(category, false)}>
            <ArchiveRestore size={16} strokeWidth={1.75} aria-hidden />
          </button>
        ) : (
          <>
            <button type="button" className={styles.tool} aria-label={`Renomear ${category.name}`} title="Renomear" onClick={() => onRename(category)}>
              <Pencil size={16} strokeWidth={1.75} aria-hidden />
            </button>
            {onAddChild && (
              <button type="button" className={styles.tool} aria-label={`Nova subcategoria de ${category.name}`} title="Nova subcategoria" onClick={onAddChild}>
                <Plus size={16} strokeWidth={1.75} aria-hidden />
              </button>
            )}
            <button type="button" className={styles.tool} aria-label={`Arquivar ${category.name}`} title="Arquivar" onClick={() => onArchive(category, true)}>
              <Archive size={16} strokeWidth={1.75} aria-hidden />
            </button>
          </>
        )}
        <button type="button" className={styles.tool} aria-label={`Excluir ${category.name}`} title="Excluir" onClick={() => onDelete(category)}>
          <Trash2 size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  )
}

function Badge({ size }: { size: number }) {
  return (
    <span className={styles.badge} style={{ width: size, height: size }} aria-hidden>
      <CATEGORY_ICON size={Math.round(size * 0.45)} strokeWidth={1.75} />
    </span>
  )
}
