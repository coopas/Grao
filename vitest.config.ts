import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Datas locais: fixa o fuso antes de os workers iniciarem (vale tambem no Windows).
process.env.TZ = 'America/Sao_Paulo'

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
          exclude: ['tests/renderer/**', 'tests/bridge/**']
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
      }
    ]
  }
})
