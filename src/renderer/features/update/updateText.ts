import type { UpdateStatus } from '@shared/api'

/** A frase do estado em Configurações › Preferências › Atualizações. */
export function updateText(status: UpdateStatus): string {
  const version = status.version ?? ''
  switch (status.state) {
    case 'checking':
      return 'Procurando uma versão nova…'
    case 'downloading':
      return `Baixando o Grão ${version}…`
    case 'ready':
      return `O Grão ${version} está pronto. Ele é instalado quando você reiniciar ou fechar o app.`
    case 'available':
      return `O Grão ${version} está disponível. Esta é a versão portátil: baixe a nova na página do Grão.`
    case 'up-to-date':
      return 'Você está com a versão mais nova.'
    case 'error':
      return 'Não deu para procurar agora. Confira a conexão com a internet e tente de novo.'
    default:
      if (status.mode === 'off') return 'Esta é uma versão de desenvolvimento: ela não procura atualizações.'
      return status.auto ? 'Procura sozinho ao abrir o app e a cada 6 horas.' : 'A procura automática está desligada.'
  }
}

/** O aviso na tela: a versão pronta (o instalado) ou disponível (o portátil); `null` sem nada a avisar. */
export function bannerFor(status: UpdateStatus | null): { kind: 'ready' | 'available'; version: string } | null {
  if (!status?.version) return null
  if (status.mode === 'install' && status.state === 'ready') return { kind: 'ready', version: status.version }
  if (status.mode === 'notify' && status.state === 'available') return { kind: 'available', version: status.version }
  return null
}
