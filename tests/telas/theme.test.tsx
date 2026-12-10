import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'

// Um `matchMedia` falso, com o escuro do sistema ligável, antes de o módulo do tema carregar.
const media = vi.hoisted(() => {
  const listeners = new Set<(e: { matches: boolean }) => void>()
  const state = { dark: false }
  ;(window as unknown as { matchMedia: unknown }).matchMedia = () => ({
    get matches() {
      return state.dark
    },
    addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.add(l)
  })
  return {
    state,
    setDark(dark: boolean) {
      state.dark = dark
      listeners.forEach((l) => l({ matches: dark }))
    }
  }
})
const api = vi.hoisted(() => ({ settings: { get: vi.fn(), set: vi.fn() }, window: { titleBar: vi.fn(() => Promise.resolve()) } }))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { bootTheme, effectiveTheme, MIRROR_KEY, parsePref, setThemePref, useTitleBar } from '../../src/renderer/theme'
import { SavedThemePref } from '../../src/renderer/features/settings/themePref'

beforeEach(() => {
  localStorage.clear()
  media.setDark(false)
  setThemePref('sistema')
  api.settings.get.mockReset().mockResolvedValue(null)
  api.window.titleBar.mockClear()
})

afterEach(() => localStorage.clear())

test('um valor desconhecido ou ausente é Sistema', () => {
  expect(parsePref('claro')).toBe('claro')
  expect(parsePref('escuro')).toBe('escuro')
  expect(parsePref('sistema')).toBe('sistema')
  expect(parsePref('roxo')).toBe('sistema')
  expect(parsePref(null)).toBe('sistema')
})

test('Sistema segue o computador; Claro e Escuro não', () => {
  expect(effectiveTheme('sistema', true)).toBe('dark')
  expect(effectiveTheme('sistema', false)).toBe('light')
  expect(effectiveTheme('claro', true)).toBe('light')
  expect(effectiveTheme('escuro', false)).toBe('dark')
})

test('na abertura, o espelho decide o tema antes de qualquer tela', () => {
  localStorage.setItem(MIRROR_KEY, 'escuro')
  bootTheme()
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
})

test('em Sistema, o tema acompanha o computador ao vivo', () => {
  setThemePref('sistema')
  expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  media.setDark(true)
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  setThemePref('claro')
  expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  expect(localStorage.getItem(MIRROR_KEY)).toBe('claro')
})

test('o valor do banco corrige o espelho quando chega', async () => {
  localStorage.setItem(MIRROR_KEY, 'escuro')
  bootTheme()
  api.settings.get.mockResolvedValue('claro')
  render(<SavedThemePref />)
  await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'))
  expect(api.settings.get).toHaveBeenCalledWith('tema')
  expect(localStorage.getItem(MIRROR_KEY)).toBe('claro')
})

function Bar() {
  useTitleBar(false)
  return null
}

test('a barra nativa recebe o tema que vale e muda junto', async () => {
  render(<Bar />)
  await waitFor(() => expect(api.window.titleBar).toHaveBeenLastCalledWith('normal', 'light'))
  media.setDark(true)
  await waitFor(() => expect(api.window.titleBar).toHaveBeenLastCalledWith('normal', 'dark'))
})
