import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useToday } from '../../src/renderer/today'
import { queryClient } from '../../src/renderer/queries'

function Show() {
  return <p>{useToday()}</p>
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 7, 23, 59, 30) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('vira o dia à meia-noite local e manda reler o painel e as listas', async () => {
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  render(<Show />)
  expect(screen.getByText('2026-12-07')).toBeInTheDocument()
  await act(async () => vi.advanceTimersByTime(29_000))
  expect(screen.getByText('2026-12-07')).toBeInTheDocument()
  expect(invalidate).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTime(2_000))
  expect(screen.getByText('2026-12-08')).toBeInTheDocument()
  expect(invalidate).toHaveBeenCalled()
})

test('relógio mudado (ou o computador acordando) é percebido ao voltar à janela', async () => {
  render(<Show />)
  vi.setSystemTime(new Date(2026, 11, 10, 9, 0))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(screen.getByText('2026-12-10')).toBeInTheDocument()
  vi.setSystemTime(new Date(2026, 11, 11, 9, 0))
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(screen.getByText('2026-12-11')).toBeInTheDocument()
})

test('confere de novo pelo menos de hora em hora (fuso trocado sem foco)', async () => {
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
  render(<Show />)
  vi.setSystemTime(new Date(2026, 11, 8, 10, 0)) // salto sem passar pela meia-noite marcada
  await act(async () => vi.advanceTimersByTime(60 * 60 * 1000))
  expect(screen.getByText('2026-12-08')).toBeInTheDocument()
})
