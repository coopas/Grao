import { useId, useMemo, useState, type FormEvent } from 'react'
import { ArrowRight, HandCoins, Pencil, Plus, Trash2, UsersRound } from 'lucide-react'
import { formatBRL } from '@shared/money'
import type { Category, MonthKey, Person, PersonSummary, PersonUsage, Transaction } from '@shared/types'
import { callApi, grao } from '../api'
import { openQuickEntry, openTransactionEditor } from '../features/transaction-form/QuickEntry'
import { dayLabel, groupByDay } from '../features/transaction-list/days'
import { openLancamentosWith } from '../features/transaction-list/preset'
import { ScopeConfirm, type Scope } from '../features/invoice/ScopeConfirm'
import { TransactionRow, type RowActions } from '../features/transaction-list/TransactionRow'
import { invalidateAll, useAccounts, useCards, useCategories, usePeopleSummary, useTransactions } from '../queries'
import { useToday } from '../today'
import { localDate } from '@shared/dates'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { EmptyState } from '../ui/EmptyState'
import { Modal } from '../ui/Modal'
import { MonthStepper } from '../ui/MonthStepper'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from './Pessoas.module.css'

/** O primeiro e o último dia do mês. */
function bounds(month: MonthKey): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` }
}

/** A categoria de um pagamento recebido: Reembolso (pela arte ou pelo nome), se existir e estiver ativa. */
export function refundCategory(categories: Category[]): number | null {
  const active = categories.filter((c) => c.kind === 'receita' && !c.archived)
  const byArt = active.find((c) => c.artKey === 'categorias/reembolso')
  const byName = active.find((c) => c.name.trim().toLocaleLowerCase('pt-BR') === 'reembolso')
  return (byArt ?? byName)?.id ?? null
}

/** Pagamento da pessoa: receita em conta (o estorno no cartão abate o que ela deve). */
const isPayment = (tx: Transaction) => tx.kind === 'receita' && tx.cardId === null

/** "Falta pagar": o valor, "Em dia" ou o crédito. */
export function owedWords(cents: number): { text: string; tone: 'due' | 'ok' | 'credit' } {
  if (cents > 0) return { text: formatBRL(cents), tone: 'due' }
  if (cents === 0) return { text: 'Em dia', tone: 'ok' }
  return { text: `Crédito de ${formatBRL(-cents)}`, tone: 'credit' }
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className={styles.figure}>
      <dt>{label}</dt>
      <dd data-tone={tone}>{value}</dd>
    </div>
  )
}

/** Os lançamentos da pessoa no mês: o que ela gastou e o que pagou, com editar e excluir. */
function PersonItems({ person, month, actions }: { person: PersonSummary; month: MonthKey; actions: RowActions }) {
  const today = useToday()
  const { from, to } = bounds(month)
  const list = useTransactions({ personId: person.personId, from, to })
  const { data: accounts } = useAccounts()
  const { data: categories } = useCategories()
  const { data: cards } = useCards()
  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const cardMap = useMemo(() => new Map((cards ?? []).map((c) => [c.id, c])), [cards])
  const charges = list.rows.filter((t) => !isPayment(t))
  const payments = list.rows.filter(isPayment)
  if (list.isError) return <p className={styles.notice}>Não foi possível carregar os lançamentos.</p>
  if (!list.isSuccess) return null
  const section = (title: string, rows: Transaction[], empty: string) => (
    <section className={styles.items} aria-label={`${title} de ${person.name}`}>
      <h3 className={styles.itemsTitle}>{title}</h3>
      {rows.length === 0 ? (
        <p className={styles.notice}>{empty}</p>
      ) : (
        groupByDay(rows).map((group) => (
          <div key={group.date}>
            <h4 className={styles.day}>{dayLabel(group.date, localDate(today))}</h4>
            <ul className={styles.rows}>
              {group.rows.map((tx) => (
                <TransactionRow key={tx.id} tx={tx} accounts={accountMap} categories={categories ?? []} actions={actions} cards={cardMap} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  )
  return (
    <div className={styles.itemsBox}>
      {section('Gastos do mês', charges, 'Nada neste mês.')}
      {section('Pagamentos do mês', payments, 'Nenhum pagamento neste mês.')}
      {list.hasNextPage && (
        <Button variant="ghost" onClick={() => void list.fetchNextPage()}>
          Mostrar mais
        </Button>
      )}
      <button
        type="button"
        className={styles.more}
        onClick={() => openLancamentosWith({ month: from, filters: { personId: person.personId } })}
      >
        Ver em Lançamentos
        <ArrowRight size={14} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}

/** Nome novo ou renomear. */
function NameForm({ person, onDone, onCancel }: { person: Person | null; onDone(saved: Person): void; onCancel(): void }) {
  const id = useId()
  const [name, setName] = useState(person?.name ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const clean = name.trim()
    if (clean.length === 0 || clean.length > 60) return setError('Dê um nome de até 60 caracteres')
    setSaving(true)
    const result = await callApi(() => (person ? grao.people.rename(person.id, clean) : grao.people.create(clean)))
    setSaving(false)
    if (!result.ok) return setError(result.error)
    await invalidateAll()
    onDone(result.value)
  }

  return (
    <form className={styles.nameForm} onSubmit={(e) => void submit(e)} noValidate>
      <label className={styles.label} htmlFor={`${id}-nome`}>
        Nome
      </label>
      <input
        id={`${id}-nome`}
        className={styles.input}
        type="text"
        autoComplete="off"
        autoFocus
        maxLength={60}
        placeholder="Ex.: Ana, Mãe, Carlos do trabalho"
        value={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-erro` : undefined}
        onChange={(e) => {
          setName(e.target.value)
          setError(null)
        }}
      />
      {error && (
        <p id={`${id}-erro`} className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.modalActions}>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {person ? 'Salvar' : 'Cadastrar'}
        </Button>
      </div>
    </form>
  )
}

