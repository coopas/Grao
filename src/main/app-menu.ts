import type { MenuItemConstructorOptions } from 'electron'

/**
 * Menu do app. Sem menu definido, o Electron põe o padrão, com atalhos que atrapalham no meio de
 * um lançamento: Ctrl+W fecha a janela, Ctrl+R recarrega (o formulário aberto se perde) e
 * Ctrl+Shift+I abre as ferramentas de desenvolvimento.
 * - `undefined`: fica o padrão (desenvolvimento: recarregar e DevTools continuam à mão).
 * - `null`: nenhum menu (Windows e Linux empacotados). Copiar, colar, desfazer e selecionar tudo nos
 *   campos de texto são do próprio Chromium e continuam funcionando.
 * - No Mac empacotado, só Editar e Janela: lá os atalhos de edição dependem do menu.
 */
export function appMenuTemplate(platform: NodeJS.Platform, packaged: boolean): MenuItemConstructorOptions[] | null | undefined {
  if (!packaged) return undefined
  if (platform !== 'darwin') return null
  return [
    {
      label: 'Grão',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Editar',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    { label: 'Janela', submenu: [{ role: 'minimize' }, { role: 'zoom' }] }
  ]
}
