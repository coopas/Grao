import { ReceiptText } from 'lucide-react'
import { EmptyState } from '../ui/EmptyState'
import { ScreenHeader } from './ScreenHeader'

export function Lancamentos() {
  return (
    <>
      <ScreenHeader title="Lançamentos" subtitle="Entradas, saídas e transferências" />
      <EmptyState
        art="vazios/sem-lancamentos"
        fallbackIcon={ReceiptText}
        title="Nenhum lançamento ainda"
        text="Os lançamentos que você fizer aparecem aqui, do mais recente para o mais antigo."
      />
    </>
  )
}