/** A pergunta antes de apagar: o que ela gastou volta a ser meu; e os pagamentos? */
function RemoveForm({ person, usage, onDone, onCancel }: { person: PersonSummary; usage: PersonUsage; onDone(): void; onCancel(): void }) {
  const toast = useToast()
  const [keepPayments, setKeepPayments] = useState(true)
  const [busy, setBusy] = useState(false)
  const name = person.name

  async function remove(): Promise<void> {
    setBusy(true)
    const result = await callApi(() => grao.people.remove(person.personId, usage.payments > 0 && !keepPayments))
    setBusy(false)
    if (!result.ok) return void toast.show(result.error)
    await invalidateAll()
    const removed = result.value.removedPayments
    toast.show(removed > 0 ? `${name} foi apagada, com ${removed === 1 ? '1 pagamento' : `${removed} pagamentos`}` : `${name} foi apagada`)
    onDone()
  }

  const charges = usage.charges === 1 ? '1 gasto' : `${usage.charges} gastos`
  const bills = usage.recurrences === 1 ? '1 conta fixa' : `${usage.recurrences} contas fixas`
  return (
    <div className={styles.removeBox}>
      <p className={styles.modalText}>
        {usage.charges > 0 || usage.recurrences > 0
          ? `${[usage.charges > 0 ? charges : null, usage.recurrences > 0 ? bills : null].filter(Boolean).join(' e ')} de ${name} voltam a ser seus. Nada é apagado deles.`
          : `${name} não tem gastos marcados.`}
      </p>
      {usage.payments > 0 && (
        <fieldset className={styles.choice}>
          <legend>
            {usage.payments === 1 ? 'O pagamento' : `Os ${usage.payments} pagamentos`} de {name} ({formatBRL(usage.paymentsCents)})
          </legend>
          <label>
            <input type="radio" name="pagamentos" checked={keepPayments} onChange={() => setKeepPayments(true)} />
            Manter como receitas comuns (o saldo das contas não muda)
          </label>
          <label>
            <input type="radio" name="pagamentos" checked={!keepPayments} onChange={() => setKeepPayments(false)} />
            Apagar também (o saldo das contas diminui)
          </label>
        </fieldset>
      )}
      <div className={styles.modalActions}>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void remove()}>
          Apagar {name}
        </Button>
      </div>
    </div>
  )
}

