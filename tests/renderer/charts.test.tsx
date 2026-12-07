import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AreaChart, monotonePath, scaleY } from '../../src/renderer/ui/charts/AreaChart'
import { BarChart, type BarDatum } from '../../src/renderer/ui/charts/BarChart'

const NINE: BarDatum[] = [900, 800, 700, 600, 500, 400, 300, 200, 100].map((v, i) => ({
  key: i + 1,
  label: `Categoria ${i + 1}`,
  value: v * 100,
  highlight: i === 0
}))

test('BarChart desenha no máximo 7 barras, a maior em destaque', () => {
  const { container } = render(<BarChart data={NINE} label="Gastos" />)
  const bars = container.querySelectorAll('svg rect[data-bar-shape]')
  expect(bars).toHaveLength(7)
  const highlighted = container.querySelectorAll('svg rect[data-highlight]')
  expect(highlighted).toHaveLength(1)
  expect(highlighted[0]).toBe(bars[0])
  // Alturas proporcionais: a maior é a mais alta.
  const heights = [...bars].map((b) => Number(b.getAttribute('height') ?? 0))
  expect(Math.max(...heights)).toBe(heights[0])
  // O valor do destaque fica visível sem hover; a tabela acessível tem as 7 linhas.
  expect(screen.getAllByText('R$ 900,00').length).toBeGreaterThan(0)
  expect(screen.getAllByRole('row')).toHaveLength(7)
  expect(screen.queryByText('Categoria 8')).not.toBeInTheDocument()
})

test('BarChart sem onSelect não cria botões', () => {
  render(<BarChart data={NINE} label="Gastos" />)
  expect(screen.queryAllByRole('button')).toHaveLength(0)
})

test('BarChart com onSelect: barras focáveis que chamam onSelect no clique e no teclado', async () => {
  const onSelect = vi.fn()
  render(<BarChart data={NINE.slice(0, 3)} label="Gastos" onSelect={onSelect} />)
  const buttons = screen.getAllByRole('button')
  expect(buttons).toHaveLength(3)
  expect(buttons[1]).toHaveAccessibleName('Categoria 2: R$ 800,00')

  await userEvent.click(buttons[1])
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: 2, label: 'Categoria 2' }), 1)

  // Depois do clique o foco está na barra 2; Tab vai para a 3.
  await userEvent.tab()
  expect(buttons[2]).toHaveFocus()
  // Foco mostra o valor da barra, como o hover.
  expect(screen.getByText('Categoria 3 · R$ 700,00')).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: 3 }), 2)
})

function paths(container: HTMLElement): string[] {
  return [...container.querySelectorAll('svg path')].map((p) => p.getAttribute('d') ?? '')
}

test('AreaChart com valores todos iguais desenha uma linha reta, sem NaN', () => {
  const points = ['jul', 'ago', 'set', 'out', 'nov', 'dez'].map((label) => ({ label, value: 50000 }))
  const { container } = render(<AreaChart points={points} label="Patrimônio" />)
  const ds = paths(container)
  expect(ds.length).toBe(2)
  for (const d of ds) {
    expect(d).not.toMatch(/NaN|Infinity/)
    expect(d.length).toBeGreaterThan(0)
  }
  expect(screen.getAllByText('R$ 500,00').length).toBeGreaterThan(0)
})

test('AreaChart com valores negativos e um só mês diferente de zero', () => {
  for (const values of [
    [-120000, -80000, -50000, 10000, 30000, -2000],
    [0, 0, 0, 0, 0, 250000],
    [-5000]
  ]) {
    const points = values.map((value, i) => ({ label: `m${i}`, value }))
    const { container, unmount } = render(<AreaChart points={points} label="Patrimônio" />)
    for (const d of paths(container)) expect(d).not.toMatch(/NaN|Infinity/)
    for (const c of container.querySelectorAll('circle')) {
      expect(c.getAttribute('cx')).not.toMatch(/NaN/)
      expect(c.getAttribute('cy')).not.toMatch(/NaN/)
    }
    unmount()
  }
  expect(screen.queryByText(/NaN/)).not.toBeInTheDocument()
})

test('escala e curva: iguais ficam no meio, a curva não passa dos pontos', () => {
  expect(scaleY([7, 7, 7], 0, 100)(7)).toBe(50)
  const y = scaleY([-100, 100], 0, 100)
  expect(y(-100)).toBeGreaterThan(y(100))
  expect(y(0)).toBeCloseTo(50)

  const d = monotonePath([
    [0, 10],
    [10, 0],
    [20, 0],
    [30, 10]
  ])
  const ys = [...d.matchAll(/-?\d+(?:\.\d+)?,(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...ys)).toBeLessThanOrEqual(10)
  expect(monotonePath([])).toBe('')
})

test('BarChart não quebra se a barra sob o cursor some numa troca de dados', async () => {
  const onSelect = vi.fn()
  const { rerender, container } = render(<BarChart data={NINE} label="Gastos" onSelect={onSelect} />)
  await userEvent.hover(screen.getAllByRole('button')[5])
  expect(screen.getByText('Categoria 6 · R$ 400,00')).toBeInTheDocument()
  rerender(<BarChart data={NINE.slice(0, 2)} label="Gastos" onSelect={onSelect} />)
  expect(screen.getAllByRole('button')).toHaveLength(2)
  expect(screen.queryByText(/Categoria 6 ·/)).not.toBeInTheDocument()
  expect(container.querySelectorAll('svg rect[data-bar-shape]').length).toBeLessThanOrEqual(7)
})
