import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Transaction, TransactionInput } from '@shared/types'
import { Button } from '../../ui/Button'
import { isAnyDialogOpen } from '../../ui/dialog'
import { Drawer } from '../../ui/Drawer'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import { CARD_EDIT_SOON, isCardRow } from './options'
import { TransactionForm, type Carry } from './TransactionForm'
import styles from './TransactionForm.module.css'

// Lançamento rápido: uma gaveta só, montada em App, aberta de qualquer tela pelo botão
// "+ Lançar", por Ctrl+N ou por código (duplicar, Nino, Início).

type Entry =
  | { key: number; mode: 'new'; preset?: Partial<TransactionInput> }
  | { key: number; mode: 'edit'; tx: Transaction }

let entry: Entry | null = null
let nextKey = 1
const listeners = new Set<() => void>()

function set(next: Entry | null): void {
  entry = next
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Abre a gaveta de novo lançamento, opcionalmente já preenchida. */
export function openQuickEntry(preset?: Partial<TransactionInput>): void {
  set({ key: nextKey++, mode: 'new', preset })
}

/** Abre a mesma gaveta para editar um lançamento existente. */
export function openTransactionEditor(tx: Transaction): void {
  set({ key: nextKey++, mode: 'edit', tx })
}

export function QuickEntry() {
  const current = useSyncExternalStore(subscribe, () => entry)
  const [confirming, setConfirming] = useState(false)
  const toast = useToast()
  // Linha do cartão: o formulário ainda não sabe editá-la (salvaria como de conta). Nem abre.
  const refused = current?.mode === 'edit' && isCardRow(current.tx)
  useEffect(() => {
    if (!refused) return
    toast.show(CARD_EDIT_SOON)
    set(null)
  }, [refused, toast])
  const dirty = useRef(false)

  // Formulário novo, estado limpo.
  useEffect(() => {
    dirty.current = false
  }, [current?.key])

  // Ctrl+N de qualquer tela, menos com outra gaveta ou modal aberta.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'n') return
      event.preventDefault()
      if (isAnyDialogOpen()) return
      openQuickEntry()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const close = () => {
    setConfirming(false)
    set(null)
  }
  // Esc, fundo ou X: com algo digitado, pergunta antes de descartar.
  const requestClose = () => (dirty.current ? setConfirming(true) : close())

  function onSaved(next: 'close' | 'again', carry: Carry): void {
    if (next === 'again') openQuickEntry(carry)
    else close()
  }

  return (
    <>
      <Drawer
        open={current !== null && !refused}
        onClose={requestClose}
        title={current?.mode === 'edit' ? 'Editar lançamento' : 'Novo lançamento'}
      >
        {current && !refused && (
          <TransactionForm
            key={current.key}
            stored={current.mode === 'edit' ? current.tx : undefined}
            preset={current.mode === 'new' ? current.preset : undefined}
            onSaved={onSaved}
            onCancel={requestClose}
            onDirtyChange={(value) => {
              dirty.current = value
            }}
            onGone={close}
          />
        )}
      </Drawer>

      <Modal open={confirming} onClose={() => setConfirming(false)} title="Descartar lançamento?">
        <p className={styles.confirmText}>O que você digitou neste lançamento ainda não foi salvo.</p>
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Continuar editando
          </Button>
          <Button variant="primary" onClick={close}>
            Descartar
          </Button>
        </div>
      </Modal>
    </>
  )
}
