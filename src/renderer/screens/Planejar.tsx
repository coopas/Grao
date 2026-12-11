import { useState } from 'react'
import type { MonthKey } from '@shared/types'
import { BudgetEditor } from '../features/planning/BudgetEditor'
import { Reserve } from '../features/planning/Reserve'
import { SavingsGoal } from '../features/planning/SavingsGoal'
import { useToday } from '../today'
import { MonthStepper } from '../ui/MonthStepper'
import { ScreenHeader } from './ScreenHeader'
import styles from './Planejar.module.css'

/** Planejar o mês: o orçamento por categoria, a meta de economia do mês e a reserva de emergência. */
export function Planejar() {
  const today = useToday()
  const [month, setMonth] = useState<MonthKey>(today.slice(0, 7))
  return (
    <>
      <ScreenHeader title="Planejar" subtitle="Limites, metas e a sua reserva" />
      <div className={styles.toolbar}>
        <MonthStepper month={month} onChange={setMonth} />
      </div>
      <div className={styles.stack}>
        <BudgetEditor month={month} />
        <SavingsGoal month={month} />
        <Reserve />
      </div>
    </>
  )
}
