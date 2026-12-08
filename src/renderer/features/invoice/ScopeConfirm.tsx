import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'
import { useTransactions } from '../../queries'
import { Button } from '../../ui/Button'
import styles from './InvoiceView.module.css'

/** Aviso antes de mexer numa compra de fatura que já fechou (a Tarefa 12 usa o mesmo). */
export const CLOSED_INVOICE_WARNING =
  'Esta compra está numa fatura já fechada. O total dela muda e ela pode voltar a ficar em aberto.'

export type Scope = 'so-esta' | 'esta-e-proximas'

/** Esta parcela e as seguintes do mesmo grupo, quando a lista do cartão já está inteira. */
function useFollowing(tx: Transaction): Transaction[] | null {
  const list = useTransactions({ cardId: tx.cardId ?? -1 })
  const n = tx.installment
  if (!n || !list.isSuccess || list.hasNextPage) return null
  return list.rows.filter((r) => r.installment?.group === n.group && r.installment.number >= n.number)
}

/** Confirmação antes de excluir: parcela pergunta "só esta" ou "esta e as próximas" (com o valor). */
export function ScopeConfirm({
  tx,
  closed,
  onCancel,
  onRemove
}: {
  tx: Transaction
  closed: boolean
  onCancel(): void
  onRemove(scope: Scope): void
}) {
  const n = tx.installment
  const following = useFollowing(tx)
  const what = tx.description || 'Compra'
  const money = (cents: number) => <span className={styles.nowrap}>{formatBRL(cents)}</span>
  const rest = following ? (
    following.length === 1 ? (
      <>só resta esta · {money(following[0].amountCents)}</>
    ) : (
      <>
        as {following.length} parcelas restantes · {money(following.reduce((sum, r) => sum + r.amountCents, 0))}
      </>
    )
  ) : (
    n && `da ${n.number}/${n.count} em diante`
  )
  return (
    <div className={styles.confirm}>
      <p className={styles.confirmText}>
        {what} · <span className={styles.confirmAmount}>{formatBRL(tx.amountCents)}</span>
      </p>
      {closed && <p className={styles.confirmText}>{CLOSED_INVOICE_WARNING}</p>}
      {n ? (
        <>
          <div className={styles.scopes}>
            <button type="button" className={styles.scope} onClick={() => onRemove('so-esta')}>
              <span>Só esta</span>
              <small>
                a parcela {n.number}/{n.count} · {formatBRL(tx.amountCents)}
              </small>
            </button>
            <button type="button" className={styles.scope} onClick={() => onRemove('esta-e-proximas')}>
              <span>Esta e as próximas</span>
              <small>{rest}</small>
            </button>
          </div>
          <div className={styles.confirmActions}>
            <Button variant="ghost" onClick={onCancel}>
              Cancelar
            </Button>
          </div>
        </>
      ) : (
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={() => onRemove('so-esta')}>
            Excluir
          </Button>
        </div>
      )}
    </div>
  )
}
