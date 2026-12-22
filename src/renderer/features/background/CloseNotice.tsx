import { useEffect, useState } from 'react'
import { GENERIC_ERROR, grao } from '../../api'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import { backgroundAvailable } from './backgroundAvailable'

/**
 * Na primeira vez que a pessoa fecha a janela, conta que o Grão continua no ícone perto do relógio. "Entendi" fecha a
 * janela (e não mostra mais); "Sair agora" encerra o app; o X do aviso só volta para a tela.
 */
export function CloseNotice() {
  const [open, setOpen] = useState(false)
  const toast = useToast()

  useEffect(() => {
    const background = backgroundAvailable() ? grao.background : undefined
    if (!background) return
    const stop = background.onCloseNotice(() => setOpen(true))
    // Perguntar o estado diz à casca que esta página sabe mostrar o aviso.
    background.status().catch(() => {})
    return stop
  }, [])

  async function run(action: () => Promise<void>): Promise<void> {
    try {
      await action()
      setOpen(false)
    } catch {
      toast.show(GENERIC_ERROR)
    }
  }

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="O Grão continua aberto">
      <p>
        Ele fica no ícone perto do relógio. Para encerrar, clique com o botão direito no ícone e escolha Sair. Dá para
        mudar isso em Configurações › Preferências.
      </p>
      <DialogFooter>
        <Button onClick={() => void run(() => grao.background!.quit())}>Sair agora</Button>
        <Button variant="primary" onClick={() => void run(() => grao.background!.hide())}>
          Entendi
        </Button>
      </DialogFooter>
    </Modal>
  )
}
