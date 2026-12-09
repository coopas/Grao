import { expect, test, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AreaChart, monotonePath, scaleY } from '../../../src/renderer/ui/charts/AreaChart'
import { BarChart, type BarDatum } from '../../../src/renderer/ui/charts/BarChart'

/** O valor em dinheiro como `formatBRL` escreve (espaços que não quebram dentro do valor). */
const brl = (s: string): string => s.replace(/([−+]) R\$\s/g, '$1\u00a0R$\u00a0').replace(/R\$\s/g, 'R$\u00a0')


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
  expect(buttons[1]).toHaveAccessibleName(brl('Categoria 2: R$ 800,00'))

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

test('escala e curva: o zero sempre dentro, tudo zero no meio, a curva não passa dos pontos', () => {
  expect(scaleY([0, 0, 0], 0, 100)(0)).toBe(50)
  // Todos iguais e positivos: o zero é o chão, os valores ficam perto do topo.
  const equal = scaleY([7, 7, 7], 0, 100)
  expect(equal(0)).toBe(100)
  expect(equal(7)).toBeLessThan(10)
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

// Altura padrão 170: o chão do desenho fica em 170 − 26 − 6 = 138; o topo em 34.
const FLOOR = 138
const TOP = 34
const firstY = (d: string) => Number(/^M[\d.]+,([\d.-]+)/.exec(d)![1])
const lineAndArea = (container: HTMLElement) => {
  const [area, line] = [container.querySelector('svg path[fill]')!.getAttribute('d')!, container.querySelector('svg path:not([fill])')!.getAttribute('d')!]
  return { area, line }
}

test('AreaChart só com positivos: a base é o zero, o menor valor não encosta no chão', () => {
  // Patrimônio que não chega a dobrar em seis meses não pode parecer ter decuplicado.
  const values = [1154270, 1235456, 1498330, 1462059, 1729300, 2253824]
  const { container } = render(<AreaChart points={values.map((value, i) => ({ label: `m${i}`, value }))} label="Patrimônio" />)
  const { area, line } = lineAndArea(container)
  const yMin = firstY(line)
  expect(FLOOR - yMin).toBeGreaterThan((FLOOR - TOP) * 0.4)
  expect(area).toMatch(new RegExp(`,${FLOOR}Z$`))
  // Sem negativos, nada de linha do zero tracejada.
  expect(container.querySelector('svg line')).toBeNull()
})

test('AreaChart com sinais trocados: a linha do zero fica entre os pontos e a área fecha nela', () => {
  const values = [-100000, -50000, 0, 50000, 100000, 150000]
  const { container } = render(<AreaChart points={values.map((value, i) => ({ label: `m${i}`, value }))} label="Patrimônio" />)
  const zero = container.querySelector('svg line')!
  const zeroY = Number(zero.getAttribute('y1'))
  const { area, line } = lineAndArea(container)
  const lastY = Number(/,([\d.-]+)$/.exec(line)![1])
  expect(firstY(line)).toBeGreaterThan(zeroY)
  expect(lastY).toBeLessThan(zeroY)
  expect(area).toMatch(new RegExp(`,${zeroY}Z$`))
  // Duas metades de degradê: acima e abaixo do zero.
  expect(container.querySelectorAll('svg path[fill]')).toHaveLength(2)
})

test('AreaChart: o cursor escolhe o mês mais próximo, com guia e valor', () => {
  const values = [100000, 120000, 130000, 125000, 140000, 160000]
  const { container } = render(<AreaChart points={values.map((value, i) => ({ label: `m${i}`, value }))} label="Patrimônio" />)
  const plot = screen.getByRole('slider', { name: 'Patrimônio por mês' })
  // Largura 420 no jsdom: pontos em 16 + i × 77,6. x = 175 fica mais perto do m2.
  fireEvent.mouseMove(plot, { clientX: 175 })
  expect(screen.getAllByText('m2 · R$ 1.300,00').length).toBeGreaterThan(0)
  expect(container.querySelector('svg line')).not.toBeNull()
  // O mouse só mostra: o valor anunciado continua o do último mês, sem região viva.
  expect(plot).toHaveAttribute('aria-valuetext', brl('m5 · R$ 1.600,00'))
  expect(container.querySelector('[aria-live]')).toBeNull()
  fireEvent.mouseLeave(plot)
  expect(screen.queryAllByText('m2 · R$ 1.300,00')).toHaveLength(0)
})

test('AreaChart pelo teclado: foco mostra o último mês, setas andam pelos meses', async () => {
  const values = [100000, 120000, 130000]
  render(<AreaChart points={values.map((value, i) => ({ label: `m${i}`, value }))} label="Patrimônio" />)
  await userEvent.tab()
  const plot = screen.getByRole('slider', { name: 'Patrimônio por mês' })
  expect(plot).toHaveFocus()
  expect(plot).toHaveAttribute('aria-valuetext', brl('m2 · R$ 1.300,00'))
  await userEvent.keyboard('{ArrowLeft}')
  expect(screen.getAllByText('m1 · R$ 1.200,00').length).toBeGreaterThan(0)
  expect(plot).toHaveAttribute('aria-valuetext', brl('m1 · R$ 1.200,00'))
  expect(plot).toHaveAttribute('aria-valuenow', '1')
  await userEvent.keyboard('{Home}')
  expect(screen.getAllByText('m0 · R$ 1.000,00').length).toBeGreaterThan(0)
  expect(plot).toHaveAttribute('aria-valuetext', brl('m0 · R$ 1.000,00'))
})

test('BarChart: barra marcada como não selecionável não vira botão', () => {
  const onSelect = vi.fn()
  render(<BarChart data={[NINE[0], { ...NINE[1], selectable: false }]} label="Gastos" onSelect={onSelect} />)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.getByRole('button')).toHaveAccessibleName(brl('Categoria 1: R$ 900,00'))
})

test('BarChart sem dados não monta grade vazia', () => {
  const { container } = render(<BarChart data={[]} label="Gastos" />)
  for (const el of container.querySelectorAll<HTMLElement>('[style]')) expect(el.style.gridTemplateColumns).not.toMatch(/repeat\(0/)
})
