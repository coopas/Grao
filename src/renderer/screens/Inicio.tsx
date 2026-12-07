import { ChartNoAxesColumn } from 'lucide-react'
import { EmptyState } from '../ui/EmptyState'
import { ScreenHeader } from './ScreenHeader'

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

function currentMonth(): string {
  const text = MONTH.format(new Date())
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function Inicio() {
  return (
    <>
      <ScreenHeader title="Início" subtitle={`${currentMonth()} · tudo salvo neste computador`} />
      <EmptyState
        art="vazios/sem-relatorio"
        fallbackIcon={ChartNoAxesColumn}
        title="Seu resumo aparece aqui"
        text="Quando houver lançamentos, esta tela mostra o saldo, as entradas e saídas do mês e as próximas contas."
      />
    </>
  )
}
