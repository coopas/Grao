import { grao } from '../../api'
import { isRemote } from '../../remote'

/** O segundo plano existe nesta tela (o PC, com a ponte do Tauri). */
export function backgroundAvailable(): boolean {
  return grao.background !== undefined && !isRemote()
}
