import type { BrowserWindow } from 'electron'

// Faixa dos controles nativos da janela (minimizar, maximizar, fechar). Ela é desenhada
// pelo sistema por cima da página, então o fundo escurecido de gaveta e modal não a
// alcança: o renderizador avisa e a faixa troca para a cor do fundo já escurecido.

/** Mesma cor de --bg-top em src/renderer/styles/tokens.css. */
export const TITLE_BAR_COLOR = '#bdbec2'
const SYMBOL_COLOR = '#232326'

export const TITLE_BAR_STATES = ['normal', 'scrim', 'scrim-reduced'] as const
export type TitleBarState = (typeof TITLE_BAR_STATES)[number]

/**
 * Cor de --bg-top sob --scrim (26% de #1c1c1f) e sob --scrim-reduced (38%), calculada à mão:
 * o desfoque do fundo não muda a cor de uma faixa lisa.
 */
const COLORS: Record<TitleBarState, { color: string; symbolColor: string }> = {
  normal: { color: TITLE_BAR_COLOR, symbolColor: SYMBOL_COLOR },
  scrim: { color: '#939498', symbolColor: '#1f1f22' },
  'scrim-reduced': { color: '#808084', symbolColor: '#1f1f22' }
}

export const TITLE_BAR_HEIGHT = 36

export function titleBarOverlay(state: TitleBarState = 'normal'): { color: string; symbolColor: string; height: number } {
  return { ...COLORS[state], height: TITLE_BAR_HEIGHT }
}

/** Só Windows e Linux: no Mac `setTitleBarOverlay` não existe (os botões são os semáforos). */
export function applyTitleBar(win: BrowserWindow | null, state: TitleBarState, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'darwin' || !win || win.isDestroyed()) return
  win.setTitleBarOverlay(titleBarOverlay(state))
}
