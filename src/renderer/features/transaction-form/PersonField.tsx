import { useId } from 'react'
import { User, UserRound } from 'lucide-react'
import type { Person } from '@shared/types'
import { Picker, type PickerOption } from '../../ui/Picker'
import styles from './TransactionForm.module.css'

/** O "Meu" do seletor (as pessoas têm id a partir de 1). */
const MINE = 0

/**
 * "De quem é" de uma despesa (ou de um estorno no cartão), ou "Recebido de" de uma receita em conta (o pagamento de
 * uma pessoa). Só aparece com ao menos uma pessoa cadastrada; `null` é meu.
 */
export function PersonField({ people, value, onChange, payment, label }: {
  people: Person[]
  value: number | null
  onChange(value: number | null): void
  /** Receita em conta: a pergunta é de quem veio o dinheiro. */
  payment: boolean
  label?: string
}) {
  const labelId = useId()
  const options: PickerOption<number>[] = [
    { value: MINE, label: payment ? 'Ninguém (é meu)' : 'Meu', icon: User },
    ...people.map((p) => ({ value: p.id, label: p.name, icon: UserRound }))
  ]
  const current = value !== null && people.some((p) => p.id === value) ? value : MINE
  return (
    <div className={styles.field}>
      <span className={styles.label} id={labelId}>
        {label ?? (payment ? 'Recebido de' : 'De quem é')}
      </span>
      <Picker
        labelledBy={labelId}
        options={options}
        value={current}
        onChange={(v: number) => onChange(v === MINE ? null : v)}
        placeholder="Meu"
        searchable={people.length > 6}
        searchPlaceholder="Buscar pessoa"
      />
      {!payment && current !== MINE && (
        <p className={styles.hint}>Entra no que essa pessoa deve, em Pessoas.</p>
      )}
      {payment && current !== MINE && <p className={styles.hint}>Conta como pagamento dessa pessoa, em Pessoas.</p>}
    </div>
  )
}
