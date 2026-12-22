import { useEffect, useState } from 'react'
import { AppWindow, Power } from 'lucide-react'
import type { BackgroundStatus } from '@shared/api'
import { GENERIC_ERROR, grao } from '../../api'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import styles from './Preferencias.module.css'

const AUTOSTART_HINT: Record<BackgroundStatus['autostart'], string> = {
  on: 'O Grão abre junto com o computador, só no ícone perto do relógio.',
  off: 'O Grão abre junto com o computador, só no ícone perto do relógio.',
  blocked:
    'Desativado no Gerenciador de Tarefas do Windows. Para voltar a abrir sozinho, ative o Grão lá, em Aplicativos de inicialização.',
  unavailable: 'Não disponível nesta versão de desenvolvimento.'
}

/**
 * Configurações › Preferências › Segundo plano: abrir com o Windows e continuar no ícone ao fechar. Só no PC com
 * Windows (quem monta confere `backgroundAvailable()`; sem suporte, nada aparece).
 */
export function SegundoPlano() {
  const [status, setStatus] = useState<BackgroundStatus | null>(null)
  const toast = useToast()
  const background = grao.background

  useEffect(() => {
    let alive = true
    const read = () => {
      background
        ?.status()
        .then((next) => alive && setStatus(next))
        .catch(() => {})
    }
    read()
    // De volta do Gerenciador de Tarefas, o estado pode ser outro.
    window.addEventListener('focus', read)
    return () => {
      alive = false
      window.removeEventListener('focus', read)
    }
  }, [background])

  if (!status?.supported || !background) return null

  async function run(action: () => Promise<BackgroundStatus>): Promise<void> {
    try {
      setStatus(await action())
    } catch {
      toast.show(GENERIC_ERROR)
    }
  }

  const { autostart, keep } = status
  return (
    <section className={styles.panel} aria-labelledby="pref-segundo-plano">
      <h2 id="pref-segundo-plano" className={styles.heading}>
        Segundo plano
      </h2>
      <div className={styles.row} role="group" aria-label="Abrir com o Windows">
        <span className={styles.icon} aria-hidden>
          <Power size={18} strokeWidth={1.75} />
        </span>
        <div className={styles.text}>
          <span className={styles.label}>Abrir com o Windows</span>
          <span className={styles.hint}>{AUTOSTART_HINT[autostart]}</span>
        </div>
        {autostart !== 'unavailable' && (
          <Switch
            checked={autostart === 'on'}
            // Desativado no Gerenciador de Tarefas: só o Windows reativa; daqui dá para desligar de vez.
            onChange={(on) => void run(() => background.setAutostart(autostart === 'blocked' ? false : on))}
          >
            {autostart === 'on' ? 'Ligado' : autostart === 'blocked' ? 'Bloqueado' : 'Desligado'}
          </Switch>
        )}
      </div>
      <div className={styles.row} role="group" aria-label="Continuar em segundo plano ao fechar">
        <span className={styles.icon} aria-hidden>
          <AppWindow size={18} strokeWidth={1.75} />
        </span>
        <div className={styles.text}>
          <span className={styles.label}>Continuar em segundo plano ao fechar</span>
          <span className={styles.hint}>
            Fechar a janela deixa o Grão no ícone perto do relógio. Para encerrar, clique com o botão direito no ícone e
            escolha Sair.
          </span>
        </div>
        <Switch checked={keep} onChange={(on) => void run(() => background.setKeep(on))}>
          {keep ? 'Ligado' : 'Desligado'}
        </Switch>
      </div>
    </section>
  )
}
