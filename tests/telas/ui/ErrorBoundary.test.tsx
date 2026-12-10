import { afterEach, expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ErrorBoundary, reportError } from '../../../src/renderer/ui/ErrorBoundary'

function Quebra(): never {
  throw new Error('falhou ao desenhar')
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as unknown as { grao?: unknown }).grao
})

test('um erro ao desenhar mostra o aviso com Recarregar e manda o erro para o log', () => {
  const report = vi.fn(() => Promise.resolve())
  ;(window as unknown as { grao: unknown }).grao = { log: { report } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(
    <ErrorBoundary>
      <Quebra />
    </ErrorBoundary>
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Algo deu errado nesta tela')
  expect(screen.getByRole('button', { name: 'Recarregar' })).toBeInTheDocument()
  expect(report).toHaveBeenCalledWith(expect.stringContaining('tela: Error: falhou ao desenhar'))
})

test('sem erro, mostra os filhos', () => {
  render(
    <ErrorBoundary>
      <p>conteúdo</p>
    </ErrorBoundary>
  )
  expect(screen.getByText('conteúdo')).toBeInTheDocument()
})

test('reportError não quebra sem ponte nem com a ponte rejeitando', async () => {
  expect(() => reportError('x', new Error('y'))).not.toThrow()
  ;(window as unknown as { grao: unknown }).grao = { log: { report: () => Promise.reject(new Error('sem casca')) } }
  expect(() => reportError('x', 'texto')).not.toThrow()
  await Promise.resolve()
})
