import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Datas locais: fixa o fuso antes de os workers iniciarem (vale tambem no Windows).
process.env.TZ = 'America/Sao_Paulo'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core'),
      '@main': resolve('src/main')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}']
  }
})
