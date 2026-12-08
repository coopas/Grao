import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// O renderizador para o Tauri: o mesmo que o `renderer` de electron.vite.config.ts, mais as artes
// como arquivos estáticos (assets/art → /art/…), que vão embutidas no executável.
export default defineConfig({
  root: 'src/renderer',
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core')
    }
  },
  plugins: [react()],
  publicDir: resolve('assets'),
  build: {
    outDir: resolve('out/renderer'),
    emptyOutDir: true
  },
  server: { port: 5173, strictPort: true },
  clearScreen: false
})
