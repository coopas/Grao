import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Datas locais: fixa o fuso antes de os workers iniciarem (vale tambem no Windows).
process.env.TZ = 'America/Sao_Paulo'

// Um projeto por pasta de tests/ (o mapa está em tests/LEIAME.md). Pasta nova de testes entra aqui, senão não roda.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core')
    }
  },
  test: {
    projects: [
      {
        // As regras puras de src/core e src/shared, sem DOM.
        extends: true,
        test: {
          name: 'regras',
          environment: 'node',
          include: ['tests/regras/**/*.test.{ts,tsx}']
        }
      },
      {
        // O próprio repositório (o que está versionado), sem DOM.
        extends: true,
        test: {
          name: 'repositorio',
          environment: 'node',
          include: ['tests/repositorio/**/*.test.{ts,tsx}']
        }
      },
      {
        // Os scripts de scripts/ (o latest.json do atualizador e a conferência das assinaturas), sem DOM.
        extends: true,
        test: {
          name: 'scripts',
          environment: 'node',
          include: ['tests/scripts/**/*.test.{ts,tsx}']
        }
      },
      {
        // As telas e os componentes de src/renderer, em jsdom.
        extends: true,
        test: {
          name: 'telas',
          environment: 'jsdom',
          include: ['tests/telas/**/*.test.{ts,tsx}'],
          setupFiles: ['tests/apoio/jsdom.ts']
        }
      },
      {
        // A ponte (src/bridge/tauri.ts) com o Tauri de mentira, em jsdom.
        extends: true,
        test: {
          name: 'ponte',
          environment: 'jsdom',
          include: ['tests/ponte/**/*.test.{ts,tsx}'],
          setupFiles: ['tests/apoio/jsdom.ts']
        }
      }
    ]
  }
})
