import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { useSidebarFit } from '../../../src/renderer/ui/sidebarFit'

// O jsdom não mede nada: as alturas vêm de `data-h` (área e "Este mês") e o ResizeObserver é falso, com
// `fire()` para avisar que algo mudou de tamanho. As medidas das linhas vêm dos tokens, como no app.

const observers: { cb: () => void; targets: Set<Element> }[] = []
class FakeResizeObserver {
  entry: { cb: () => void; targets: Set<Element> }
  constructor(cb: () => void) {
    this.entry = { cb, targets: new Set() }
    observers.push(this.entry)
  }
  observe(el: Element) { this.entry.targets.add(el) }
  unobserve(el: Element) { this.entry.targets.delete(el) }
  disconnect() { this.entry.targets.clear() }
}
const fire = () => act(() => observers.forEach((o) => o.targets.size > 0 && o.cb()))
const watching = (el: Element) => observers.some((o) => o.targets.has(el))

const height = (el: HTMLElement) => Number(el.dataset.h ?? 0)
beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this) })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this) })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TOKENS = { '--sidebar-row': '36px', '--sidebar-group': '28px', '--sidebar-chrome': '40px' } as React.CSSProperties

function Probe({ area, accounts, cards = 0, month = true }: { area: number; accounts: number; cards?: number; month?: boolean }) {
  const areaRef = useRef<HTMLDivElement>(null)
  const monthRef = useRef<HTMLElement>(null)
  const fit = useSidebarFit(areaRef, monthRef, { accounts, cards, monthShown: month })
  // "Este mês" inteiro mede 158; compacto, 64 (com a margem). A altura da forma inteira pode mudar (`data-full`).
  return (
    <div ref={areaRef} data-testid="area" data-h={area} style={TOKENS}>
      {month && fit.month !== 'none' && (
        <section ref={monthRef} data-testid="month" data-h={fit.month === 'compact' ? 64 : 158} />
      )}
      <output data-testid="fit">{JSON.stringify({ month: fit.month, accounts: fit.accounts, more: fit.accountsMore, cards: fit.cards, line: fit.cardsLine })}</output>
    </div>
  )
}
const fit = () => JSON.parse(screen.getByTestId('fit').textContent ?? '{}')

test('mede a área e decide antes de pintar: 1040×680 com 5 contas', () => {
  render(<Probe area={192} accounts={5} />)
  expect(fit()).toEqual({ month: 'compact', accounts: 2, more: true, cards: 0, line: false })
})

test('a janela muda de altura: o observador avisa e a conta se refaz', () => {
  render(<Probe area={192} accounts={5} />)
  screen.getByTestId('area').dataset.h = '512'
  fire()
  expect(fit()).toMatchObject({ month: 'full', accounts: 5, more: false })
  screen.getByTestId('area').dataset.h = '192'
  fire()
  expect(fit()).toMatchObject({ month: 'compact', accounts: 2, more: true })
})

test('mais contas ou um cartão novo: a conta se refaz no mesmo desenho', () => {
  const { rerender } = render(<Probe area={332} accounts={2} />)
  expect(fit()).toMatchObject({ month: 'full', accounts: 2 })
  rerender(<Probe area={332} accounts={5} />)
  expect(fit()).toMatchObject({ month: 'compact', accounts: 5 })
  rerender(<Probe area={332} accounts={5} cards={2} />)
  expect(fit()).toMatchObject({ month: 'compact', accounts: 5, line: true })
})

test('o "Este mês" é observado; abrir e fechar o menu (ele some e volta) troca o observado', () => {
  const { rerender } = render(<Probe area={332} accounts={2} />)
  const first = screen.getByTestId('month')
  expect(watching(first)).toBe(true)
  rerender(<Probe area={332} accounts={2} month={false} />)
  expect(screen.queryByTestId('month')).toBeNull()
  rerender(<Probe area={332} accounts={2} />)
  const again = screen.getByTestId('month')
  expect(again).not.toBe(first)
  expect(watching(again)).toBe(true)
  expect(watching(first)).toBe(false)
})

test('o próprio "Este mês" muda de altura: medido de novo', () => {
  render(<Probe area={300} accounts={2} />)
  expect(fit()).toMatchObject({ month: 'full', accounts: 2 })
  // A forma inteira cresce (uma linha a mais, fonte que chegou): já não cabe com as duas contas.
  screen.getByTestId('month').dataset.h = '240'
  fire()
  expect(fit()).toMatchObject({ month: 'compact', accounts: 2 })
})
