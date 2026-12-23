import { useId, useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import type { ISODate } from '@shared/dates'
import type { Basis, LinkInput, Liquidity, Position, Product, ProfileInput } from '@shared/invest'
import { formatBRL } from '@shared/money'
import { formatPercentBp, parsePercentBp } from '@core/planning'
import { grao } from '../../api'
import { useAccounts, useInvestOverview, useLinkPreview } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DateInput } from '../../ui/DateInput'
import { DialogFooter } from '../../ui/DialogFooter'
import { Drawer } from '../../ui/Drawer'
import { MoneyInput } from '../../ui/MoneyInput'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { AccountPicker, Field, TextInput, useSave } from './form'
import { valueLabel, shownCents, NET_REASON } from './text'
import styles from './Invest.module.css'

const PRODUCTS: { value: Product; label: string }[] = [
  { value: 'manual', label: 'Saldo manual' },
  { value: 'cdb', label: 'CDB' },
  { value: 'rdb', label: 'RDB' }
]
const LIQUIDITY: { value: Liquidity; label: string }[] = [
  { value: 'diaria', label: 'Todo dia' },
  { value: 'carencia', label: 'Após carência' },
  { value: 'vencimento', label: 'No vencimento' }
]
export const BASIS: { value: Basis; label: string }[] = [
  { value: 'bruto', label: 'Bruto' },
  { value: 'liquido', label: 'Líquido' }
]

type Errors = Record<string, string>
type ProfileState = {
  product: Product; institution: string; objective: string; cdi: string; liquidity: Liquidity; grace: string
  maturity: ISODate | ''; settle: string; partial: boolean
}

const startProfile = (p?: Position): ProfileState => ({
  product: p?.product ?? 'cdb',
  institution: p?.institution ?? '',
  objective: p?.objective ?? '',
  cdi: p?.cdiBp ? formatPercentBp(p.cdiBp).replace('%', '') : '100',
  liquidity: p?.liquidity ?? 'diaria',
  grace: p?.graceDays ? String(p.graceDays) : '',
  maturity: p?.maturity ?? '',
  settle: String(p?.settleDays ?? 0),
  partial: p?.partial ?? true
})

const wholeNumber = (t: string): number | null => (/^\d{1,4}$/.test(t.trim()) ? Number(t.trim()) : null)

/** O contrato como o backend pede; os erros vão para `found`. */
function readProfile(s: ProfileState, found: Errors): ProfileInput {
  const base = { product: s.product, institution: s.institution.trim(), objective: s.objective.trim(), liquidity: s.liquidity, partial: s.partial }
  const settle = wholeNumber(s.settle)
  if (settle === null || settle > 60) found.prazo = 'De 0 a 60 dias úteis (0: cai no mesmo dia)'
  const grace = s.liquidity === 'carencia' ? wholeNumber(s.grace) : null
  if (s.liquidity === 'carencia' && !grace) found.carencia = 'Diga de quantos dias é a carência'
  if (s.liquidity === 'vencimento' && s.maturity === '') found.vencimento = 'Diga a data do vencimento'
  const profile: ProfileInput = { ...base, settleDays: settle ?? 0, graceDays: grace, maturity: s.maturity === '' ? null : s.maturity }
  if (s.product === 'manual') return profile
  const bp = parsePercentBp(s.cdi)
  if (bp === null || Number.isNaN(bp) || bp < 1 || bp > 50_000) found.cdi = 'De 0,01% a 500% (100% é o CDI inteiro)'
  return { ...profile, cdiBp: bp }
}

