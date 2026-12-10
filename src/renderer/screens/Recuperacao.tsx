import { useState } from 'react'
import { FolderOpen, History, LifeBuoy, RefreshCw, RotateCcw, Upload } from 'lucide-react'
import type { Result } from '@shared/api'
import { bestCopy, FRESH_START_REASONS, hasData, REFUSAL_TEXT, type BackupInfo, type KeptCopy, type RecoveryStatus } from '@shared/backup'
import { callApi, GENERIC_ERROR } from '../api'
import { copyWhen, fileName, inlineSummary, keptSummary, plural, rangeText, SAME_DAY_NOTE } from '../features/settings/backupText'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { useReducedMotion } from '../ui/motion'
import { useTitleBar } from '../theme'
import styles from './Recuperacao.module.css'

// Mostrada no lugar do app quando o banco não abre. Não usa nenhuma chamada de dados:
// só `window.grao.recovery`, que funciona sem banco.

function title(s: RecoveryStatus): string {
  if (s.newerVersion) return 'Atualize o Grão para abrir os seus dados'
  if (s.access === 'somente-leitura') return 'A pasta dos dados não aceita gravação'
  if (s.access === 'disco-cheio') return 'O disco está cheio'
  switch (s.reason) {
    case 'corrompido':
      return 'Os seus dados não abriram'
    case 'ausente':
      return 'O arquivo de dados não foi encontrado'
    case 'inacessivel':
      return 'O arquivo de dados está ocupado agora'
    case 'dados-ilegiveis':
      return 'Há dados que o Grão não consegue ler'
    case 'migracao':
      return 'A atualização dos dados não deu certo'
    default:
      return 'O Grão não conseguiu abrir os seus dados'
  }
}

/** A segunda frase: o que continua a salvo. */
function reassurance(s: RecoveryStatus): string {
  if (s.newerVersion) return 'Os seus dados estão bem; é esta versão do app que é mais antiga. Instale a versão mais recente do Grão e clique em "Tentar de novo".'
  if (s.access === 'somente-leitura') {
    return 'Os dados que estão em uso continuam como estavam. Libere a gravação na pasta dos dados (ou mova a pasta para um disco que aceite gravação) e clique em "Tentar de novo".'
  }
  if (s.access === 'disco-cheio') return 'Os dados que estão em uso continuam como estavam. Libere espaço no disco e clique em "Tentar de novo".'
  if (s.reason === 'inacessivel') return 'Nada foi mudado no arquivo. Feche o programa que pode estar usando o arquivo (um antivírus ou um programa de sincronização, por exemplo) e clique em "Tentar de novo".'
  if (s.reason === 'ausente') return 'Nada foi apagado pelo Grão. As cópias continuam guardadas na pasta dos dados.'
  return 'Nada foi apagado: o arquivo continua na pasta dos dados.'
}

/** Por que nenhuma cópia é sugerida, dito de acordo com o que a lista mostra. */
function noBestText(copies: KeptCopy[]): string {
  if (copies.every((c) => !c.check.ok)) return 'Nenhuma das cópias dá para usar.'
  if (copies.some((c) => c.future && hasData(c))) {
    return 'As cópias com dados têm data no futuro (o relógio do computador pode ter mudado). Confira a data antes de restaurar uma delas.'
  }
  return 'As cópias que dão para usar estão vazias, sem contas nem lançamentos.'
}

const KEPT = 'O arquivo atual não é apagado: fica guardado na pasta dos dados, com a data e a hora de hoje no nome.'

type Confirm =
  | null
  | { kind: 'restore'; copy: KeptCopy }
  | { kind: 'import'; path: string; info: BackupInfo }
  | { kind: 'fresh' }

