import { SlidersHorizontal } from 'lucide-react'
import { EmptyState } from '../ui/EmptyState'
import { ScreenHeader } from './ScreenHeader'

export function Configuracoes() {
  return (
    <>
      <ScreenHeader title="Configurações" subtitle="Categorias, backup e preferências" />
      <EmptyState
        art="nino/pensando"
        fallbackIcon={SlidersHorizontal}
        title="Nada para ajustar por enquanto"
        text="Categorias, importação de extrato, backup e as preferências do Nino ficam nesta tela."
      />
    </>
  )
}
