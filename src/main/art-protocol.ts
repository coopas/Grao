import { app, protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

// `grao-art://art/<pasta>/<nome>.png` serve as artes 3D ao renderizador.
// Só arquivos .png dentro da pasta de artes; qualquer outro caminho devolve 404.

export const ART_SCHEME = 'grao-art'

/** Precisa rodar antes de `app.whenReady()`. */
export function registerArtScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: ART_SCHEME, privileges: { standard: true, secure: true } }])
}

/** `assets/art/` em desenvolvimento; `resources/art/` no app empacotado. */
export function artRoot(): string {
  return app.isPackaged ? join(process.resourcesPath, 'art') : join(app.getAppPath(), 'assets', 'art')
}

/** Caminho do arquivo pedido, ou null se a URL for inválida ou sair da pasta. */
export function resolveArtFile(root: string, url: string): string | null {
  let pathname: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== `${ART_SCHEME}:` || parsed.host !== 'art') return null
    pathname = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  if (pathname.includes('\0') || !pathname.toLowerCase().endsWith('.png')) return null
  const base = resolve(root)
  const file = resolve(base, `.${pathname}`)
  const rel = relative(base, file)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return file
}

export function registerArtProtocol(root = artRoot()): void {
  protocol.handle(ART_SCHEME, async (request) => {
    const file = resolveArtFile(root, request.url)
    if (!file) return new Response(null, { status: 404 })
    try {
      const data = await readFile(file)
      return new Response(new Uint8Array(data), { headers: { 'content-type': 'image/png' } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
