import { useState } from 'react'
import { ArrowDownToLine, RefreshCw, RotateCw } from 'lucide-react'
import type { UpdateStatus } from '@shared/api'
import { GENERIC_ERROR, grao } from '../../api'
import { Button } from '../../ui/Button'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { setUpdateStatus, useUpdate } from '../update/updateStore'
import { updateText } from '../update/updateText'
import styles from './Preferencias.module.css'

/**
 * Configurações › Preferências › Atualizações: a versão, o estado da procura, "Procurar atualizações agora" e o
 * interruptor "Atualizar automaticamente". Só no PC (quem monta confere `updateAvailable()`).
 */
export function Atualizacoes() {
  const status = useUpdate()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const update = grao.update
  if (!status || !update) return null

  async function run(action: () => Promise<UpdateStatus | void>): Promise<void> {
    setBusy(true)
    try {
      const next = await action()
      if (next) setUpdateStatus(next)
    } catch {
      toast.show(GENERIC_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const off = status.mode === 'off'
  const working = status.state === 'checking' || status.state === 'downloading'
  const ready = status.mode === 'install' && status.state === 'ready'
  const available = status.mode === 'notify' && status.state === 'available'

  return (
    <section className={styles.panel} aria-labelledby="pref-atualizacoes">
      <h2 id="pref-atualizacoes" className={styles.heading}>
        Atualizações
      </h2>
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden>
          <RefreshCw size={18} strokeWidth={1.75} />
        </span>
        <div className={styles.text}>
          <span className={styles.label}>Grão {status.current}</span>
          <span className={styles.hint} role="status">
            {updateText(status)}
          </span>
        </div>
        {ready ? (
          <Button variant="primary" icon={RotateCw} disabled={busy} onClick={() => void run(() => update.install())}>
            Reiniciar agora
          </Button>
        ) : available ? (
          <Button icon={ArrowDownToLine} onClick={() => void run(() => update.openPage())}>
            Baixar
          </Button>
        ) : (
          <Button disabled={off || working || busy} onClick={() => void run(() => update.check())}>
            Procurar atualizações agora
          </Button>
        )}
      </div>
      {!off && (
        <div className={styles.row}>
          <span className={styles.icon} aria-hidden>
            <ArrowDownToLine size={18} strokeWidth={1.75} />
          </span>
          <div className={styles.text}>
            <span className={styles.label}>Atualizar automaticamente</span>
            <span className={styles.hint}>
              {status.mode === 'install'
                ? 'Procura uma versão nova no GitHub ao abrir o app e a cada 6 horas, baixa sozinho e instala quando você reiniciar ou fechar o Grão.'
                : 'Procura uma versão nova no GitHub ao abrir o app e a cada 6 horas e avisa. A versão portátil não se atualiza sozinha.'}{' '}
              Só a procura e o instalador passam pela internet; seus dados, não.
            </span>
          </div>
          <Switch checked={status.auto} onChange={(on) => void run(() => update.setAuto(on))}>
            {status.auto ? 'Ligado' : 'Desligado'}
          </Switch>
        </div>
      )}
    </section>
  )
}
