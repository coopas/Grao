import type { GraoApi } from '@shared/api'

declare global {
  interface Window {
    grao: GraoApi
  }
}

export {}
