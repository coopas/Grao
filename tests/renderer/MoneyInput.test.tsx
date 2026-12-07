import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MoneyInput } from '../../src/renderer/ui/MoneyInput'

test('MoneyInput devolve centavos ao digitar e null se inválido', async () => {
  const onChange = vi.fn()
  render(<MoneyInput valueCents={null} onChange={onChange} />)
  await userEvent.type(screen.getByRole('textbox'), '1.234,56')
  expect(onChange).toHaveBeenLastCalledWith(123456)
  await userEvent.clear(screen.getByRole('textbox'))
  await userEvent.type(screen.getByRole('textbox'), 'abc')
  expect(onChange).toHaveBeenLastCalledWith(null)
})

test('MoneyInput formata ao sair do campo', async () => {
  const onChange = vi.fn()
  render(<MoneyInput valueCents={null} onChange={onChange} />)
  const input = screen.getByRole('textbox')
  await userEvent.type(input, '12')
  await userEvent.tab()
  expect(input).toHaveValue('12,00')
  expect(onChange).toHaveBeenLastCalledWith(1200)
})

test('zero é inválido por padrão e aceito com allowZero', async () => {
  const onChange = vi.fn()
  const { unmount } = render(<MoneyInput valueCents={null} onChange={onChange} />)
  await userEvent.type(screen.getByRole('textbox'), '0')
  expect(onChange).toHaveBeenLastCalledWith(null)
  expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true')
  unmount()

  const onZero = vi.fn()
  render(<MoneyInput valueCents={null} onChange={onZero} allowZero />)
  const input = screen.getByRole('textbox')
  await userEvent.type(input, '0')
  expect(onZero).toHaveBeenLastCalledWith(0)
  expect(input).not.toHaveAttribute('aria-invalid')
  await userEvent.clear(input)
  await userEvent.type(input, '0,00')
  expect(onZero).toHaveBeenLastCalledWith(0)
  await userEvent.tab()
  expect(input).toHaveValue('0,00')
})

test('sem a parte inteira vale zero reais: ",50" é R$ 0,50', async () => {
  const onChange = vi.fn()
  render(<MoneyInput valueCents={null} onChange={onChange} />)
  const input = screen.getByRole('textbox')
  await userEvent.type(input, ',50')
  expect(onChange).toHaveBeenLastCalledWith(50)
  expect(input).not.toHaveAttribute('aria-invalid')
  await userEvent.tab()
  expect(input).toHaveValue('0,50')
})

test('",00" é zero: inválido por padrão, aceito com allowZero', async () => {
  const onChange = vi.fn()
  const { unmount } = render(<MoneyInput valueCents={null} onChange={onChange} />)
  await userEvent.type(screen.getByRole('textbox'), ',00')
  expect(onChange).toHaveBeenLastCalledWith(null)
  unmount()

  const onZero = vi.fn()
  render(<MoneyInput valueCents={null} onChange={onZero} allowZero />)
  await userEvent.type(screen.getByRole('textbox'), ',00')
  expect(onZero).toHaveBeenLastCalledWith(0)
})
