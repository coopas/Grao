import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'
import { useTransactions } from '../../queries'
import { Button } from '../../ui/Button'
import type { Scope } from '../invoice/ScopeConfirm'
import styles from '../invoice/InvoiceView.module.css'
import own from './ScopeChoice.module.css'

export type { Scope }

/** Quantas parcelas do grupo há desta em diante, quando a lista do cartão já está inteira (senão `null`). */
export function useFollowingCount(tx: Transaction): number | null {
  const list = useTransactions({ cardId: tx.cardId ?? -1 })
  const n = tx.installment
  if (!n || !list.isSuccess || list.hasNextPage) return null
  return list.rows.filter((r) => r.installment?.group === n.group && r.installment.number >= n.number).length
}

interface ScopeChoiceProps {
  /** A parcela gravada. */
  tx: Transaction
  /** Valor novo de cada parcela (o mesmo da gravada se não mudou). */
  amountCents: number
  /** Data mudada: só esta parcela pode levar a data nova. */
  dateChanged: boolean
  onChoose(scope: Scope): void
  onCancel(): void
}

/**
 * Antes de salvar a edição de uma parcela: "Só esta parcela" ou "Esta e as próximas". Com o valor mudado, a
 * frase diz que ele vale para cada parcela (não é um total novo a dividir).
 */
export function ScopeChoice({ tx, amountCents, dateChanged, onChoose, onCancel }: ScopeChoiceProps) {
  const n = tx.installment!
  const following = useFollowingCount(tx)
  const money = formatBRL(amountCents)
  const amountChanged = amountCents !== tx.amountCents
  const many = following === null ? 'as próximas' : `${following} parcelas`
  const each =
    following === null
      ? `cada parcela daqui em diante passa a ${money}`
      : `cada uma das ${following} parcelas passa a ${money}`
  return (
    <div className={styles.confirm}>
      <p className={styles.confirmText}>
        {tx.description || 'Compra'} · parcela {n.number}/{n.count}
      </p>
      <div className={styles.scopes}>
        <button type="button" className={styles.scope} onClick={() => onChoose('so-esta')}>
          <span>Só esta parcela</span>
          <small>{amountChanged ? `a ${n.number}/${n.count} passa a ${money}` : `só a ${n.number}/${n.count}`}</small>
        </button>
        <button type="button" className={`${styles.scope} ${own.off}`} disabled={dateChanged} onClick={() => onChoose('esta-e-proximas')}>
          <span>Esta e as próximas{following === null ? '' : ` (${many})`}</span>
          <small>{dateChanged ? 'A data só muda nesta parcela.' : amountChanged ? each : `da ${n.number}/${n.count} até a última`}</small>
        </button>
      </div>
      <div className={styles.confirmActions}>
        <Button variant="ghost" onClick={onCancel}>
          Voltar
        </Button>
      </div>
    </div>
  )
}
