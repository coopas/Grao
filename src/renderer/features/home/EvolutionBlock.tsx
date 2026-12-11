import { useQuery } from '@tanstack/react-query'
import { localDate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import { grao } from '../../api'
import { useToday } from '../../today'
import { SignedBars } from '../../ui/charts/SignedBars'
import { blockState, HomeBlock } from './HomeBlock'
import styles from './Home.module.css'

const MONTH_SHORT = new Intl.DateTimeFormat('pt-BR', { month: 'short' })
const shortMonth = (month: string) => MONTH_SHORT.format(localDate(`${month}-01`)).replace('.', '')

/** "Evolução" no Início: a sobra (entradas − saídas) de cada um dos últimos 6 meses, o de hoje inclusive. */
export function EvolutionBlock({ className }: { className?: string }) {
  const today = useToday()
  const month = today.slice(0, 7)
  const query = useQuery({ queryKey: ['planning', 'months', month, 6], queryFn: () => grao.planning.months(month, 6) })
  const months = query.data ?? []
  const empty = query.isSuccess && months.every((m) => m.incomeCents === 0 && m.expenseCents === 0)
  const sum = months.reduce((s, m) => s + m.incomeCents - m.expenseCents, 0)
  return (
    <HomeBlock title="Evolução" hint="sobra de cada mês" state={blockState(query)} className={className}>
      {empty ? (
        <p className={styles.quietNote}>Nada nos últimos 6 meses.</p>
      ) : (
        <>
          <SignedBars
            label="Sobra de cada mês (entradas menos saídas), nos últimos 6 meses"
            data={months.map((m) => ({ key: m.month, label: shortMonth(m.month), value: m.incomeCents - m.expenseCents }))}
          />
          <p className={styles.quietNote}>{`Nos 6 meses, ${sum >= 0 ? 'sobraram' : 'faltaram'} ${formatBRL(Math.abs(sum))}.`}</p>
        </>
      )}
    </HomeBlock>
  )
}
