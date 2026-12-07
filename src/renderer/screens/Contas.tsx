import { Wallet } from 'lucide-react'
import { EmptyState } from '../ui/EmptyState'
import { ScreenHeader } from './ScreenHeader'

export function Contas() {
  return (
    <>
      <ScreenHeader title="Contas" subtitle="Onde o seu dinheiro está" />
      <EmptyState
        art="vazios/sem-contas"
        fallbackIcon={Wallet}
        title="Nenhuma conta cadastrada"
        text="Conta corrente, poupança, dinheiro na carteira: cada uma aparece aqui com o seu saldo."
      />
    </>
  )
}