export function Recuperacao({ status: initial }: { status: RecoveryStatus }) {
  const recovery = window.grao.recovery
  useTitleBar(useReducedMotion())
  const [status, setStatus] = useState(initial)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A cópia de logo antes de uma troca que falhou vem primeiro: é por ela que a pessoa deve começar.
  const copies = status.atRiskCopy
    ? [...status.copies.filter((c) => c.path === status.atRiskCopy), ...status.copies.filter((c) => c.path !== status.atRiskCopy)]
    : status.copies
  /** A sugerida ("mais recente", botão principal): a mais nova com dados; vazia não traz nada de volta. */
  const best = bestCopy(copies)
  /** Depois de uma troca que estragou o arquivo, a cópia de logo antes é a que importa. */
  const atRisk = copies.find((c) => c.path === status.atRiskCopy)
  const suggested = atRisk ?? best
  const newer = status.newerVersion === true
  const locked = status.reason === 'inacessivel'
  // Com o arquivo sumido não há nada para guardar de lado.
  const kept = status.reason === 'ausente' ? '' : KEPT
  // Com dados ilegíveis, as cópias feitas depois trazem os mesmos valores: começar do zero vale mesmo com elas.
  const canStartFresh = status.reason === 'dados-ilegiveis' || (FRESH_START_REASONS.includes(status.reason) && !best)

  /** Depois de uma falha, a lista e o motivo podem ter mudado (a cópia foi para o lugar e ainda assim não abriu). */
  async function refresh(): Promise<void> {
    try {
      const next = await recovery.status()
      if (next) setStatus(next)
    } catch {
      // fica o que está na tela
    }
  }

  async function run(fn: () => Promise<Result<void>>): Promise<void> {
    setBusy(true)
    setError(null)
    const r = await callApi(fn)
    if (r.ok) {
      setDone(true) // a casca recarrega a janela com os dados de volta
      return
    }
    setError(r.error)
    setBusy(false)
    await refresh()
  }

  async function retry(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const next = await recovery.retry()
      if (next === null) {
        setDone(true)
        return
      }
      setStatus(next)
      setError('Ainda não deu para abrir os dados.')
    } catch {
      setError(GENERIC_ERROR)
    }
    setBusy(false)
  }

  async function pickBackup(): Promise<void> {
    setError(null)
    try {
      const picked = await recovery.pick()
      if (!picked) return
      if (!picked.result.ok) return setError(`${fileName(picked.path)}: ${REFUSAL_TEXT[picked.result.reason]}`)
      setConfirm({ kind: 'import', path: picked.path, info: picked.result.info })
    } catch {
      setError(GENERIC_ERROR)
    }
  }

  async function openFolder(): Promise<void> {
    try {
      await recovery.openFolder()
    } catch {
      setError('Não foi possível abrir a pasta.')
    }
  }

  const copyList = (
    <ul className={styles.copies}>
      {copies.map((copy) => (
        <li key={copy.path} className={styles.copy} data-unusable={!copy.check.ok || undefined}>
          <History size={16} strokeWidth={1.75} aria-hidden className={styles.copyIcon} />
          <span className={styles.copyText}>
            <span className={styles.copyDate}>{copyWhen(copy)}</span>
            <span className={styles.copyInfo}>{keptSummary(copy)}</span>
          </span>
          {copy === atRisk && <span className={styles.badgeAlert}>de logo antes da falha</span>}
          {copy === best && copy !== atRisk && <span className={styles.badge}>mais recente</span>}
          {copy.future && <span className={styles.badgeMuted}>data no futuro</span>}
          {copy.check.ok && !locked && (
            <Button
              variant={copy === suggested && !newer ? 'primary' : 'secondary'}
              icon={RotateCcw}
              className={styles.copyAction}
              disabled={busy}
              aria-label={`Restaurar esta cópia: ${copyWhen(copy)}`}
              onClick={() => setConfirm({ kind: 'restore', copy })}
            >
              Restaurar esta cópia
            </Button>
          )}
        </li>
      ))}
    </ul>
  )

  return (
    <div className={styles.page}>
      <div className={styles.titlebar} aria-hidden />
      <main className={styles.sheet}>
        <div className={styles.content}>
          <Art name={best && !locked ? 'nino/lupa' : 'nino/preocupado'} size={132} fallbackIcon={LifeBuoy} label="Nino" className={styles.art} />
          <h1 className={styles.title}>{title(status)}</h1>
          <p className={styles.lead}>{status.detail}</p>
          <p className={styles.safe}>{reassurance(status)}</p>

          <div className={styles.actions}>
            <Button variant={locked || newer ? 'primary' : 'secondary'} icon={RefreshCw} disabled={busy} onClick={retry}>
              Tentar de novo
            </Button>
            <Button icon={FolderOpen} onClick={openFolder}>
              Abrir a pasta dos dados
            </Button>
          </div>

          {(!locked || copies.length > 0) && (
            <section className={styles.panel} aria-labelledby="rec-copias">
              <h2 id="rec-copias" className={styles.heading}>
                {newer ? 'Se não der para atualizar agora' : 'Cópias guardadas'}
              </h2>
              {newer && (
                <p className={styles.hint}>
                  Dá para voltar a uma cópia mais antiga ou importar um backup, mas os dados mais novos deste arquivo ficam de fora.
                </p>
              )}
              {locked && (
                <p className={styles.hint}>
                  Estas cópias continuam guardadas, se forem precisas depois que o arquivo puder ser aberto. Por enquanto nada é trocado.
                </p>
              )}
              {copies.length > 0 ? (
                <>
                  {!newer && !locked && <p className={styles.hint}>Você pode voltar a uma delas. {kept}</p>}
                  {!best && !locked && <p className={styles.hint}>{noBestText(copies)}</p>}
                  {copyList}
                </>
              ) : (
                <p className={styles.hint}>Não há cópias guardadas para restaurar.</p>
              )}
              {!locked && (
                <div className={styles.panelActions}>
                  <Button variant="ghost" icon={Upload} disabled={busy} onClick={pickBackup}>
                    Importar um backup (.grao)
                  </Button>
                  {canStartFresh && (
                    <Button variant="ghost" disabled={busy} onClick={() => setConfirm({ kind: 'fresh' })}>
                      Começar do zero
                    </Button>
                  )}
                </div>
              )}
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
          <p className={styles.folder}>{status.dataDir}</p>
        </div>
      </main>

      <Modal open={confirm?.kind === 'restore'} onClose={() => setConfirm(null)} title={newer ? 'Voltar a uma cópia mais antiga?' : 'Restaurar esta cópia?'}>
        {confirm?.kind === 'restore' && (
          <>
            <p className={styles.body}>
              {newer && 'Os dados mais novos deste arquivo são substituídos por esta cópia, feita por uma versão anterior. '}
              Os seus dados voltam a ser como estavam em <strong>{copyWhen(confirm.copy)}</strong> ({inlineSummary(confirm.copy)}).{' '}
              {confirm.copy.kind === 'auto' && SAME_DAY_NOTE}
            </p>
            {kept && <p className={styles.body}>{kept}</p>}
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
      <Modal open={confirm?.kind === 'import'} onClose={() => setConfirm(null)} title="Importar este backup?">
        {confirm?.kind === 'import' && (
          <>
            <p className={styles.body}>
              <strong>{fileName(confirm.path)}</strong>: {plural(confirm.info.transactions, 'lançamento', 'lançamentos')},{' '}
              {plural(confirm.info.accounts, 'conta', 'contas')}, {rangeText(confirm.info.firstDate, confirm.info.lastDate).toLowerCase()}.
            </p>
            <p className={styles.body}>
              {newer && 'Os dados mais novos deste arquivo são substituídos pelos do backup. '}
              {kept}
            </p>
            <div className={styles.modalActions}>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const path = confirm.path
                  setConfirm(null)
                  void run(() => recovery.importBackup(path))
                }}
              >
                Importar este backup
              </Button>
            </div>
          </>
        )}
      </Modal>
      <Modal open={confirm?.kind === 'fresh'} onClose={() => setConfirm(null)} title="Começar do zero?">
        <p className={styles.body}>
          O Grão abre vazio, sem contas nem lançamentos.{' '}
          {status.reason === 'ausente' ? 'As cópias continuam na pasta dos dados.' : KEPT}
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
