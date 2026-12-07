import { DatabaseBackup } from 'lucide-react'
import { EmptyState } from '../../ui/EmptyState'

/** Reservado: cópias de segurança e restauração entram numa tarefa seguinte. */
export function Backup() {
  return (
    <EmptyState
      compact
      art="nino/guardando"
      fallbackIcon={DatabaseBackup}
      title="Cópias de segurança em breve"
      text="Aqui você vai guardar e restaurar uma cópia dos seus dados."
    />
  )
}
