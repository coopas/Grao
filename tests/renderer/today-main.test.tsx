import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'

// O aviso de virada do dia do processo principal chega pela ponte; precisa estar lá antes de importar.
const bridge = vi.hoisted(() => {
  const state = { listener: null as null | ((today: string) => void), off: 0 }
  ;(globalThis as unknown as { window: { grao: unknown } }).window.grao = {
    events: {
      onDayChange: (l: (today: string) => void) => {
        state.listener = l
        return () => { state.off++; state.listener = null }
      }
    }
  }
  return state
})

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

test('o aviso do processo principal vira o dia uma vez só, sem reler de novo o que o relógio daqui já releu', async () => {
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const { unmount } = render(<Show />)
  expect(bridge.listener).not.toBeNull()
  vi.setSystemTime(new Date(2026, 11, 8, 0, 0, 1))
  await act(async () => bridge.listener!('2026-12-08'))
  expect(screen.getByText('2026-12-08')).toBeInTheDocument()
  expect(invalidate).toHaveBeenCalledTimes(1)
  // O relógio do renderizador dispara logo depois: o dia já é o novo, nada é relido de novo.
  await act(async () => vi.advanceTimersByTime(2_000))
  await act(async () => bridge.listener!('2026-12-08'))
  expect(invalidate).toHaveBeenCalledTimes(1)
  unmount()
  expect(bridge.off).toBe(1)
})
