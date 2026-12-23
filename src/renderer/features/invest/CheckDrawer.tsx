import { useId, useState, type FormEvent } from 'react'
import type { ISODate } from '@shared/dates'
import type { Basis, Checked, Position } from '@shared/invest'
import { formatBRL } from '@shared/money'
import { callApi, grao } from '../../api'
import { useFailureToast } from '../../feedback'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DateInput } from '../../ui/DateInput'
import { DialogFooter } from '../../ui/DialogFooter'
import { Drawer } from '../../ui/Drawer'
import { MoneyInput } from '../../ui/MoneyInput'
import { Segmented } from '../../ui/Segmented'
import { BASIS } from './LinkDrawer'
import { Field, TextInput, useSave } from './form'
import styles from './Invest.module.css'

/** A diferença entre o extrato e o Grão, na mesma base. */
export function differenceText(c: Pick<Checked, 'differenceCents'>): string {
  if (c.differenceCents === null) return 'O Grão não tem uma estimativa nesta base para comparar.'
  if (c.differenceCents === 0) return 'O extrato bate com o Grão.'
  return `Seu extrato mostra ${formatBRL(Math.abs(c.differenceCents))} a ${c.differenceCents > 0 ? 'mais' : 'menos'}.`
}

function CheckForm({ position, onClose }: { position: Position; onClose(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const fail = useFailureToast()
  const [date, setDate] = useState<ISODate>(today)
  const [basis, setBasis] = useState<Basis>('bruto')
  const [value, setValue] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<Checked | null>(null)
  const [error, setError] = useState('')

  async function compare(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (value === null) return setError('Diga o saldo que está no extrato')
    if (date === '' || date > today) return setError('A data do extrato precisa ser até hoje')
    setError('')
    const r = await callApi(() => grao.investments.check({ accountId: position.accountId, date, basis, valueCents: value, dry: true }), { keepUndo: true })
    if (!r.ok) return fail(r)
    setResult(r.value)
  }

  async function keep(): Promise<void> {
    if (value === null) return
    const saved = await save(
      () => grao.investments.check({ accountId: position.accountId, date, basis, valueCents: value, reason: reason.trim() }),
      'Conferência guardada'
    )
    if (saved) onClose()
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void compare(e)} noValidate>
      <Field id={`${id}-data`} label="Data do extrato">
        <DateInput id={`${id}-data`} value={date} onChange={(v) => (setDate(v), setResult(null))} />
      </Field>
      <Segmented label="O saldo é" options={BASIS} value={basis} onChange={(v) => (setBasis(v as Basis), setResult(null))} />
      <Field id={`${id}-valor`} label="Saldo no extrato" error={error || undefined}>
        <MoneyInput id={`${id}-valor`} valueCents={value} onChange={(v) => (setValue(v), setResult(null))} allowZero />
      </Field>
      {result && (
        <div className={styles.result} aria-live="polite">
          <p className={styles.strong}>{differenceText(result)}</p>
          {result.expectedCents !== null && <p className={styles.note}>{`O Grão calcula ${formatBRL(result.expectedCents)} ${basis === 'bruto' ? 'bruto' : 'líquido'} nesse dia.`}</p>}
          {result.partial && <p className={styles.warn}>Ainda faltam taxas do CDI até essa data: a diferença pode ser só isso.</p>}
          {result.review && !result.partial && position.mode === 'cdi' && (
            <ul className={styles.bullets}>
              <li>O percentual do CDI é o do contrato?</li>
              <li>As datas em que o dinheiro começou a render estão certas?</li>
              <li>Falta algum aporte ou resgate?</li>
              <li>O extrato mostra o bruto ou o líquido?</li>
              <li>Poucos centavos costumam ser arredondamento do banco.</li>
            </ul>
          )}
          <Field id={`${id}-motivo`} label="Motivo ou observação (opcional)">
            <TextInput id={`${id}-motivo`} wide value={reason} onChange={setReason} maxLength={200} />
          </Field>
          <p className={styles.hint}>
            {position.mode === 'manual' ? 'O saldo da caixinha passa a ser o do extrato. Nenhuma receita é lançada.' : 'A conferência fica guardada; o cálculo do Grão não muda, e a diferença não vira rendimento.'}
          </p>
        </div>
      )}
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          {result ? (
            <Button variant="primary" disabled={busy} onClick={() => void keep()}>
              Guardar conferência
            </Button>
          ) : (
            <Button variant="primary" type="submit" form={`${id}-form`}>
              Comparar
            </Button>
          )}
        </div>
      </DialogFooter>
    </form>
  )
}

export function CheckDrawer({ position, onClose }: { position: Position | null; onClose(): void }) {
  return (
    <Drawer open={position !== null} onClose={onClose} title={position ? `Conferir ${position.name} com o banco` : 'Conferir com o banco'}>
      {position && <CheckForm position={position} onClose={onClose} />}
    </Drawer>
  )
}
