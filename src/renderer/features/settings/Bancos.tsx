import { useState } from 'react'
import { Landmark } from 'lucide-react'
import type { BankDownload } from '@shared/api'
import { BANKS } from '@shared/banks'
import { grao } from '../../api'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { invalidateBanks, useAvailableBanks } from '../banks/useBanks'
import prefs from './Preferencias.module.css'
import styles from './Bancos.module.css'

const TOTAL = BANKS.length

/** O resultado de um download, em palavras. */
export function downloadWords(r: BankDownload): string {
  if (r.failed.length === 0) return `Os ${r.saved} logos foram baixados.`
  return `${r.saved} de ${TOTAL} baixados. ${r.failed.length} ${r.failed.length === 1 ? 'falhou' : 'falharam'}; tente de novo.`
}

/**
 * Configurações › Bancos: baixa os logos dos bancos do repositório Bancos-em-SVG para este computador (nunca vêm no
 * app nem no backup) e os apaga. Só no PC.
 */
export function Bancos() {
  const available = useAvailableBanks()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  async function download(): Promise<void> {
    setBusy(true)
    setResult(null)
    try {
      setResult(downloadWords(await grao.banks.download()))
    } catch {
      setResult('Não deu para baixar os logos. Confira a internet e tente de novo.')
    } finally {
      setBusy(false)
      await invalidateBanks()
    }
  }

  async function remove(): Promise<void> {
    setConfirming(false)
    setBusy(true)
    setResult(null)
    try {
      await grao.banks.remove()
      setResult('Os logos foram apagados. As contas voltam à imagem do tipo.')
    } catch {
      setResult('Não deu para apagar os logos.')
    } finally {
      setBusy(false)
      await invalidateBanks()
    }
  }

  const has = available.size > 0
  return (
    <div className={prefs.stack}>
      <section className={prefs.panel} aria-labelledby="bancos-titulo">
        <h2 id="bancos-titulo" className={prefs.heading}>
          Logos dos bancos
        </h2>
        <div className={prefs.row}>
          <span className={prefs.icon} aria-hidden>
            <Landmark size={18} strokeWidth={1.75} />
          </span>
          <div className={prefs.text}>
            <span className={prefs.label}>
              {has ? `${available.size} de ${TOTAL} bancos com logo neste computador` : 'Nenhum logo baixado'}
            </span>
            <span className={prefs.hint}>
              Os logos vêm do repositório Bancos-em-SVG, no GitHub. São marcas dos bancos e ficam só neste computador:
              não vão para o backup. Com eles, cada conta e cada cartão pode mostrar o logo do banco.
            </span>
          </div>
        </div>
        <div className={styles.actions}>
          <Button variant="primary" onClick={download} disabled={busy}>
            {busy ? 'Baixando…' : has ? 'Baixar de novo' : 'Baixar logos'}
          </Button>
          {has && (
            <Button variant="ghost" onClick={() => setConfirming(true)} disabled={busy}>
              Apagar logos
            </Button>
          )}
        </div>
        {result && (
          <p className={prefs.hint} role="status">
            {result}
          </p>
        )}
      </section>

      <Modal open={confirming} onClose={() => setConfirming(false)} title="Apagar os logos dos bancos?">
        <p className={styles.text}>
          As contas e os cartões voltam a mostrar a imagem de sempre. O banco escolhido em cada um fica guardado: baixando
          de novo, os logos voltam.
        </p>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={remove}>
            Apagar
          </Button>
        </div>
      </Modal>
    </div>
  )
}