/** Os campos do contrato: percentual, regra de resgate, prazo e vencimento. */
function ProfileFields({ id, state, set, errors, lockMode }: {
  id: string; state: ProfileState; set(patch: Partial<ProfileState>): void; errors: Errors; lockMode?: boolean
}) {
  const cdi = state.product !== 'manual'
  const products = lockMode ? PRODUCTS.filter((p) => (p.value === 'manual') === !cdi) : PRODUCTS
  return (
    <>
      <Field id={`${id}-instituicao`} label="Instituição (opcional)">
        <TextInput id={`${id}-instituicao`} wide value={state.institution} onChange={(v) => set({ institution: v })} placeholder="Ex.: o nome do banco" maxLength={60} />
      </Field>
      <Field id={`${id}-objetivo`} label="Objetivo (opcional)">
        <TextInput id={`${id}-objetivo`} wide value={state.objective} onChange={(v) => set({ objective: v })} placeholder="Ex.: Reserva, viagem" maxLength={60} />
      </Field>
      {products.length > 1 && (
        <Field
          id={`${id}-tipo`}
          label="Como acompanhar"
          group
          hint={
            cdi
              ? 'O Grão calcula o rendimento por um percentual do CDI. Nunca mude para o CDI algo que não é CDB nem RDB (uma conta remunerada, um fundo, uma LCI): o imposto e o prazo são outros.'
              : 'Você informa o saldo quando conferir no banco. O Grão não calcula rendimento.'
          }
        >
          <Segmented label="Como acompanhar" options={products} value={state.product} onChange={(v) => set({ product: v as Product })} />
        </Field>
      )}
      {cdi && (
        <Field id={`${id}-cdi`} label="Percentual do CDI contratado" error={errors.cdi} hint="Está no extrato ou nos detalhes da aplicação no app do banco, como “100% do CDI”.">
          <TextInput id={`${id}-cdi`} value={state.cdi} onChange={(v) => set({ cdi: v })} unit="% do CDI" inputMode="decimal" invalid={!!errors.cdi} />
        </Field>
      )}
      <Field id={`${id}-liquidez`} label="Quando dá para resgatar" group>
        <Segmented label="Quando dá para resgatar" options={LIQUIDITY} value={state.liquidity} onChange={(v) => set({ liquidity: v as Liquidity })} />
      </Field>
      {state.liquidity === 'carencia' && (
        <Field id={`${id}-carencia`} label="Carência de cada aplicação" error={errors.carencia}>
          <TextInput id={`${id}-carencia`} value={state.grace} onChange={(v) => set({ grace: v })} unit="dias corridos" inputMode="numeric" invalid={!!errors.carencia} />
        </Field>
      )}
      <Field id={`${id}-vencimento`} label={state.liquidity === 'vencimento' ? 'Vencimento' : 'Vencimento (opcional)'} error={errors.vencimento}>
        <span className={styles.inputRow}>
          <DateInput id={`${id}-vencimento`} value={state.maturity} onChange={(v) => set({ maturity: v })} invalid={!!errors.vencimento} />
          {state.maturity !== '' && (
            <Button variant="ghost" onClick={() => set({ maturity: '' })}>
              Sem vencimento
            </Button>
          )}
        </span>
      </Field>
      <Field id={`${id}-prazo`} label="Depois do pedido, o dinheiro cai em" error={errors.prazo} hint="0: no mesmo dia.">
        <TextInput id={`${id}-prazo`} value={state.settle} onChange={(v) => set({ settle: v })} unit="dias úteis" inputMode="numeric" invalid={!!errors.prazo} />
      </Field>
      <Switch checked={state.partial} onChange={(v) => set({ partial: v })}>
        Aceita resgate de uma parte
      </Switch>
    </>
  )
}

interface LotRow { key: number; date: ISODate | ''; cost: number | null }

