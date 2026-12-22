import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DatabaseBackup, FileSpreadsheet, FolderOpen, History, Upload } from 'lucide-react'
import type { Result } from '@shared/api'
import { bestCopy, REFUSAL_TEXT, type AutoBackup, type PickResult } from '@shared/backup'
import { callApi, GENERIC_ERROR, grao } from '../../api'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import { copySummary, fileName, inlineSummary, longDate, plural, rangeText, SAME_DAY_NOTE } from './backupText'
import styles from './Backup.module.css'

const backupKeys = { auto: ['backup', 'auto'] as const, others: ['backup', 'others'] as const, folder: ['backup', 'folder'] as const }

type Dialog =
  | null
  | { kind: 'import'; path: string; result: PickResult }
  | { kind: 'restore'; copy: AutoBackup }

/** Chamada que pode ser cancelada no diálogo (`null`); falha da ponte vira a mensagem genérica. */
async function callDialog<T>(fn: () => Promise<T | null>): Promise<T | null | { failed: true }> {
  try {
    return await fn()
  } catch {
    return { failed: true }
  }
}
const failed = (v: unknown): v is { failed: true } => typeof v === 'object' && v !== null && 'failed' in v

export function Backup() {
  const toast = useToast()
  const autos = useQuery({ queryKey: backupKeys.auto, queryFn: () => grao.backup.listAuto() })
  const others = useQuery({ queryKey: backupKeys.others, queryFn: () => grao.backup.otherCopies() })
  const folder = useQuery({ queryKey: backupKeys.folder, queryFn: () => grao.backup.folder() })
  const [dialog, setDialog] = useState<Dialog>(null)

  async function save(fn: () => Promise<Result<{ path: string }> | null>, done: string): Promise<void> {
    const r = await callDialog(fn)
    if (r === null) return
    if (failed(r)) return toast.show(GENERIC_ERROR)
    toast.show(r.ok ? `${done} ${fileName(r.value.path)}` : r.error)
  }

  async function pick(): Promise<void> {
    const r = await callDialog(() => grao.backup.pick())
    if (r === null) return
    if (failed(r)) return toast.show(GENERIC_ERROR)
    setDialog({ kind: 'import', ...r })
  }

  async function openFolder(): Promise<void> {
    try {
      await grao.backup.openFolder()
    } catch {
      toast.show('Não foi possível abrir a pasta.')
    }
  }

  const copies = autos.data ?? []
  const best = bestCopy(copies)

  return (
    <div className={styles.stack}>
      <section className={styles.panel} aria-labelledby="bk-arquivos">
        <h2 id="bk-arquivos" className={styles.heading}>
          Backup e planilha
        </h2>
        <ul className={styles.rows}>
          <li className={styles.row}>
            <span className={styles.icon} aria-hidden>
              <DatabaseBackup size={18} strokeWidth={1.75} />
            </span>
            <div className={styles.text}>
              <span className={styles.label}>Exportar backup</span>
              <span className={styles.hint}>Salva todos os seus dados num arquivo .grao, para guardar ou levar a outro computador.</span>
            </div>
            <Button onClick={() => save(() => grao.backup.export(), 'Backup salvo:')}>Exportar backup</Button>
          </li>
          <li className={styles.row}>
            <span className={styles.icon} aria-hidden>
              <Upload size={18} strokeWidth={1.75} />
            </span>
            <div className={styles.text}>
              <span className={styles.label}>Importar backup</span>
              <span className={styles.hint}>Troca os dados deste computador pelos de um arquivo .grao. Antes, o Grão guarda uma cópia dos atuais.</span>
            </div>
            <Button onClick={pick}>Importar backup</Button>
          </li>
          <li className={styles.row}>
            <span className={styles.icon} aria-hidden>
              <FileSpreadsheet size={18} strokeWidth={1.75} />
            </span>
            <div className={styles.text}>
              <span className={styles.label}>Exportar CSV</span>
              <span className={styles.hint}>Gera uma planilha com todos os lançamentos, para abrir no Excel ou no LibreOffice.</span>
            </div>
            <Button onClick={() => save(() => grao.backup.exportCsv(), 'Planilha salva:')}>Exportar CSV</Button>
          </li>
        </ul>
      </section>

      <section className={styles.panel} aria-labelledby="bk-auto">
        <h2 id="bk-auto" className={styles.heading}>
          Cópias automáticas
        </h2>
        <p className={styles.intro}>
          Ao abrir, o Grão guarda uma cópia por dia e mantém as 7 mais recentes; se nenhuma delas tiver dados, guarda também a última
          que tem. {SAME_DAY_NOTE} Se uma IA altera os seus dados (Configurações › IA), o Grão
          guarda outra cópia antes da primeira alteração do dia. Antes de uma mudança grande
          (importar, apagar muita coisa), use Exportar backup.
        </p>
        {autos.isError && <p className={styles.hint}>Não foi possível listar as cópias.</p>}
        {autos.isSuccess && copies.length === 0 && (
          <p className={styles.hint}>Nenhuma cópia ainda. A primeira é feita na próxima vez que o Grão abrir.</p>
        )}
        {copies.length > 0 && (
          <ul className={styles.copies} aria-label="Cópias automáticas">
            {copies.map((copy) => (
              <li key={copy.path} className={styles.copy} data-unusable={!copy.check.ok || undefined}>
                <History size={16} strokeWidth={1.75} aria-hidden className={styles.copyIcon} />
                <span className={styles.copyText}>
                  <span className={styles.copyDate}>{longDate(copy.date)}</span>
                  <span className={styles.copyInfo}>{copySummary(copy)}</span>
                </span>
                {copy === best && <span className={styles.badge}>mais recente</span>}
                {copy.beforeAi && <span className={styles.badgeMuted}>antes de a IA alterar</span>}
                {copy.future && <span className={styles.badgeMuted}>data no futuro</span>}
                {copy.check.ok && (
                  <Button
                    variant="ghost"
                    className={styles.copyAction}
                    aria-label={`Restaurar a cópia de ${longDate(copy.date)}${copy.beforeAi ? ', antes de a IA alterar' : ''}`}
                    onClick={() => setDialog({ kind: 'restore', copy })}
                  >
                    Restaurar
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {(others.data ?? 0) > 0 && (
          <div className={styles.others}>
            <span className={styles.hint}>
              {others.data === 1
                ? 'Há também 1 cópia guardada antes de uma importação, restauração ou atualização, na pasta dos dados.'
                : `Há também ${others.data} cópias guardadas antes de importações, restaurações ou atualizações, na pasta dos dados.`}
            </span>
            <Button variant="ghost" icon={FolderOpen} onClick={openFolder}>
              Abrir a pasta
            </Button>
          </div>
        )}
      </section>

      <section className={styles.panel} aria-labelledby="bk-pasta">
        <h2 id="bk-pasta" className={styles.heading}>
          Pasta dos dados
        </h2>
        <div className={styles.row}>
          <div className={styles.text}>
            <span className={styles.path}>{folder.data ?? '…'}</span>
            <span className={styles.hint}>O banco do Grão e a pasta backups, com as cópias, ficam aqui.</span>
          </div>
          <Button icon={FolderOpen} onClick={openFolder}>
            Abrir a pasta
          </Button>
        </div>
      </section>

      <Modal
        open={dialog?.kind === 'import'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'import' && !dialog.result.ok ? 'Este arquivo não pode ser importado' : 'Importar este backup?'}
      >
        {dialog?.kind === 'import' && <ImportBody path={dialog.path} result={dialog.result} onClose={() => setDialog(null)} onPickAgain={pick} />}
      </Modal>
      <Modal open={dialog?.kind === 'restore'} onClose={() => setDialog(null)} title="Restaurar esta cópia?">
        {dialog?.kind === 'restore' && <RestoreBody copy={dialog.copy} onClose={() => setDialog(null)} />}
      </Modal>
    </div>
  )
}

/** Depois do sucesso a casca recarrega a janela; até lá, o modal mostra o aviso. */
function useReplace() {
  const [state, setState] = useState<{ busy: boolean; done: boolean; error: string | null }>({ busy: false, done: false, error: null })
  async function run(fn: () => Promise<Result<void>>): Promise<void> {
    setState({ busy: true, done: false, error: null })
    const r = await callApi(fn)
    setState(r.ok ? { busy: true, done: true, error: null } : { busy: false, done: false, error: r.error })
  }
  return { ...state, run }
}

interface ImportBodyProps {
  path: string
  result: PickResult
  onClose(): void
  onPickAgain(): void
}

function ImportBody({ path, result, onClose, onPickAgain }: ImportBodyProps) {
  const replace = useReplace()

  if (!result.ok) {
    return (
      <>
        <p className={styles.file}>{fileName(path)}</p>
        <p className={styles.body} role="alert">
          {REFUSAL_TEXT[result.reason]}
        </p>
        <p className={styles.note}>Nada foi alterado.</p>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose()
              onPickAgain()
            }}
          >
            Escolher outro arquivo
          </Button>
        </div>
      </>
    )
  }

  const { info } = result
  return (
    <>
      <p className={styles.file}>{fileName(path)}</p>
      <dl className={styles.summary}>
        <div>
          <dt>Lançamentos</dt>
          <dd>{plural(info.transactions, 'lançamento', 'lançamentos')}</dd>
        </div>
        <div>
          <dt>Contas</dt>
          <dd>{plural(info.accounts, 'conta', 'contas')}</dd>
        </div>
        <div>
          <dt>Período</dt>
          <dd>{rangeText(info.firstDate, info.lastDate)}</dd>
        </div>
        <div>
          <dt>Versão dos dados</dt>
          <dd>{info.schemaVersion}</dd>
        </div>
      </dl>
      <p className={styles.body}>
        Os dados atuais deste computador serão substituídos pelos deste backup. Antes disso, o Grão guarda uma cópia de
        segurança do estado atual na pasta backups.
      </p>
      {replace.error && (
        <p className={styles.error} role="alert">
          {replace.error}
        </p>
      )}
      {replace.done && <p className={styles.note} role="status">Dados importados. O Grão vai recarregar…</p>}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onClose} disabled={replace.busy}>
          Cancelar
        </Button>
        <Button variant="primary" disabled={replace.busy} onClick={() => replace.run(() => grao.backup.import(path))}>
          {replace.busy && !replace.done ? 'Importando…' : 'Substituir meus dados'}
        </Button>
      </div>
    </>
  )
}

function RestoreBody({ copy, onClose }: { copy: AutoBackup; onClose(): void }) {
  const replace = useReplace()
  return (
    <>
      <p className={styles.body}>
        Os seus dados voltam a ser como estavam em <strong>{longDate(copy.date)}</strong> ({inlineSummary(copy)}).{' '}
        {copy.beforeAi ? 'A cópia é de antes da primeira alteração da IA nesse dia: o que foi lançado depois disso não está nela.' : SAME_DAY_NOTE}{' '}
        Antes, o Grão guarda uma cópia de segurança do estado atual na pasta backups.
      </p>
      {replace.error && (
        <p className={styles.error} role="alert">
          {replace.error}
        </p>
      )}
      {replace.done && <p className={styles.note} role="status">Cópia restaurada. O Grão vai recarregar…</p>}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onClose} disabled={replace.busy}>
          Cancelar
        </Button>
        <Button variant="primary" disabled={replace.busy} onClick={() => replace.run(() => grao.backup.restoreAuto(copy.path))}>
          {replace.busy && !replace.done ? 'Restaurando…' : 'Restaurar'}
        </Button>
      </div>
    </>
  )
}
