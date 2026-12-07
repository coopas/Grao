import { useState } from 'react'
import { FolderOpen, History, LifeBuoy, RotateCcw } from 'lucide-react'
import type { Result } from '@shared/api'
import type { AutoBackup, RecoveryStatus } from '@shared/backup'
import { callApi } from '../api'
import { longDate } from '../features/settings/backupText'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import styles from './Recuperacao.module.css'

// Mostrada no lugar do app quando o banco não abre. Não usa nenhuma chamada de dados:
// só `window.grao.recovery`, que funciona sem banco.

const TITLE: Record<RecoveryStatus['reason'], string> = {
  corrompido: 'Os seus dados não abriram',
  migracao: 'Esta versão do Grão não abriu os seus dados',
  erro: 'O Grão não conseguiu abrir os seus dados'
}

type Confirm = null | { kind: 'restore'; copy: AutoBackup } | { kind: 'fresh' }

export function Recuperacao({ status }: { status: RecoveryStatus }) {
  const recovery = window.grao.recovery
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const copies = status.autoBackups
  const asideName = status.reason === 'corrompido' ? 'corrompido-' : 'anterior-'

  async function run(fn: () => Promise<Result<void>>): Promise<void> {
    setBusy(true)
    setError(null)
    const r = await callApi(fn)
    if (r.ok) setDone(true) // o processo principal recarrega a janela com os dados de volta
    else (setError(r.error), setBusy(false))
  }

  async function openFolder(): Promise<void> {
    try {
      await recovery.openFolder()
    } catch {
      setError('Não foi possível abrir a pasta.')
    }
  }

  return (
    <div className={styles.page}>
      <div className={styles.titlebar} aria-hidden />
      <main className={styles.sheet}>
        <div className={styles.content}>
          <Art name={copies.length ? 'nino/lupa' : 'nino/preocupado'} size={132} fallbackIcon={LifeBuoy} label="Nino" className={styles.art} />
          <h1 className={styles.title}>{TITLE[status.reason]}</h1>
          <p className={styles.lead}>{status.detail}</p>
          <p className={styles.safe}>
            Nada foi apagado: o arquivo continua na pasta dos dados.
          </p>

          {copies.length > 0 ? (
            <section className={styles.panel} aria-labelledby="rec-copias">
              <h2 id="rec-copias" className={styles.heading}>
                Cópias automáticas
              </h2>
              <p className={styles.hint}>
                Você pode voltar a uma delas. O arquivo atual não é apagado: fica guardado ao lado, com o nome {asideName}…
              </p>
              <ul className={styles.copies}>
                {copies.map((copy, i) => (
                  <li key={copy.path} className={styles.copy}>
                    <History size={16} strokeWidth={1.75} aria-hidden className={styles.copyIcon} />
                    <span className={styles.copyDate}>{longDate(copy.date)}</span>
                    {i === 0 && <span className={styles.badge}>mais recente</span>}
                    <Button
                      variant={i === 0 ? 'primary' : 'secondary'}
                      icon={RotateCcw}
                      className={styles.copyAction}
                      disabled={busy}
                      aria-label={`Restaurar esta cópia: ${longDate(copy.date)}`}
                      onClick={() => setConfirm({ kind: 'restore', copy })}
                    >
                      Restaurar esta cópia
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className={styles.panel} aria-labelledby="rec-copias">
              <h2 id="rec-copias" className={styles.heading}>
                Cópias automáticas
              </h2>
              <p className={styles.hint}>Não há cópias automáticas para restaurar.</p>
            </section>
          )}

          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          {done && (
            <p className={styles.hint} role="status">
              Pronto. O Grão está abrindo os seus dados…
            </p>
          )}

          <div className={styles.actions}>
            <Button icon={FolderOpen} onClick={openFolder}>
              Abrir a pasta dos dados
            </Button>
            {copies.length === 0 && status.reason === 'corrompido' && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirm({ kind: 'fresh' })}>
                Começar do zero
              </Button>
            )}
          </div>
          <p className={styles.folder}>{status.dataDir}</p>
        </div>
      </main>

      <Modal open={confirm?.kind === 'restore'} onClose={() => setConfirm(null)} title="Restaurar esta cópia?">
        {confirm?.kind === 'restore' && (
          <>
            <p className={styles.body}>
              Os seus dados voltam a ser como estavam quando o Grão abriu em <strong>{longDate(confirm.copy.date)}</strong>. O arquivo atual fica
              guardado na pasta dos dados como {asideName}AAAAMMDD-HHMMSS.db.
            </p>
            <div className={styles.modalActions}>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const path = confirm.copy.path
                  setConfirm(null)
                  void run(() => recovery.restore(path))
                }}
              >
                Restaurar esta cópia
              </Button>
            </div>
          </>
        )}
      </Modal>
      <Modal open={confirm?.kind === 'fresh'} onClose={() => setConfirm(null)} title="Começar do zero?">
        <p className={styles.body}>
          O Grão abre vazio, sem contas nem lançamentos. O arquivo danificado não é apagado: fica guardado na pasta dos dados
          como corrompido-AAAAMMDD-HHMMSS.db.
        </p>
        <div className={styles.modalActions}>
          <Button variant="ghost" onClick={() => setConfirm(null)}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setConfirm(null)
              void run(() => recovery.startFresh())
            }}
          >
            Começar do zero
          </Button>
        </div>
      </Modal>
    </div>
  )
}