/** Criar uma caixinha, ou vincular uma conta que já guarda o dinheiro. Nada é gravado antes da prévia dos saldos. */
function LinkForm({ accountId, onDone, onCancel }: { accountId: number | null; onDone(p: Position): void; onCancel(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const { data: accounts } = useAccounts()
  const { data: overview } = useInvestOverview()
  const linked = new Set([...(overview?.positions ?? []), ...(overview?.closed ?? [])].map((p) => p.accountId))
  const options = (accounts ?? []).filter((a) => !a.archived && !linked.has(a.id))
  const [existing, setExisting] = useState(accountId !== null)
  const [account, setAccount] = useState<number | null>(accountId)
  const [name, setName] = useState('')
  const [profile, setProfile] = useState(() => startProfile())
  const [goal, setGoal] = useState<number | null>(null)
  const [goalDate, setGoalDate] = useState<ISODate | ''>('')
  const [reserve, setReserve] = useState(true)
  const [has, setHas] = useState(false)
  const [how, setHow] = useState<'lotes' | 'saldo'>('lotes')
  const [lots, setLots] = useState<LotRow[]>([{ key: 1, date: '', cost: null }])
  const [verified, setVerified] = useState<{ date: ISODate; basis: Basis; value: number | null }>({ date: today, basis: 'bruto', value: null })
  const [errors, setErrors] = useState<Errors>({})
  const [input, setInput] = useState<LinkInput | null>(null)
  const preview = useLinkPreview(input)

  const chosen = options.find((a) => a.id === account)
  const cdi = profile.product !== 'manual'
  const opening = existing ? !!chosen && chosen.balanceCents !== 0 : has
  const useLots = cdi && how === 'lotes'

  function check(event: FormEvent): void {
    event.preventDefault()
    const found: Errors = {}
    if (existing && account === null) found.conta = 'Escolha a conta'
    if (!existing && name.trim() === '') found.nome = 'Dê um nome à caixinha'
    const next: LinkInput = {
      ...(existing ? { accountId: account ?? 0 } : { name: name.trim() }),
      profile: readProfile(profile, found),
      goalCents: goal,
      goalDate: goalDate === '' ? null : goalDate,
      reserve,
      saved: true
    }
    if (opening && useLots) {
      if (lots.some((l) => l.date === '' || l.date > today || l.cost === null)) found.lotes = 'Cada aplicação precisa da data (até hoje) e do valor aplicado'
      else next.lots = lots.map((l) => ({ acquiredOn: l.date, costCents: l.cost ?? 0 }))
    } else if (opening && (cdi || verified.value !== null)) {
      if (verified.value === null) found.saldo = 'Diga o saldo que está no extrato'
      else if (verified.date === '' || verified.date > today) found.saldo = 'A data do extrato precisa ser até hoje'
      else next.verified = { date: verified.date, basis: verified.basis, valueCents: verified.value }
    }
    if (goalDate !== '' && goalDate < today) found.data = 'Escolha uma data de hoje em diante'
    setErrors(found)
    if (Object.keys(found).length === 0) setInput(next)
  }

  async function confirm(): Promise<void> {
    if (!input) return
    const saved = await save(() => grao.investments.link(input), (p) => `${p.name} agora é uma caixinha`)
    if (saved) onDone(saved.value)
  }

  if (input) {
    const p = preview.data?.position
    return (
      <div className={styles.form}>
        <h3 className={styles.sub}>Antes de salvar, confira</h3>
        {preview.isError && (
          <p className={styles.error} role="alert">
            {preview.error.message}
          </p>
        )}
        {preview.data && p && (
          <>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Saldo</th>
                  <th scope="col">Antes</th>
                  <th scope="col">Depois</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Na conta, pelos lançamentos</th>
                  <td>{formatBRL(preview.data.bookBeforeCents)}</td>
                  <td>{formatBRL(preview.data.bookAfterCents)}</td>
                </tr>
                <tr>
                  <th scope="row">Contas do dia a dia</th>
                  <td>{formatBRL(preview.data.everydayBeforeCents)}</td>
                  <td>{formatBRL(preview.data.everydayAfterCents)}</td>
                </tr>
              </tbody>
            </table>
            <p className={styles.note}>
              {`${p.name}: ${formatBRL(shownCents(p))} (${valueLabel(p)}).`}
              {p.netReason && ` ${NET_REASON[p.netReason]}.`}
            </p>
            {preview.data.recognizedCents > 0 && (
              <p className={styles.note}>{`${formatBRL(preview.data.recognizedCents)} de rendimento já estavam nos lançamentos e não serão contados de novo.`}</p>
            )}
            <p className={styles.hint}>Nenhuma receita é lançada, e o histórico da conta fica como está. Dá para voltar ao saldo manual ou desvincular depois.</p>
          </>
        )}
        <DialogFooter>
          <div className={styles.actions}>
            <Button variant="ghost" onClick={() => setInput(null)}>
              Voltar
            </Button>
            <Button variant="primary" disabled={!preview.data || busy} onClick={() => void confirm()}>
              Salvar
            </Button>
          </div>
        </DialogFooter>
      </div>
    )
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={check} noValidate>
      <Field id={`${id}-ja`} label="Você já registra esse dinheiro no Grão?" group>
        <Segmented
          label="Você já registra esse dinheiro no Grão?"
          options={[
            { value: 'sim', label: 'Sim, vincular conta' },
            { value: 'nao', label: 'Não, criar nova' }
          ]}
          value={existing ? 'sim' : 'nao'}
          onChange={(v) => setExisting(v === 'sim')}
        />
      </Field>
      {existing ? (
        <Field
          id={`${id}-conta`}
          label="Conta"
          group
          error={errors.conta}
          hint={chosen ? `Saldo pelos lançamentos: ${formatBRL(chosen.balanceCents)}. O histórico continua.` : undefined}
        >
          <AccountPicker accounts={options} value={account} onChange={setAccount} labelledBy={`${id}-conta`} invalid={!!errors.conta} />
        </Field>
      ) : (
        <Field id={`${id}-nome`} label="Nome" error={errors.nome}>
          <TextInput id={`${id}-nome`} wide value={name} onChange={setName} placeholder="Ex.: Reserva de emergência" maxLength={60} invalid={!!errors.nome} />
        </Field>
      )}
      <ProfileFields id={id} state={profile} set={(patch) => setProfile((s) => ({ ...s, ...patch }))} errors={errors} />

      {!existing && (
        <Switch checked={has} onChange={setHas}>
          Já tenho dinheiro aplicado nela
        </Switch>
      )}
      {opening && (
        <fieldset className={styles.box}>
          <legend className={styles.label}>O que já está aplicado</legend>
          {cdi && (
            <Segmented
              label="O que você sabe"
              options={[
                { value: 'lotes', label: 'Data e valor' },
                { value: 'saldo', label: 'Só o saldo' }
              ]}
              value={how}
              onChange={(v) => setHow(v as 'lotes' | 'saldo')}
            />
          )}
          {useLots ? (
            <>
              {lots.map((l, i) => (
                <div key={l.key} className={styles.lotRow} role="group" aria-label={`Aplicação ${i + 1}`}>
                  <Field id={`${id}-lote-data-${l.key}`} label="Aplicado em">
                    <DateInput id={`${id}-lote-data-${l.key}`} value={l.date} onChange={(v) => setLots((all) => all.map((x) => (x.key === l.key ? { ...x, date: v } : x)))} />
                  </Field>
                  <Field id={`${id}-lote-valor-${l.key}`} label="Valor aplicado">
                    <MoneyInput id={`${id}-lote-valor-${l.key}`} valueCents={l.cost} onChange={(v) => setLots((all) => all.map((x) => (x.key === l.key ? { ...x, cost: v } : x)))} />
                  </Field>
                  {lots.length > 1 && (
                    <Button variant="ghost" icon={X} aria-label={`Tirar a aplicação ${i + 1}`} onClick={() => setLots((all) => all.filter((x) => x.key !== l.key))} />
                  )}
                </div>
              ))}
              <Button variant="ghost" icon={Plus} onClick={() => setLots((all) => [...all, { key: Math.max(...all.map((l) => l.key)) + 1, date: '', cost: null }])}>
                Outra aplicação
              </Button>
              {errors.lotes && (
                <p className={styles.error} role="alert">
                  {errors.lotes}
                </p>
              )}
              <p className={styles.hint}>Só o que ainda está aplicado, pelo valor que saiu da conta (sem o rendimento). Com a data, o Grão estima o imposto.</p>
            </>
          ) : (
            <>
              <Field id={`${id}-saldo`} label="Saldo no extrato" error={errors.saldo}>
                <MoneyInput id={`${id}-saldo`} valueCents={verified.value} onChange={(v) => setVerified((s) => ({ ...s, value: v }))} />
              </Field>
              <Field id={`${id}-saldo-data`} label="Data do extrato">
                <DateInput id={`${id}-saldo-data`} value={verified.date} onChange={(v) => setVerified((s) => ({ ...s, date: v }))} />
              </Field>
              <Segmented label="O saldo é" options={BASIS} value={verified.basis} onChange={(v) => setVerified((s) => ({ ...s, basis: v as Basis }))} />
              {cdi && <p className={styles.hint}>Sem a data e o valor de cada aplicação, o Grão não estima o imposto: mostra só o bruto.</p>}
            </>
          )}
        </fieldset>
      )}

      <Field id={`${id}-meta`} label="Meta (opcional)">
        <MoneyInput id={`${id}-meta`} valueCents={goal} onChange={setGoal} />
      </Field>
      <Field id={`${id}-meta-data`} label="Até quando (opcional)" error={errors.data}>
        <DateInput id={`${id}-meta-data`} value={goalDate} onChange={setGoalDate} min={today} />
      </Field>
      <Switch checked={reserve} onChange={setReserve}>
        Faz parte da reserva de emergência
      </Switch>
      <p className={styles.hint}>O dinheiro da caixinha fica fora do livre para gastar.</p>
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`}>
            Ver prévia
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function LinkDrawer({ open, accountId, onClose, onDone }: { open: boolean; accountId: number | null; onClose(): void; onDone(p: Position): void }) {
  return (
    <Drawer open={open} onClose={onClose} title={accountId === null ? 'Nova caixinha' : 'Vincular conta'}>
      {open && <LinkForm key={accountId ?? 'nova'} accountId={accountId} onDone={onDone} onCancel={onClose} />}
    </Drawer>
  )
}

function EditForm({ position, onClose }: { position: Position; onClose(): void }) {
  const id = useId()
  const { save, busy } = useSave()
  const [state, setState] = useState(() => startProfile(position))
  const [errors, setErrors] = useState<Errors>({})

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const found: Errors = {}
    const profile = readProfile(state, found)
    setErrors(found)
    if (Object.keys(found).length > 0) return
    const done = await save(
      () => grao.investments.edit({ accountId: position.accountId, profile, expectedVersion: position.version }),
      'Caixinha atualizada'
    )
    if (done) onClose()
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <ProfileFields id={id} state={state} set={(patch) => setState((s) => ({ ...s, ...patch }))} errors={errors} lockMode />
      {position.mode === 'cdi' && <p className={styles.hint}>O percentual novo vale para os próximos aportes. Para mudar as aplicações que já existem, use “Mudar o percentual”.</p>}
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy}>
            Salvar
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function EditDrawer({ open, position, onClose }: { open: boolean; position: Position; onClose(): void }) {
  return (
    <Drawer open={open} onClose={onClose} title={`Editar ${position.name}`}>
      {open && <EditForm position={position} onClose={onClose} />}
    </Drawer>
  )
}
