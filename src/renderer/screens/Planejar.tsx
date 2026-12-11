import { useState } from 'react'
import type { MonthKey } from '@shared/types'
import { BudgetEditor } from '../features/planning/BudgetEditor'
import { useToday } from '../today'
import { MonthStepper } from '../ui/MonthStepper'
import { ScreenHeader } from './ScreenHeader'
import styles from './Planejar.module.css'

/** Planejar o mês: o orçamento por categoria (e, com o tempo, a meta de economia e a reserva). */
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
      </div>
    </>
  )
}
