import { expect, test } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ShoppingCart } from 'lucide-react'
import { Art } from '../../src/renderer/ui/Art'

test('Art mostra o substituto quando a imagem falha', () => {
  render(<Art name="categorias/mercado" size={34} fallbackIcon={ShoppingCart} label="Mercado" />)
  fireEvent.error(screen.getByRole('img'))
  expect(screen.getByLabelText('Mercado')).toBeInTheDocument()
  expect(screen.queryByRole('img')).toBeNull()
})

test('Art carrega a imagem pelo protocolo grao-art com o tamanho pedido', () => {
  render(<Art name="categorias/mercado" size={34} fallbackIcon={ShoppingCart} label="Mercado" />)
  const img = screen.getByRole('img', { name: 'Mercado' })
  expect(img).toHaveAttribute('src', 'grao-art://art/categorias/mercado.png')
  expect(img).toHaveStyle({ width: '34px', height: '34px' })
})

test('Nino ausente vira círculo neutro com a inicial', () => {
  render(<Art name="nino/parado" size={64} fallbackIcon={ShoppingCart} label="Nino" />)
  fireEvent.error(screen.getByRole('img'))
  const fallback = screen.getByLabelText('Nino')
  expect(fallback).toHaveTextContent('N')
  expect(fallback.querySelector('svg')).toBeNull()
})
