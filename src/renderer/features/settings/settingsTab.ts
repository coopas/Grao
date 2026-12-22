import { go } from '../../nav'

// A aba com que Configurações abre quando outra tela leva até ela (ex.: o atalho "Abrir Configurações" do campo do
// banco, sem logos baixados).

export type SettingsTab = 'categorias' | 'etiquetas' | 'preferencias' | 'bancos' | 'backup' | 'celular' | 'ia'

let pending: SettingsTab | null = null

export function openSettings(tab: SettingsTab): void {
  pending = tab
  go('configuracoes')
}

/** Lido (e esquecido) pelo estado inicial de Configurações. */
export function takeSettingsTab(): SettingsTab | null {
  const tab = pending
  pending = null
  return tab
}
