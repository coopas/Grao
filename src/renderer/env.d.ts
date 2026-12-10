import type { GraoApi } from '@shared/api'
import type { LanLink } from '../bridge/ws'

declare global {
  interface Window {
    grao: GraoApi
    /** Só no celular (página servida pelo servidor local do PC): a ligação com o PC. */
    graoLan?: LanLink
  }
}

export {}
