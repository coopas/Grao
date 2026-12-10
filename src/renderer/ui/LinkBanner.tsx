import { WifiOff } from 'lucide-react'
import type { LinkState } from '../../bridge/ws'
import { useLinkState } from '../remote'
import styles from './LinkBanner.module.css'

const TEXT: Partial<Record<LinkState, string>> = {
  'sem-conexao': 'Sem conexão com o computador. Tentando de novo…',
  recusado: 'O computador recusou este celular. Leia o QR de novo em Configurações › Celular, no PC.',
  'sem-token': 'Abra o Grão no celular pelo QR de Configurações › Celular, no PC.'
}

/** No celular: a faixa que diz que a ligação com o PC caiu (ou que falta parear). No PC, nada. */
export function LinkBanner() {
  const state = useLinkState()
  const text = TEXT[state]
  if (!text) return null
  return (
    <div className={styles.banner} role="status">
      <WifiOff size={16} strokeWidth={1.75} aria-hidden />
      <span>{text}</span>
    </div>
  )
}
