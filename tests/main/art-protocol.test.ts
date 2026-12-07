import { describe, expect, test, vi } from 'vitest'
import { join, resolve } from 'node:path'

vi.mock('electron', () => ({ app: {}, protocol: {} }))
const { resolveArtFile } = await import('../../src/main/art-protocol')

const root = resolve('assets/art')

describe('resolveArtFile', () => {
  test('aceita uma arte dentro da pasta', () => {
    expect(resolveArtFile(root, 'grao-art://art/categorias/mercado.png')).toBe(join(root, 'categorias', 'mercado.png'))
  })

  test('pontos codificados são normalizados pela URL e não saem da pasta', () => {
    expect(resolveArtFile(root, 'grao-art://art/%2e%2e/%2e%2e/segredo.png')).toBe(join(root, 'segredo.png'))
  })

  test.each([
    'grao-art://art/../package.json',
    'grao-art://art/..%2F..%2Fpackage.png',
    'grao-art://art/..%5C..%5Csegredo.png',
    'grao-art://art/C:%5CWindows%5Cwin.png',
    'grao-art://art/LEIAME.md',
    'grao-art://outro/categorias/mercado.png',
    'file:///C:/categorias/mercado.png',
    'grao-art://art/'
  ])('recusa %s', (url) => {
    expect(resolveArtFile(root, url)).toBeNull()
  })
})
