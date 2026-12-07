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
