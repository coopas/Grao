import { useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { RepairFinding, RepairKey } from '@shared/api'
import { formatBRL } from '@shared/money'
import { callApi, grao } from '../../api'
import { dayMonthNear } from '../../dateWords'
import { useUndoToast } from '../../feedback'
import { invalidateAll } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { Modal } from '../../ui/Modal'
import { useToast } from '../../ui/Toast'
import prefs from './Preferencias.module.css'
import styles from './VerificarDados.module.css'

/** O que cada verificação explica e faz. Uma verificação nova do backend entra aqui com o texto dela. */
const TEXTS: Record<RepairKey, { title: string; detail: string; action: string }> = {
  'sobras-de-contas-fixas': {
    title: 'Lançamentos de contas fixas excluídas',
    detail:
      'Até a versão 0.7.0, excluir uma conta fixa deixava os lançamentos já pagos dela, que continuavam descontando do saldo. Os marcados serão apagados.',
    action: 'apagar'
  },
  'contas-fixas-paradas': {
    title: 'Contas fixas paradas',
    detail:
      'O relógio do computador voltou no tempo e estas contas fixas pararam de cobrar. As marcadas voltam a cobrar a partir de hoje.',
    action: 'voltar a cobrar'
  }
}

const KNOWN = (f: RepairFinding) => f.key in TEXTS

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n.toLocaleString('pt-BR')} ${many}`
}

/**
 * Configurações › Preferências › "Verificar dados": procura o que erros de versões antigas deixaram gravado e corrige
 * o que a pessoa marcar. Os saldos e previsões são recalculados na hora a partir dos lançamentos.
 */
export function VerificarDados() {
  const toast = useToast()
  const offerUndo = useUndoToast()
  const today = useToday()
  const [busy, setBusy] = useState(false)
  const [findings, setFindings] = useState<RepairFinding[] | null>(null)
  const [clean, setClean] = useState(false)
  /** Os itens desmarcados, por verificação. */
  const [off, setOff] = useState<Record<string, Set<number>>>({})
  const last = useRef<RepairFinding[] | null>(null)
  if (findings) last.current = findings
  const shown = findings ?? last.current ?? []

  async function check(): Promise<void> {
    setBusy(true)
    setClean(false)
    try {
      const result = await callApi(() => grao.repair.check())
      if (!result.ok) return void toast.show(result.error)
      const found = result.value.filter(KNOWN)
      if (found.length === 0) {
        setClean(true)
        return
      }
      setOff({})
      setFindings(found)
    } finally {
      setBusy(false)
    }
  }

  function toggle(key: string, id: number): void {
    setOff((prev) => {
      const next = new Set(prev[key] ?? [])
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { ...prev, [key]: next }
    })
  }

  const chosen = shown
    .map((f) => ({ key: f.key, ids: f.items.map((i) => i.id).filter((id) => !off[f.key]?.has(id)) }))
    .filter((f) => f.ids.length > 0)
  const total = chosen.reduce((n, f) => n + f.ids.length, 0)

  async function apply(): Promise<void> {
    if (total === 0) return
    setBusy(true)
    try {
      const result = await callApi(() => grao.repair.apply(chosen))
      if (!result.ok) return void toast.show(result.error)
      setFindings(null)
      const count = result.value.fixed.reduce((n, f) => n + f.count, 0)
      const message = count === 0 ? 'Nada mudou: já estava corrigido' : `${plural(count, 'correção aplicada', 'correções aplicadas')}`
      const removed = result.value.removed
      // O "Desfazer" sai antes da releitura (ver `undoSlot`).
      if (removed.length > 0) offerUndo(message, () => grao.repair.undo(removed), 'Correções desfeitas')
      else toast.show(message)
      await invalidateAll()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className={prefs.row}>
        <span className={prefs.icon} aria-hidden>
          <ShieldCheck size={18} strokeWidth={1.75} />
        </span>
        <div className={prefs.text}>
          <span className={prefs.label}>Verificar e corrigir dados</span>
          <span className={prefs.hint}>
            {clean
              ? 'Tudo certo: nada a corrigir.'
              : 'Procura o que erros de versões antigas deixaram gravado (como lançamentos de uma conta fixa excluída que ainda descontam do saldo) e corrige o que você escolher. Os saldos são recalculados na hora.'}
          </span>
        </div>
        <Button disabled={busy} onClick={() => void check()}>
          Verificar agora
        </Button>
      </div>

      <Modal open={findings !== null} onClose={() => !busy && setFindings(null)} title="Verificar dados">
        {shown.map((f) => {
          const text = TEXTS[f.key]
          return (
            <section key={f.key} className={styles.finding} aria-labelledby={`verificar-${f.key}`}>
              <h3 id={`verificar-${f.key}`} className={styles.title}>
                {text.title} <span className={styles.count}>({f.items.length.toLocaleString('pt-BR')})</span>
              </h3>
              <p className={styles.detail}>{text.detail}</p>
              <ul className={styles.items}>
                {f.items.map((item) => {
                  const on = !off[f.key]?.has(item.id)
                  const sign = item.kind === 'receita' ? '+' : item.kind === 'despesa' ? '−' : ''
                  return (
                    <li key={item.id}>
                      <label className={styles.item}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => toggle(f.key, item.id)}
                          aria-label={`${text.action}: ${item.label}`}
                        />
                        <span className={styles.label}>{item.label}</span>
                        {item.date && <span className={styles.date}>{dayMonthNear(item.date, today)}</span>}
                        <span className={styles.amount}>
                          {sign}
                          {formatBRL(item.amountCents)}
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
        <div className={styles.actions}>
          <Button variant="ghost" disabled={busy} onClick={() => setFindings(null)}>
            Cancelar
          </Button>
          <Button variant="primary" disabled={busy || total === 0} onClick={() => void apply()}>
            {total === 0 ? 'Nada marcado' : `Corrigir ${plural(total, 'item', 'itens')}`}
          </Button>
        </div>
      </Modal>
    </>
  )
}
