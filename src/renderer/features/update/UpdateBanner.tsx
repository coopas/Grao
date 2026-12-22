import { useState } from 'react'
import { ArrowDownToLine } from 'lucide-react'
import { GENERIC_ERROR, grao } from '../../api'
import { useToast } from '../../ui/Toast'
import { bannerFor } from './updateText'
import { useUpdate } from './updateStore'
import styles from './UpdateBanner.module.css'

/**
 * O aviso discreto de versão nova, no canto da tela: "pronto para instalar" (o app instalado, já baixado) ou
 * "disponível" (o portátil, que baixa pela página). "Depois" some com o aviso desta versão até o app abrir de novo;
 * no instalado, a versão é instalada quando o app encerrar. No celular nunca aparece.
 */
export function UpdateBanner() {
  const status = useUpdate()
  const toast = useToast()
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const banner = bannerFor(status)
  if (!banner || !grao.update) return null
  const key = `${banner.kind}:${banner.version}`
  if (dismissed === key) return null
  const update = grao.update

  async function install(): Promise<void> {
    setBusy(true)
    try {
      // No Windows o app fecha aqui (e o instalador o abre de novo); no Linux ele reinicia.
      await update.install()
    } catch {
      setBusy(false)
      toast.show(GENERIC_ERROR)
    }
  }

  function later(): void {
    setDismissed(key)
    if (banner?.kind === 'ready') toast.show(`O Grão ${banner.version} vai ser instalado quando você sair do Grão.`)
  }

  return (
    <div className={styles.banner} role="status" aria-label="Atualização do Grão">
      <ArrowDownToLine size={18} strokeWidth={1.75} aria-hidden />
      <span className={styles.message}>
        {banner.kind === 'ready' ? `Grão ${banner.version} pronto para instalar` : `Grão ${banner.version} disponível`}
      </span>
      {banner.kind === 'ready' ? (
        <button type="button" className={styles.action} disabled={busy} onClick={() => void install()}>
          {busy ? 'Reiniciando…' : 'Reiniciar agora'}
        </button>
      ) : (
        <button type="button" className={styles.action} onClick={() => void update.openPage().catch(() => toast.show(GENERIC_ERROR))}>
          Baixar
        </button>
      )}
      <button type="button" className={styles.later} disabled={busy} onClick={later}>
        Depois
      </button>
    </div>
  )
}
