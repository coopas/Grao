import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Datas locais: fixa o fuso antes de os workers iniciarem (vale tambem no Windows).
process.env.TZ = 'America/Sao_Paulo'

// Gravação das fixtures de conformidade (`npm run fixtures`): só com GRAO_FIXTURES=1, nunca no `npm test`.
// `record` roda as suítes gravadas e os geradores (com GRAO_FIXTURES_STAGE=flows, só os fluxos de backup, que
// usam os arquivos nomeados já gerados); `record-coverage` junta tudo, confere a cobertura e refaz todo roteiro
// em TypeScript (replay.gen.test.ts), por último.
const RECORD = process.env.GRAO_FIXTURES === '1'
const FLOWS = 'tests/conformance/backup-flow.gen.test.ts'
const recordProjects = RECORD
  ? [
      {
        extends: true,
        test: {
          name: 'record',
          environment: 'node',
          include: process.env.GRAO_FIXTURES_STAGE === 'flows' ? [FLOWS] : [
            'tests/main/ipc.test.ts', 'tests/main/ipc-cards.test.ts', 'tests/core/**/*.test.ts', 'tests/shared/**/*.test.ts',
            'tests/main/backup/backup.test.ts', 'tests/main/backup/backup-v1.test.ts', 'tests/main/backup/csv.test.ts',
            'tests/conformance/golden.gen.test.ts', 'tests/conformance/transcripts.gen.test.ts', 'tests/conformance/files.gen.test.ts'
          ],
          setupFiles: ['tests/conformance/sqlite-clock.setup.ts', 'tests/conformance/record.setup.ts'],
          testTimeout: 120_000
        }
      },
      {
        extends: true,
        // Junta, confere a cobertura e refaz cada roteiro gravado em TypeScript (o mesmo relógio do SQLite).
        test: {
          name: 'record-coverage', environment: 'node',
          include: ['tests/conformance/coverage.gen.test.ts', 'tests/conformance/replay.gen.test.ts'],
          setupFiles: ['tests/conformance/sqlite-clock.setup.ts'], testTimeout: 300_000
        }
      }
    ]
  : []

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core'),
      '@main': resolve('src/main')
    }
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/**/*.test.{ts,tsx}'],
          exclude: ['tests/renderer/**', 'tests/bridge/**', 'tests/conformance/**/*.gen.test.ts']
        }
      },
      {
        // Componentes do renderizador rodam em jsdom; o resto continua em node.
        extends: true,
        test: {
          name: 'renderer',
          environment: 'jsdom',
          include: ['tests/renderer/**/*.test.{ts,tsx}', 'tests/bridge/**/*.test.ts'],
          setupFiles: ['tests/renderer/setup.ts']
        }
      },
      ...recordProjects
    ]
  }
})
