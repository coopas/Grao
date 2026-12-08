import { useEffect, useRef } from 'react'
import { formatBRL } from '@shared/money'
import type { Transaction, TransactionInput } from '@shared/types'
import { Button } from '../../ui/Button'
import type { Scope } from '../invoice/ScopeConfirm'
import styles from '../invoice/InvoiceView.module.css'
import own from './ScopeChoice.module.css'

export type { Scope }

interface ScopeChoiceProps {
  /** A parcela gravada. */
  tx: Transaction
  /** O que o formulário vai gravar. */
  input: TransactionInput
  /** Esta parcela e as seguintes do grupo (`useGroupFollowing`); `null` enquanto carrega. */
  following: Transaction[] | null
  onChoose(scope: Scope): void
  onCancel(): void
}

/**
 * Antes de salvar a edição de uma parcela: "Só esta parcela" ou "Esta e as próximas". Com o valor mudado, a
 * frase diz que ele vale para cada parcela (não é um total novo a dividir), de quanto para quanto.
 */
export function ScopeChoice({ tx, input, following, onChoose, onCancel }: ScopeChoiceProps) {
  const n = tx.installment!
  const money = (cents: number) => <span className={styles.nowrap}>{formatBRL(cents)}</span>
  const change = (
    <>
      de {money(tx.amountCents)} para {money(input.amountCents)}
    </>
  )
  const amountChanged = input.amountCents !== tx.amountCents
  const dateChanged = input.date !== tx.date
  const k = following?.length ?? null
  // Contou e só resta esta (o grupo terminou antes): não há escolha, salva só esta, como quando já se sabia.
  const settled = useRef(false)
  useEffect(() => {
    if (k !== null && k <= 1 && !settled.current) {
      settled.current = true
      onChoose('so-esta')
    }
  }, [k, onChoose])
  const lastNumber = following?.[following.length - 1]?.installment?.number ?? n.count
  const range = <span className={styles.nowrap}>{`${n.number}/${n.count} a ${lastNumber}/${n.count}`}</span>
  const groupText =
    k === null ? (
      'contando as parcelas…'
    ) : k <= 1 ? (
      'só resta esta parcela'
    ) : dateChanged ? (
      'A data só muda nesta parcela.'
    ) : amountChanged ? (
      <>cada uma das {k} parcelas passa {change}</>
    ) : (
      <>as {k} parcelas, {range}</>
    )
  return (
    <div className={styles.confirm}>
      <p className={styles.confirmText}>
        {tx.description || 'Compra'} · parcela {n.number}/{n.count}
      </p>
      <div className={styles.scopes}>
        <button type="button" className={styles.scope} onClick={() => onChoose('so-esta')}>
          <span>Só esta parcela</span>
          <small>{amountChanged ? <>a {n.number}/{n.count} passa {change}</> : <>só a {n.number}/{n.count}</>}</small>
        </button>
        <button
          type="button"
          className={`${styles.scope} ${own.off}`}
          disabled={k === null || k <= 1 || dateChanged}
          aria-busy={k === null || undefined}
          onClick={() => onChoose('esta-e-proximas')}
        >
          <span>{k === 2 ? 'Esta e a próxima' : 'Esta e as próximas'}</span>
          <small>{groupText}</small>
        </button>
      </div>
      {!dateChanged && (
        <p className={own.note}>
          Em “{k === 2 ? 'Esta e a próxima' : 'Esta e as próximas'}”, descrição, categoria, observação e etiquetas também vão para{' '}
          {k === 2 ? 'a seguinte' : 'as seguintes'}.
        </p>
      )}
      <div className={styles.confirmActions}>
        <Button variant="ghost" onClick={onCancel}>
          Voltar
        </Button>
      </div>
    </div>
  )
}
