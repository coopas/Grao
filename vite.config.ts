import { globSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// O renderizador para o Tauri, com as artes como arquivos estáticos (assets/art → /art/…), que vão embutidas
// no executável. Só as imagens: o `publicDir` copia tudo, então o que não é `.png` (o LEIAME.md das artes) sai da
// saída depois do build (o 0.2 filtrava as artes em `**/*.png`).
export default defineConfig({
  root: 'src/renderer',
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@core': resolve('src/core')
    }
  },
  plugins: [react(), { name: 'artes-so-png', closeBundle: () => globSync('out/renderer/art/**/*.*').filter((f) => !f.endsWith('.png')).forEach((f) => rmSync(f)) }],
  publicDir: resolve('assets'),
  build: {
    outDir: resolve('out/renderer'),
    emptyOutDir: true
  },
  server: { port: 5173, strictPort: true },
  clearScreen: false
})
