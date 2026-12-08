// `CURRENT_TIMESTAMP` do relógio dos passos (clock.ts) em toda conexão do node:sqlite. Usado na gravação
// (record.setup.ts) e no replay em TypeScript (projeto record-coverage).
import { vi } from 'vitest'

vi.mock('node:sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:sqlite')>()
  const { sqlClock } = await import('./clock')
  class DatabaseSync extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      super(...args)
      try {
        this.function('current_timestamp', () => sqlClock())
      } catch {
        // aberto com { open: false }: não há conexão ainda
      }
    }
  }
  return { ...actual, DatabaseSync }
})
