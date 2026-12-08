import { expect, test, vi } from 'vitest'
import { titleBarState, GuardError } from '../../src/main/ipc-guards'
import { applyTitleBar, titleBarOverlay, TITLE_BAR_COLOR } from '../../src/main/title-bar'

test('a faixa dos controles escurece junto com o fundo de gaveta e modal', () => {
  expect(titleBarOverlay()).toEqual({ color: TITLE_BAR_COLOR, symbolColor: '#232326', height: 36 })
  expect(titleBarOverlay('scrim').color).toBe('#939498')
  expect(titleBarOverlay('scrim-reduced').color).toBe('#808084')
})

test('só aceita os três estados conhecidos', () => {
  for (const ok of ['normal', 'scrim', 'scrim-reduced']) expect(titleBarState(ok)).toBe(ok)
  for (const bad of ['', 'escuro', 1, null, undefined, { color: '#000' }]) expect(() => titleBarState(bad)).toThrow(GuardError)
})

test('janela fechada ou ausente é ignorada', () => {
  const setTitleBarOverlay = vi.fn()
  applyTitleBar(null, 'scrim')
  applyTitleBar({ isDestroyed: () => true, setTitleBarOverlay } as never, 'scrim')
  expect(setTitleBarOverlay).not.toHaveBeenCalled()
  applyTitleBar({ isDestroyed: () => false, setTitleBarOverlay } as never, 'scrim')
  expect(setTitleBarOverlay).toHaveBeenCalledWith({ color: '#939498', symbolColor: '#1f1f22', height: 36 })
})

test('no Mac a faixa não é mexida (setTitleBarOverlay é só Windows e Linux)', () => {
  const setTitleBarOverlay = vi.fn()
  const win = { isDestroyed: () => false, setTitleBarOverlay } as never
  applyTitleBar(win, 'scrim', 'darwin')
  expect(setTitleBarOverlay).not.toHaveBeenCalled()
  applyTitleBar(win, 'scrim', 'linux')
  expect(setTitleBarOverlay).toHaveBeenCalledTimes(1)
})
