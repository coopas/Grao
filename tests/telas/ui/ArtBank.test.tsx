import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Landmark } from 'lucide-react'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>'
const api = vi.hoisted(() => ({
  banks: { available: vi.fn(async () => ['nubank', 'zemo-bank']), logo: vi.fn(async (_id: string): Promise<string | null> => null) }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { Art } from '../../../src/renderer/ui/Art'
import { queryClient } from '../../../src/renderer/queries'

beforeEach(() => {
  queryClient.clear()
  api.banks.logo.mockImplementation(async (id: string) => (id === 'nubank' || id === 'zemo-bank' ? SVG : null))
})

test('logo de banco vira <img> com o SVG em data: URL, num fundo claro', async () => {
  render(<Art name="bancos/nubank" size={40} fallbackIcon={Landmark} label="Nubank" />)
  const img = await screen.findByRole('img', { name: 'Nubank' })
  expect(img.getAttribute('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(SVG)}`)
  expect(img.closest('[data-bank-tile]')).toHaveAttribute('data-bank-tile', 'light')
})

test('logo só branco fica num fundo escuro', async () => {
  render(<Art name="bancos/zemo-bank" size={40} fallbackIcon={Landmark} label="Zemo" />)
  const img = await screen.findByRole('img', { name: 'Zemo' })
  expect(img.closest('[data-bank-tile]')).toHaveAttribute('data-bank-tile', 'dark')
})

test('sem o logo: o substituto de sempre, sem imagem', async () => {
  render(<Art name="bancos/itau" size={40} fallbackIcon={Landmark} label="Itaú" />)
  expect(await screen.findByLabelText('Itaú')).toBeInTheDocument()
  expect(screen.queryByRole('img')).toBeNull()
})
