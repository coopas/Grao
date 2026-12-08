import { useEffect, useId, useMemo, useState } from 'react'
import type { Category } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll } from '../../queries'
import { Button } from '../../ui/Button'
import { Picker } from '../../ui/Picker'
import { useToast } from '../../ui/Toast'
import { categoryOptions } from '../transaction-form/options'
import styles from './DeleteCategory.module.css'

interface Usage { transactions: number; children: number; recurrences: number }

/** A própria categoria e tudo o que desce dela: nenhuma dessas pode receber os itens. */
export function descendantIds(categories: Category[], id: number): Set<number> {
  const out = new Set<number>([id])
  for (let grew = true; grew; ) {
    grew = false
    for (const c of categories) if (c.parentId != null && out.has(c.parentId) && !out.has(c.id)) (out.add(c.id), (grew = true))
  }
  return out
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Descreve o que a exclusão precisa mover, no singular ou no plural. */
export function usageText(name: string, usage: Usage): string {
  const parts: string[] = []
  if (usage.transactions > 0) parts.push(plural(usage.transactions, 'lançamento', 'lançamentos'))
  if (usage.children > 0) parts.push(plural(usage.children, 'subcategoria', 'subcategorias'))
  if (usage.recurrences > 0) parts.push(plural(usage.recurrences, 'conta fixa', 'contas fixas'))
  return `“${name}” tem ${listed(parts)}.`
}

/** "a, b e c". */
const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0])

/** O que acontece com os itens: vão para a categoria escolhida. */
export function movesText(usage: Usage): string {
  const subjects = [
    usage.transactions > 0 ? (usage.transactions === 1 ? 'O lançamento' : 'Os lançamentos') : '',
    usage.children > 0 ? (usage.children === 1 ? 'A subcategoria' : 'As subcategorias') : '',
    usage.recurrences > 0 ? (usage.recurrences === 1 ? 'A conta fixa' : 'As contas fixas') : ''
  ].filter(Boolean)
  const one = subjects.length === 1 && /^(O|A) /.test(subjects[0])
  const text = listed(subjects.map((s, i) => (i === 0 ? s : s.charAt(0).toLowerCase() + s.slice(1))))
  return `${text} ${one ? 'passa' : 'passam'} para a categoria que você escolher.`
}

interface DeleteCategoryProps {
  category: Category
  categories: Category[]
  onClose(): void
}

/**
 * Sem lançamentos, subcategorias nem contas fixas: uma confirmação simples. Em uso: diz quantos itens existem e
 * exige escolher a categoria (do mesmo tipo) que os recebe; o botão só habilita depois da escolha.
 */
export function DeleteCategory({ category, categories, onClose }: DeleteCategoryProps) {
  const toast = useToast()
  const label = useId()
  const [usage, setUsage] = useState<Usage | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [destination, setDestination] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    callApi(() => grao.categories.usage(category.id), { keepUndo: true }).then((result) => {
      if (!current) return
      if (result.ok) setUsage(result.value)
      else (setLoadFailed(true), toast.show(result.error))
    })
    return () => {
      current = false
    }
  }, [category.id, toast])

  const inUse = usage !== null && usage.transactions + usage.children + usage.recurrences > 0

  const options = useMemo(() => {
    const excluded = descendantIds(categories, category.id)
    // Com subcategorias para mover, o destino é sempre uma categoria principal: a árvore tem dois níveis.
    const topOnly = (usage?.children ?? 0) > 0
    return categoryOptions(categories, category.kind).filter(
      (o) => !excluded.has(o.value) && (!topOnly || o.depth !== 1)
    )
  }, [categories, category, usage])

  async function confirm(): Promise<void> {
    if (busy || !usage || (inUse && destination === null)) return
    setBusy(true)
    try {
      const result = await callApi(() => (inUse && destination !== null ? grao.categories.remove(category.id, destination) : grao.categories.remove(category.id)))
      if (result.ok) {
        await invalidateAll()
        toast.show(`“${category.name}” foi excluída`)
        onClose()
        return
      }
      toast.show(result.error)
      // A categoria sumiu por outro caminho: a lista se atualiza e o modal fecha.
      if (result.codes?.includes('nao-encontrado')) {
        await invalidateAll()
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }

  if (loadFailed) {
    return (
      <>
        <p className={styles.text}>Não foi possível verificar o uso desta categoria. Nada foi alterado.</p>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </>
    )
  }

  return (
    <>
      {usage === null && <p className={styles.text}>Verificando…</p>}

      {usage !== null && !inUse && (
        <p className={styles.text}>“{category.name}” não tem lançamentos, subcategorias nem contas fixas. Esta ação não pode ser desfeita.</p>
      )}

      {inUse && (
        <>
          <p className={styles.text}>
            {usageText(category.name, usage)}{' '}
            {movesText(usage)}
          </p>
          <div className={styles.field}>
            <span id={label} className={styles.label}>
              Mover para
            </span>
            <Picker
              labelledBy={label}
              options={options}
              value={destination}
              onChange={(v: number) => setDestination(v)}
              placeholder="Escolha a categoria de destino"
              searchable
              searchPlaceholder="Buscar categoria"
              empty="Nenhuma outra categoria disponível"
            />
          </div>
        </>
      )}

      <div className={styles.actions}>
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" disabled={busy || usage === null || (inUse && destination === null)} onClick={confirm}>
          {inUse ? 'Mover e excluir' : 'Excluir'}
        </Button>
      </div>
    </>
  )
}
