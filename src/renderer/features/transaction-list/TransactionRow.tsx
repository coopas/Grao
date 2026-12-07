import { memo } from 'react'
import { ArrowLeftRight, Check, Copy, Pencil, Trash2 } from 'lucide-react'
import { formatBRL } from '@shared/money'
import type { Account, Category, Transaction } from '@shared/types'
import { Art } from '../../ui/Art'
import { CATEGORY_ICON, categoryArt } from '../transaction-form/options'
import styles from './TransactionRow.module.css'

export interface RowActions {
  edit(tx: Transaction): void
  duplicate(tx: Transaction): void
  remove(tx: Transaction): void
  markPaid(tx: Transaction): void
}

interface TransactionRowProps {
  tx: Transaction
  accounts: Map<number, Account>
  categories: Category[]
  actions: RowActions
}

const MAX_TAGS = 3

function amountText(tx: Transaction): string {
  if (tx.kind === 'receita') return formatBRL(tx.amountCents, { sign: true })
  if (tx.kind === 'despesa') return formatBRL(-tx.amountCents)
  return formatBRL(tx.amountCents)
}

/** Uma linha da lista. Leve de propósito: sem animação por linha, só CSS. */
export const TransactionRow = memo(function TransactionRow({ tx, accounts, categories, actions }: TransactionRowProps) {
  const category = tx.categoryId == null ? undefined : categories.find((c) => c.id === tx.categoryId)
  const parent = category?.parentId == null ? undefined : categories.find((c) => c.id === category.parentId)
  const account = accounts.get(tx.accountId)?.name ?? 'Conta'
  const isTransfer = tx.kind === 'transferencia'
  const where = isTransfer ? `${account} → ${accounts.get(tx.destAccountId ?? -1)?.name ?? 'Conta'}` : account
  const categoryName = category ? (parent ? `${parent.name} › ${category.name}` : category.name) : ''
  const title = tx.description || (isTransfer ? 'Transferência' : (category?.name ?? 'Lançamento'))
  const pending = tx.status === 'pendente'
  const art = categoryArt(category, categories)

  return (
    <li className={styles.row} data-kind={tx.kind} data-pending={pending || undefined}>
      <span className={styles.art}>
        {art ? (
          <Art name={art} size={40} fallbackIcon={CATEGORY_ICON} label="" />
        ) : (
          <span className={styles.badgeIcon} aria-hidden>
            {isTransfer ? <ArrowLeftRight size={18} strokeWidth={1.75} /> : <CATEGORY_ICON size={18} strokeWidth={1.75} />}
          </span>
        )}
      </span>

      <button type="button" className={styles.main} tabIndex={-1} onClick={() => actions.edit(tx)}>
        <span className={styles.title}>{title}</span>
        <span className={styles.meta}>
          {!isTransfer && categoryName && tx.description && <span>{categoryName}</span>}
          <span>{where}</span>
          {tx.tags.slice(0, MAX_TAGS).map((tag) => (
            <span key={tag} className={styles.tag}>
              {tag}
            </span>
          ))}
          {tx.tags.length > MAX_TAGS && <span className={styles.tag}>+{tx.tags.length - MAX_TAGS}</span>}
        </span>
      </button>

      {/* Fim da linha: selo e "Pagar" (pendentes) e o valor, sempre à vista. As ferramentas
          flutuam logo à esquerda deste bloco, sobre o espaço vazio do meio. */}
      <span className={styles.end}>
        <span className={styles.tools}>
          <button type="button" className={styles.tool} aria-label={`Editar ${title}`} title="Editar" onClick={() => actions.edit(tx)}>
            <Pencil size={15} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className={styles.tool} aria-label={`Duplicar ${title}`} title="Duplicar" onClick={() => actions.duplicate(tx)}>
            <Copy size={15} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className={styles.tool} aria-label={`Excluir ${title}`} title="Excluir" onClick={() => actions.remove(tx)}>
            <Trash2 size={15} strokeWidth={1.75} aria-hidden />
          </button>
        </span>

        {pending && (
          <>
            <span className={styles.seal}>Pendente</span>
            <button type="button" className={styles.pay} aria-label="Marcar como pago" onClick={() => actions.markPaid(tx)}>
              <Check size={14} strokeWidth={2} aria-hidden />
              <span className={styles.payLong} aria-hidden>
                Marcar como pago
              </span>
              <span className={styles.payShort} aria-hidden>
                Pagar
              </span>
            </button>
          </>
        )}

        <span className={styles.amount}>{amountText(tx)}</span>
      </span>
    </li>
  )
})
