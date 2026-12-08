import { expect, test } from 'vitest'
import { appMenuTemplate } from '../../src/main/app-menu'

const roles = (items: { role?: string; submenu?: unknown }[]): string[] =>
  items.flatMap((i) => [...(i.role ? [i.role] : []), ...(Array.isArray(i.submenu) ? roles(i.submenu) : [])])

test('empacotado no Windows e no Linux: sem menu (Ctrl+W, Ctrl+R e Ctrl+Shift+I ficam sem efeito)', () => {
  expect(appMenuTemplate('win32', true)).toBeNull()
  expect(appMenuTemplate('linux', true)).toBeNull()
})

test('empacotado no Mac: só Editar e Janela, sem recarregar, fechar janela nem ferramentas', () => {
  const template = appMenuTemplate('darwin', true)!
  const all = roles(template)
  for (const r of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'minimize', 'quit']) expect(all).toContain(r)
  for (const r of ['reload', 'forceReload', 'toggleDevTools', 'close', 'viewMenu']) expect(all).not.toContain(r)
})

test('em desenvolvimento fica o menu padrão (recarregar e DevTools)', () => {
  expect(appMenuTemplate('win32', false)).toBeUndefined()
  expect(appMenuTemplate('darwin', false)).toBeUndefined()
})