export function Pessoas() {
  const today = useToday()
  const toast = useToast()
  const [month, setMonth] = useState<MonthKey>(today.slice(0, 7))
  const summary = usePeopleSummary(month)
  const { data: categories } = useCategories()
  const people = summary.data
  const [naming, setNaming] = useState<null | 'new' | Person>(null)
  const [removing, setRemoving] = useState<{ person: PersonSummary; usage: PersonUsage } | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const [asking, setAsking] = useState<Transaction | null>(null)

  async function askRemove(person: PersonSummary): Promise<void> {
    const usage = await callApi(() => grao.people.usage(person.personId), { keepUndo: true })
    if (!usage.ok) return void toast.show(usage.error)
    setRemoving({ person, usage: usage.value })
  }

  function registerPayment(person: PersonSummary): void {
    const owed = person.owedCents
    openQuickEntry({
      kind: 'receita',
      status: 'pago',
      personId: person.personId,
      categoryId: refundCategory(categories ?? []),
      description: `Pagamento de ${person.name}`,
      ...(owed > 0 ? { amountCents: owed } : {})
    })
  }

  async function removeTx(tx: Transaction, scope: Scope): Promise<void> {
    setAsking(null)
    const result =
      scope === 'esta-e-proximas'
        ? await callApi<Transaction | Transaction[]>(() => grao.transactions.removeGroup(tx.id))
        : await callApi<Transaction | Transaction[]>(() => grao.transactions.remove(tx.id))
    if (!result.ok) return void toast.show(result.error)
    const back = result.value
    toast.show(Array.isArray(back) && back.length > 1 ? `${back.length} parcelas excluídas` : 'Lançamento excluído', {
      label: 'Desfazer',
      async run() {
        const undone = await callApi<Transaction | Transaction[]>(() =>
          Array.isArray(back) ? grao.transactions.restoreMany(back) : grao.transactions.restore(back)
        )
        await invalidateAll()
        toast.show(undone.ok ? 'Lançamento restaurado' : undone.error)
      }
    })
    await invalidateAll()
  }

  const actions: RowActions = {
    edit: (tx) => openTransactionEditor(tx),
    remove: (tx) => (tx.installment ? setAsking(tx) : void removeTx(tx, 'so-esta'))
  }

  const newButton = (
    <Button variant="secondary" icon={Plus} onClick={() => setNaming('new')}>
      Nova pessoa
    </Button>
  )
  const totalOwed = (people ?? []).reduce((sum, p) => sum + Math.max(0, p.owedCents), 0)

  return (
    <>
      <ScreenHeader
        title="Pessoas"
        subtitle={
          people && people.length > 0
            ? totalOwed > 0
              ? `Falta receber ${formatBRL(totalOwed)} até o fim do mês`
              : 'Ninguém te deve nada até o fim do mês'
            : 'Quem usa o seu cartão ou te deve algo'
        }
        actions={people && people.length > 0 ? newButton : undefined}
        launch={people && people.length === 0 ? 'secondary' : 'primary'}
      />

      {summary.isError && !people && <p className={styles.notice}>Não foi possível carregar as pessoas.</p>}

      {people && people.length === 0 && (
        <EmptyState
          art="nino/acenando"
          fallbackIcon={UsersRound}
          title="Ninguém cadastrado"
          text="Cadastre quem usa o seu cartão ou te deve algo. Nos lançamentos aparece “De quem é”, e aqui você vê quanto cada um gastou e quanto falta pagar."
          action={{ label: 'Nova pessoa', icon: Plus, onClick: () => setNaming('new') }}
        />
      )}

      {people && people.length > 0 && (
        <>
          <div className={styles.toolbar}>
            <MonthStepper month={month} onChange={setMonth} />
          </div>
          <ul className={styles.list}>
            {people.map((p) => {
              const owed = owedWords(p.owedCents)
              const expanded = open === p.personId
              return (
                <li key={p.personId}>
                  <Card className={styles.person}>
                    <div className={styles.top}>
                      <span className={styles.avatar} aria-hidden>
                        {p.name.trim().charAt(0).toLocaleUpperCase('pt-BR')}
                      </span>
                      <h2 className={styles.name}>{p.name}</h2>
                      <div className={styles.tools}>
                        <button type="button" className={styles.tool} aria-label={`Renomear ${p.name}`} title="Renomear" onClick={() => setNaming({ id: p.personId, name: p.name })}>
                          <Pencil size={16} strokeWidth={1.75} aria-hidden />
                        </button>
                        <button type="button" className={styles.tool} aria-label={`Apagar ${p.name}`} title="Apagar" onClick={() => void askRemove(p)}>
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden />
                        </button>
                      </div>
                    </div>
                    <dl className={styles.figures}>
                      <Figure label="Neste mês" value={formatBRL(p.monthCents)} />
                      <Figure label="Falta pagar" value={owed.text} tone={owed.tone} />
                      <Figure label="A vir" value={formatBRL(p.laterCents)} />
                      <Figure label="Total" value={owedWords(p.totalCents).text} tone={owedWords(p.totalCents).tone} />
                    </dl>
                    {p.paidMonthCents > 0 && <p className={styles.paid}>Pagou {formatBRL(p.paidMonthCents)} neste mês</p>}
                    <div className={styles.actions}>
                      <Button variant="secondary" icon={HandCoins} onClick={() => registerPayment(p)}>
                        Registrar pagamento
                      </Button>
                      <Button
                        variant="ghost"
                        aria-expanded={expanded}
                        onClick={() => setOpen(expanded ? null : p.personId)}
                      >
                        {expanded ? 'Esconder os itens' : 'Ver os itens do mês'}
                      </Button>
                    </div>
                    {expanded && <PersonItems person={p} month={month} actions={actions} />}
                  </Card>
                </li>
              )
            })}
          </ul>
        </>
      )}

      <Modal open={naming !== null} onClose={() => setNaming(null)} title={naming !== null && naming !== 'new' ? 'Renomear' : 'Nova pessoa'}>
        {naming !== null && (
          <NameForm
            key={naming === 'new' ? 'new' : naming.id}
            person={naming === 'new' ? null : naming}
            onCancel={() => setNaming(null)}
            onDone={(saved) => {
              setNaming(null)
              toast.show(naming === 'new' ? `${saved.name} foi cadastrada` : 'Nome atualizado')
            }}
          />
        )}
      </Modal>

      <Modal open={removing !== null} onClose={() => setRemoving(null)} title={`Apagar ${removing?.person.name ?? ''}?`}>
        {removing && (
          <RemoveForm person={removing.person} usage={removing.usage} onCancel={() => setRemoving(null)} onDone={() => setRemoving(null)} />
        )}
      </Modal>

      <Modal
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={asking?.installment ? `Excluir a parcela ${asking.installment.number}/${asking.installment.count}?` : 'Excluir?'}
      >
        {asking && (
          <ScopeConfirm tx={asking} closed={false} onRemove={(scope) => void removeTx(asking, scope)} onCancel={() => setAsking(null)} />
        )}
      </Modal>
    </>
  )
}
