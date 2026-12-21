import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { todayLocal, type ISODate } from '@shared/dates'
import type { MonthKey, Transaction, TransactionInput, TxKind, TxStatus } from '@shared/types'
import type { CardSummary, Result } from '@shared/api'
import { NOTES_MAX } from '@shared/limits'
import { validateTransaction, type TxError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { useNav } from '../../nav'
import { invalidateAll, keys, queryClient, useAccounts, useCards, useCategories, useInvoices, usePeople } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { useFocusFirstError } from '../../ui/focusFirstError'
import { Modal } from '../../ui/Modal'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { useToast } from '../../ui/Toast'
import { useGroupFollowing } from '../transaction-list/groupFollowing'
import { ScopeChoice, type Scope } from '../transaction-list/ScopeChoice'
import { addMonthsToKey, dueDate } from '@core/cycle'
import { useToday } from '../../today'
import { invoiceName } from '../invoice/invoiceText'
import { DateField } from './DateField'
import { installmentCount, InstallmentsField } from './InstallmentsField'
import {
  accountOptions, categoryOptions, isPayment, parseWhere, PAYMENT_EDIT, readLastWhere, whereOptions, whereValue
} from './options'
import { RepeatField } from './RepeatField'
import { GONE_MESSAGE, isGone } from './stale'
import { TagsInput } from './TagsInput'
import { InvoiceLine, LockedCard, useInvoiceChoices, WhereField } from './WhereField'
import { PersonField } from './PersonField'
import styles from './TransactionForm.module.css'
import { useAvailableBanks } from '../banks/useBanks'


const FIELD_MESSAGES: Record<TxError, string> = {
  valor: 'Informe um valor',
  data: 'Data inválida',
  conta: 'Escolha a conta',
  destino: 'Escolha a conta de destino (diferente da origem)',
  categoria: 'Escolha uma categoria',
  descricao: 'Descrição com até 140 caracteres',
  cartao: 'Escolha um cartão ativo',
  fatura: 'Escolha a fatura anterior, a da regra ou a seguinte',
  parcelas: 'Parcelas de 1 a 24, cada uma de pelo menos R$ 0,01'
}
/** Texto no campo de valor que não se lê como valor (diferente de campo vazio). */
const UNREADABLE = 'Valor inválido'

const NO_CARDS: CardSummary[] = []

const KINDS: { value: TxKind; label: string }[] = [
  { value: 'despesa', label: 'Despesa' },
  { value: 'receita', label: 'Receita' },
  { value: 'transferencia', label: 'Transferência' }
]

const STATUSES: { value: TxStatus; label: string }[] = [
  { value: 'pago', label: 'Pago' },
  { value: 'pendente', label: 'Pendente' }
]

/** O que "Salvar e abrir outro" leva para o próximo formulário. */
export type Carry = Pick<TransactionInput, 'kind' | 'accountId' | 'cardId' | 'date'>

interface TransactionFormProps {
  /** Lançamento em edição; sem ele, cria. */
  stored?: Transaction
  /** Valores iniciais de um novo lançamento (duplicar, Nino, Início). */
  preset?: Partial<TransactionInput>
  onSaved(next: 'close' | 'again', carry: Carry): void
  onCancel(): void
  onDirtyChange?(dirty: boolean): void
  /** O lançamento em edição sumiu do banco. */
  onGone?(): void
}

export function TransactionForm({ stored, preset, onSaved, onCancel, onDirtyChange, onGone }: TransactionFormProps) {
  const toast = useToast()
  const { go } = useNav()
  const accountsQuery = useAccounts()
  const categoriesQuery = useCategories()
  const cardsQuery = useCards()
  const accounts = accountsQuery.data
  const categories = categoriesQuery.data
  // Sem os cartões (falha da ponte), o formulário segue só com as contas e oferece "Tentar de novo".
  const cardsFailed = !cardsQuery.data && cardsQuery.isError
  const cards = cardsQuery.data ?? (cardsFailed ? NO_CARDS : undefined)
  const basicsFailed = (!accounts && accountsQuery.isError) || (!categories && categoriesQuery.isError)
  const loadFailed = basicsFailed || cardsFailed
  const { data: knownTags = [] } = useQuery({ queryKey: keys.tags, queryFn: () => grao.tags.list() })
  const lastWhere = useQuery({ queryKey: keys.ultimoOnde, queryFn: () => grao.settings.get('ultimoOnde'), enabled: !stored })
  const lastAccount = useQuery({ queryKey: keys.ultimaConta, queryFn: () => grao.settings.get('ultimaConta'), enabled: !stored })
  const lastFetched = lastWhere.isFetched && lastAccount.isFetched
  const last = useMemo(() => readLastWhere(lastWhere.data, lastAccount.data), [lastWhere.data, lastAccount.data])
  const today = useToday()

  const start = stored ?? preset ?? {}
  const id = useId()
  const ids = {
    amount: `${id}-valor`,
    description: `${id}-descricao`,
    date: `${id}-data`,
    account: `${id}-conta`,
    dest: `${id}-destino`,
    category: `${id}-categoria`,
    installments: `${id}-parcelas`,
    tags: `${id}-etiquetas`,
    notes: `${id}-obs`,
    form: `${id}-form`
  }

  const [kind, setKind] = useState<TxKind>(start.kind ?? 'despesa')
  const [cents, setCents] = useState<number | null>(start.amountCents ?? null)
  const [amountState, setAmountState] = useState<MoneyState>(start.amountCents ? 'ok' : 'vazio')
  const [description, setDescription] = useState(start.description ?? '')
  const [date, setDate] = useState<ISODate>(start.date ?? todayLocal())
  const [where, setWhere] = useState<string | null>(() =>
    whereValue({ accountId: start.accountId ?? null, cardId: start.kind === 'transferencia' ? null : (start.cardId ?? null) })
  )
  const [destId, setDestId] = useState<number | null>(start.destAccountId ?? null)
  const [categoryId, setCategoryId] = useState<number | null>(start.categoryId ?? null)
  const [status, setStatus] = useState<TxStatus>(start.status ?? 'pago')
  const [invoiceMonth, setInvoiceMonth] = useState<MonthKey | null>(null)
  const [count, setCount] = useState('1')
  const [repeat, setRepeat] = useState(false)
  const [auto, setAuto] = useState(false)
  const [tags, setTags] = useState<string[]>(start.tags ?? [])
  const [notes, setNotes] = useState(start.notes ?? '')
  const [personId, setPersonId] = useState<number | null>(start.personId ?? null)
  const { data: people = [] } = usePeople()
  const [errors, setErrors] = useState<Partial<Record<TxError, string>>>({})
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState<{ input: TransactionInput; next: 'close' | 'again' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstError(formRef, attempt)
  const dirty = useRef(false)

  /** Toda mudança feita pela pessoa passa por aqui: marca o formulário como alterado e limpa o erro do campo. */
  function edit<T>(set: (v: T) => void, ...fields: TxError[]) {
    return (value: T) => {
      set(value)
      if (!dirty.current) {
        dirty.current = true
        onDirtyChange?.(true)
      }
      if (fields.length) {
        setErrors((current) => {
          const next = { ...current }
          for (const f of fields) delete next[f]
          return next
        })
      }
    }
  }

  function showErrors(codes: TxError[]): void {
    const messages: Partial<Record<TxError, string>> = Object.fromEntries(codes.map((code) => [code, FIELD_MESSAGES[code]]))
    if (messages.valor && amountState === 'invalido') messages.valor = UNREADABLE
    if (messages.conta && messages.cartao) delete messages.conta
    setErrors(messages)
    setAttempt((n) => n + 1)
  }

  const active = useMemo(() => accounts?.filter((a) => !a.archived) ?? [], [accounts])
  const activeCards = useMemo(() => cards?.filter((c) => !c.archived) ?? [], [cards])

  const parsed = parseWhere(where)
  const accountId = parsed?.accountId ?? null
  const cardId = kind === 'transferencia' ? null : (parsed?.cardId ?? null)
  const card = cardId === null ? undefined : cards?.find((c) => c.id === cardId)
  const onCard = cardId !== null
  const lockedInstallment = stored?.installment ?? null
  // Só valor e tipo mudam o total da fatura em que a compra já está.
  const storedChanged = !!stored && (cents !== stored.amountCents || kind !== stored.kind)
  const showInstallments = onCard && kind === 'despesa' && !stored
  const n = showInstallments ? installmentCount(count) : 1
  // Transferência entre contas também se repete ("guardar todo mês"); estorno no cartão e parcelada, não.
  const showRepeat = !stored && !(n > 1) && !(onCard && kind === 'receita')
  // Esta parcela e as seguintes (para perguntar o escopo, com o número e o valor).
  const following = useGroupFollowing(lockedInstallment ? (stored ?? null) : null)

  // Em que fatura cai a última parcela: as parcelas vão em faturas seguidas a partir da primeira (a da regra
  // ou a escolhida em "mudar"), como na api.
  const choices = useInvoiceChoices(showInstallments ? cardId : null, date)
  const { data: cardInvoices } = useInvoices(showInstallments ? cardId : null)
  const firstMonth = invoiceMonth ?? choices.data?.rule ?? null
  const lastInvoice = useMemo(() => {
    if (!card || !firstMonth || !(n > 1)) return null
    const month = addMonthsToKey(firstMonth, n - 1)
    const due = cardInvoices?.find((v) => v.closeMonth === month)?.dueDate ?? dueDate(month, card)
    return invoiceName({ dueDate: due }, today)
  }, [card, firstMonth, n, cardInvoices, today])

  // Lançamento novo (duplicado ou preenchido por outra tela) não nasce em conta, cartão ou categoria
  // arquivada: o campo volta a vazio e entra o padrão. A edição mantém o que tinha.
  useEffect(() => {
    if (stored || !accounts || !cards) return
    const p = parseWhere(where)
    const usable =
      p === null ||
      (p.accountId !== null ? accounts.some((a) => a.id === p.accountId && !a.archived) : cards.some((c) => c.id === p.cardId && !c.archived))
    if (!usable) setWhere(null)
    if (destId !== null && !accounts.some((a) => a.id === destId && !a.archived)) setDestId(null)
    // Só quando contas e cartões chegam: depois disso as escolhas vêm do seletor, que só oferece ativos.
  }, [stored, accounts, cards])
  useEffect(() => {
    if (stored || !categories || categoryId === null) return
    if (!categories.some((c) => c.id === categoryId && !c.archived)) setCategoryId(null)
  }, [stored, categories])

  /** A última conta usada, se ainda ativa; senão a primeira. Nunca a de destino já escolhida (ex.: "Guardar" de uma meta). */
  const defaultAccount = () =>
    (active.find((a) => a.id === last.accountId && a.id !== destId) ?? active.find((a) => a.id !== destId))?.id ?? null

  // "Onde" de um lançamento novo: o último usado (cartão ou conta), se ainda ativo; senão a última conta.
  useEffect(() => {
    if (stored || where !== null || !accounts || !cards || !lastFetched) return
    const lastCard = kind !== 'transferencia' ? activeCards.find((c) => c.id === last.cardId) : undefined
    const account = defaultAccount()
    const fallbackCard = kind !== 'transferencia' ? activeCards[0] : undefined
    const pick = lastCard ? `cartao:${lastCard.id}` : account !== null ? `conta:${account}` : fallbackCard ? `cartao:${fallbackCard.id}` : null
    if (pick) setWhere(pick)
  }, [stored, where, accounts, cards, active, activeCards, last, lastFetched, kind])

  const banks = useAvailableBanks()
  const whereChoices = useMemo(
    () =>
      whereOptions(accounts ?? [], cards ?? [], kind, {
        accountId: stored?.accountId ?? null,
        cardId: stored?.cardId ?? null
      }, banks),
    [accounts, cards, kind, stored, banks]
  )
  const accountChoices = useMemo(
    () => accountOptions(accounts ?? [], [stored?.accountId, stored?.destAccountId], banks),
    [accounts, stored, banks]
  )
  const destChoices = useMemo(() => accountChoices.filter((o) => o.value !== accountId), [accountChoices, accountId])
  // Estorno no cartão abate o gasto: as categorias são as de despesa (um estorno antigo mantém a dele).
  const refund = onCard && kind === 'receita'
  const storedRefund = !!stored && stored.kind === 'receita' && stored.cardId !== null
  const categoryChoices = useMemo(
    () =>
      kind === 'transferencia'
        ? []
        : categoryOptions(categories ?? [], refund ? 'despesa' : kind, stored?.categoryId, refund && storedRefund),
    [categories, kind, stored, refund, storedRefund]
  )

  function changeKind(next: TxKind): void {
    edit(setKind, 'categoria', 'destino', 'parcelas', 'cartao', 'fatura')(next)
    // Categoria de despesa não serve para receita (e transferência não tem categoria).
    if (next !== kind) setCategoryId(null)
    if (next !== 'transferencia') setDestId(null)
    // Transferência sai sempre de uma conta: do cartão, volta para a última conta.
    if (next === 'transferencia' && onCard) {
      const account = defaultAccount()
      setWhere(account === null ? null : `conta:${account}`)
    }
    if (next !== 'despesa') setCount('1')
    setInvoiceMonth(null)
  }

  function changeWhere(value: string): void {
    edit(setWhere, 'conta', 'cartao', 'destino', 'fatura', 'parcelas')(value)
    const p = parseWhere(value)
    if (p?.accountId !== null && p?.accountId === destId) setDestId(null)
    setInvoiceMonth(null)
    if (p?.cardId == null) setCount('1')
    // Receita que passa da conta para o cartão (ou volta): a categoria muda de tipo (estorno leva a de despesa).
    if (kind === 'receita' && (p?.cardId != null) !== onCard) setCategoryId(null)
  }

  function build(): TransactionInput {
    const transfer = kind === 'transferencia'
    return {
      kind,
      status: onCard ? 'pago' : status,
      date,
      amountCents: cents ?? 0,
      accountId: onCard ? null : (accountId ?? 0),
      cardId: onCard ? cardId : null,
      destAccountId: transfer ? destId : null,
      categoryId: transfer ? null : categoryId,
      description: description.trim(),
      notes,
      tags,
      ...(onCard && invoiceMonth !== null ? { invoiceMonth } : {}),
      ...(showInstallments && n > 1 ? { installments: n } : {}),
      // Transferência não tem pessoa; nas outras vai sempre (null = meu), para a edição tirar a pessoa também.
      // Sem pessoas cadastradas (ou a lista ainda chegando) o campo nem aparece, e não vai nada.
      ...(transfer || people.length === 0 ? {} : { personId: people.some((p) => p.id === personId) ? personId : null })
    }
  }

  /**
   * Parcela com outras depois dela (contadas, ou ainda contando: o diálogo espera) e algo que "esta e as
   * próximas" também mudaria e que se nota numa parcela (valor, descrição, categoria).
   */
  function asksScope(input: TransactionInput): boolean {
    if (!stored?.installment || stored.installment.number >= stored.installment.count) return false
    if (following !== null && following.length <= 1) return false
    return (
      input.amountCents !== stored.amountCents ||
      input.description !== stored.description.trim() ||
      input.categoryId !== stored.categoryId ||
      (input.personId ?? null) !== (stored.personId ?? null)
    )
  }

  async function save(next: 'close' | 'again'): Promise<void> {
    if (saving || !accounts || !categories) return
    const input = build()
    const local = validateTransaction(input, { accounts, categories, cards: cards ?? [], stored })
    if (showInstallments && Number.isNaN(n) && !local.includes('parcelas')) local.push('parcelas')
    if (local.length > 0) return showErrors(local)
    if (asksScope(input)) return setAsking({ input, next })
    await commit(input, 'so-esta', next)
  }

  /** "Lançamento salvo e repetido todo mês"; se a recorrência falha, o lançamento fica e o aviso oferece de novo. */
  async function repeatFrom(txId: number, isAuto: boolean): Promise<void> {
    const result = await callApi(() => grao.recurrences.fromTransaction(txId, isAuto))
    if (result.ok) {
      await invalidateAll()
      toast.show('Lançamento salvo e repetido todo mês')
      return
    }
    toast.show('Lançamento salvo, mas não deu para repetir todo mês', {
      label: 'Tentar de novo',
      run() {
        void (async () => {
          const again = await callApi(() => grao.recurrences.fromTransaction(txId, isAuto))
          await invalidateAll()
          toast.show(again.ok ? 'Agora repete todo mês' : again.error)
        })()
      }
    })
  }

  async function commit(input: TransactionInput, scope: Scope, next: 'close' | 'again'): Promise<void> {
    setAsking(null)
    setSaving(true)
    try {
      const result: Result<Transaction | Transaction[]> = await callApi<Transaction | Transaction[]>(() =>
        !stored
          ? grao.transactions.create(input)
          : scope === 'esta-e-proximas'
            ? grao.transactions.updateGroup(stored.id, input)
            : grao.transactions.update(stored.id, input)
      )
      if (result.ok) {
        const p = parseWhere(where)
        if (!stored && p && where) {
          // Preferências (não aposentam o "Desfazer" vivo): o último "Onde" e, se for conta, a última conta.
          const remember = (key: 'ultimoOnde' | 'ultimaConta', value: string) => {
            queryClient.setQueryData(key === 'ultimoOnde' ? keys.ultimoOnde : keys.ultimaConta, value)
            void callApi(
              async () => {
                await grao.settings.set(key, value)
                return { ok: true, value: undefined }
              },
              { keepUndo: true }
            )
          }
          remember('ultimoOnde', where)
          if (p.accountId !== null) remember('ultimaConta', String(p.accountId))
        }
        await invalidateAll()
        const saved = result.value
        if (!stored && repeat && showRepeat && !Array.isArray(saved)) {
          await repeatFrom(saved.id, onCard || auto)
        } else if (Array.isArray(saved) && saved.length > 1) {
          toast.show(`${saved.length} parcelas atualizadas`)
        } else {
          toast.show(stored ? 'Lançamento atualizado' : 'Lançamento salvo')
        }
        onSaved(next, { kind: input.kind, accountId: input.accountId, cardId: input.cardId, date: input.date })
        return
      }
      const known = (result.codes ?? []).filter((code): code is TxError => code in FIELD_MESSAGES)
      if (known.length > 0) {
        showErrors(known)
      } else if (stored && isGone(result)) {
        await invalidateAll()
        toast.show(GONE_MESSAGE)
        onGone?.()
      } else {
        toast.show(result.error)
      }
    } finally {
      setSaving(false)
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    void save('close')
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    if (event.key !== 'Enter' || event.altKey || event.shiftKey) return
    const target = event.target as HTMLElement
    if (event.ctrlKey || event.metaKey) {
      // Ctrl+Enter de qualquer campo: salva e abre outro em branco.
      event.preventDefault()
      void save(stored ? 'close' : 'again')
      return
    }
    // Enter salva também a partir dos seletores e das fichas (que não enviam o formulário sozinhos).
    if (target.tagName === 'TEXTAREA' || target.closest('[role="listbox"], [role="combobox"]')) return
    if (target.tagName === 'BUTTON' && target.getAttribute('type') !== 'submit' && !target.matches('[role="radio"]')) return
    if (target.tagName === 'INPUT') return // o envio implícito do formulário já cuida
    event.preventDefault()
    void save('close')
  }

  // Pagamento de fatura: não se edita por aqui (exclui e paga de novo). As telas nem oferecem.
  if (stored && isPayment(stored)) {
    return (
      <div className={styles.noAccounts}>
        <h3>{PAYMENT_EDIT}</h3>
        <Button variant="secondary" onClick={onCancel}>
          Fechar
        </Button>
      </div>
    )
  }

  if (accounts && cards && active.length === 0 && activeCards.length === 0 && !stored) {
    return (
      <div className={styles.noAccounts}>
        <Art name="vazios/sem-contas" size={132} fallbackIcon={Wallet} label="" />
        <h3>Crie uma conta primeiro</h3>
        <p>Todo lançamento sai de uma conta ou entra nela: corrente, poupança, dinheiro na carteira.</p>
        <Button
          variant="primary"
          icon={Wallet}
          onClick={() => {
            onCancel()
            go('contas')
          }}
        >
          Ir para Contas
        </Button>
      </div>
    )
  }

  const error = (field: TxError) =>
    errors[field] ? (
      <p id={`${id}-${field}-erro`} className={styles.error} role="alert" data-field-error>
        {errors[field]}
      </p>
    ) : null
  const describedBy = (field: TxError) => (errors[field] ? `${id}-${field}-erro` : undefined)
  const whereError = errors.cartao ? 'cartao' : 'conta'

  return (
    <>
      <form ref={formRef} id={ids.form} className={styles.form} onSubmit={submit} onKeyDown={onKeyDown} noValidate>
        {!lockedInstallment && (
          <div className={styles.kind}>
            <Segmented options={KINDS} value={kind} onChange={(v) => changeKind(v as TxKind)} label="Tipo de lançamento" />
          </div>
        )}

        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.amount}>
            {n > 1 ? 'Valor total' : lockedInstallment ? 'Valor da parcela' : 'Valor'}
          </label>
          <MoneyInput
            id={ids.amount}
            valueCents={cents}
            onChange={(value, state) => {
              edit(setCents, 'valor', 'parcelas')(value)
              setAmountState(state)
            }}
            autoFocus
          />
          {error('valor')}
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.description}>
            Descrição
          </label>
          <input
            id={ids.description}
            className={styles.text}
            type="text"
            autoComplete="off"
            placeholder={kind === 'transferencia' ? 'Ex.: Guardar para a reserva' : kind === 'receita' ? 'Ex.: Salário' : 'Ex.: Mercado da semana'}
            value={description}
            aria-invalid={errors.descricao ? true : undefined}
            aria-describedby={describedBy('descricao')}
            onChange={(event) => edit(setDescription, 'descricao')(event.target.value)}
          />
          {error('descricao')}
        </div>

        {lockedInstallment ? (
          <LockedCard card={card} n={lockedInstallment}>
            {card && (
              <InvoiceLine
                card={card}
                kind={kind}
                date={date}
                chosen={null}
                onChoose={() => {}}
                stored={stored}
                changed={storedChanged}
                locked
              />
            )}
            {error('parcelas')}
            {error('cartao')}
          </LockedCard>
        ) : (
          <WhereField
            labelId={ids.account}
            kind={kind}
            options={whereChoices}
            value={where}
            onChange={changeWhere}
            invalid={!!errors.conta || !!errors.cartao}
            describedBy={describedBy(whereError)}
            onGoCards={() => {
              onCancel()
              go('cartoes')
            }}
          >
            {error(whereError)}
            {card && (
              <InvoiceLine
                card={card}
                kind={kind}
                date={date}
                chosen={invoiceMonth}
                onChoose={(month) => edit(setInvoiceMonth, 'fatura')(month)}
                stored={stored}
                changed={storedChanged}
                locked={false}
                errorId={describedBy('fatura')}
              >
                {error('fatura')}
              </InvoiceLine>
            )}
            {!card && error('fatura')}
            {!showInstallments && error('parcelas')}
          </WhereField>
        )}

        {showInstallments && (
          <InstallmentsField
            id={ids.installments}
            value={count}
            onChange={edit(setCount, 'parcelas')}
            totalCents={cents}
            lastInvoice={lastInvoice}
            invalid={!!errors.parcelas}
            errorId={describedBy('parcelas')}
          >
            {error('parcelas')}
          </InstallmentsField>
        )}

        {kind === 'transferencia' ? (
          <div className={styles.field}>
            <span className={styles.label} id={ids.dest}>
              Para a conta
            </span>
            <Picker
              labelledBy={ids.dest}
              options={destChoices}
              value={destId}
              onChange={(v: number) => edit(setDestId, 'destino')(v)}
              placeholder="Escolha a conta de destino"
              invalid={!!errors.destino}
              describedBy={describedBy('destino')}
              empty="Crie outra conta para transferir"
            />
            {error('destino')}
          </div>
        ) : (
          <div className={styles.field}>
            <span className={styles.label} id={ids.category}>
              Categoria
            </span>
            <Picker
              labelledBy={ids.category}
              options={categoryChoices}
              value={categoryId}
              onChange={(v: number) => edit(setCategoryId, 'categoria')(v)}
              placeholder="Escolha a categoria"
              searchable
              searchPlaceholder="Buscar categoria"
              invalid={!!errors.categoria}
              describedBy={describedBy('categoria')}
            />
            {error('categoria')}
            {refund && <p className={styles.hint}>O estorno abate o gasto da categoria escolhida.</p>}
          </div>
        )}

        {kind !== 'transferencia' && people.length > 0 && (
          <PersonField
            people={people}
            value={personId}
            onChange={edit(setPersonId)}
            payment={kind === 'receita' && !onCard}
          />
        )}

        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.date}>
            Data
          </label>
          <DateField
            id={ids.date}
            value={date}
            onChange={(value) => {
              edit(setDate, 'data', 'fatura')(value)
              setInvoiceMonth(null)
            }}
            invalid={!!errors.data}
            describedBy={describedBy('data')}
          />
          {error('data')}
        </div>

        {!onCard && (
          <div className={styles.field}>
            <span className={styles.label}>Situação</span>
            <div className={styles.status}>
              <Segmented options={STATUSES} value={status} onChange={(v) => edit(setStatus)(v as TxStatus)} label="Situação" />
              <span className={styles.statusHint}>{status === 'pago' ? 'Entra no saldo' : 'Ainda não mexe no saldo'}</span>
            </div>
          </div>
        )}

        {showRepeat && (
          <RepeatField on={repeat} onToggle={edit(setRepeat)} onCard={onCard} auto={auto} onAuto={edit(setAuto)} date={date} />
        )}

        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.tags}>
            Etiquetas
          </label>
          <TagsInput id={ids.tags} value={tags} onChange={edit(setTags)} known={knownTags} />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.notes}>
            Observação
          </label>
          <textarea
            id={ids.notes}
            className={`${styles.text} ${styles.notes}`}
            rows={2}
            maxLength={NOTES_MAX}
            placeholder="Opcional"
            value={notes}
            onChange={(event) => edit(setNotes)(event.target.value)}
          />
        </div>

        {loadFailed && (
          <p className={styles.loadError} role="alert">
            {basicsFailed ? 'Não foi possível carregar as contas e categorias.' : 'Não foi possível carregar os cartões.'}
            <button
              type="button"
              onClick={() => {
                if (accountsQuery.isError) void accountsQuery.refetch()
                if (cardsQuery.isError) void cardsQuery.refetch()
                if (categoriesQuery.isError) void categoriesQuery.refetch()
              }}
            >
              Tentar de novo
            </button>
          </p>
        )}

        <DialogFooter>
          <div className={styles.footer}>
            <p className={styles.keys}>
              <span>
                <kbd>Enter</kbd> salva
              </span>
              {!stored && (
                <span>
                  <kbd>Ctrl</kbd> <kbd>Enter</kbd> salva e abre outro
                </span>
              )}
            </p>
            <div className={styles.actions}>
              <Button variant="ghost" onClick={onCancel}>
                Cancelar
              </Button>
              <Button variant="primary" type="submit" form={ids.form} disabled={saving || !accounts || !categories || (onCard && !cards)}>
                {stored ? 'Salvar' : 'Lançar'}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </form>

      <Modal
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={lockedInstallment ? `Salvar a parcela ${lockedInstallment.number}/${lockedInstallment.count}` : 'Salvar'}
      >
        {asking && stored && (
          <ScopeChoice
            tx={stored}
            input={asking.input}
            following={following}
            onChoose={(scope) => void commit(asking.input, scope, asking.next)}
            onCancel={() => setAsking(null)}
          />
        )}
      </Modal>
    </>
  )
}
