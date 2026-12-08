import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { todayLocal, type ISODate } from '@shared/dates'
import type { Transaction, TransactionInput, TxKind, TxStatus } from '@shared/types'
import { NOTES_MAX } from '@shared/limits'
import { validateTransaction, type TxError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { useNav } from '../../nav'
import { invalidateAll, keys, queryClient, useAccounts, useCategories } from '../../queries'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { useToast } from '../../ui/Toast'
import { DateField } from './DateField'
import { accountOptions, CARD_EDIT_SOON, categoryOptions, isCardRow } from './options'
import { GONE_MESSAGE, isGone } from './stale'
import { TagsInput } from './TagsInput'
import styles from './TransactionForm.module.css'


const FIELD_MESSAGES: Record<TxError, string> = {
  valor: 'Informe um valor',
  data: 'Data inválida',
  conta: 'Escolha uma conta',
  destino: 'Escolha a conta de destino (diferente da origem)',
  categoria: 'Escolha uma categoria',
  descricao: 'Descrição com até 140 caracteres',
  cartao: 'Escolha um cartão',
  fatura: 'Escolha a fatura anterior, a da regra ou a seguinte',
  parcelas: 'Parcelas de 1 a 24, só em compra no cartão'
}
/** Texto no campo de valor que não se lê como valor (diferente de campo vazio). */
const UNREADABLE = 'Valor inválido'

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
export type Carry = Pick<TransactionInput, 'kind' | 'accountId' | 'date'>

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
  const accounts = accountsQuery.data
  const categories = categoriesQuery.data
  const loadFailed = (!accounts && accountsQuery.isError) || (!categories && categoriesQuery.isError)
  const { data: knownTags = [] } = useQuery({ queryKey: keys.tags, queryFn: () => grao.tags.list() })
  const { data: lastAccount, isFetched: lastAccountFetched } = useQuery({
    queryKey: keys.ultimaConta,
    queryFn: () => grao.settings.get('ultimaConta'),
    enabled: !stored
  })

  const start = stored ?? preset ?? {}
  const id = useId()
  const ids = {
    amount: `${id}-valor`,
    description: `${id}-descricao`,
    date: `${id}-data`,
    account: `${id}-conta`,
    dest: `${id}-destino`,
    category: `${id}-categoria`,
    tags: `${id}-etiquetas`,
    notes: `${id}-obs`,
    form: `${id}-form`
  }

  const [kind, setKind] = useState<TxKind>(start.kind ?? 'despesa')
  const [cents, setCents] = useState<number | null>(start.amountCents ?? null)
  const [amountState, setAmountState] = useState<MoneyState>(start.amountCents ? 'ok' : 'vazio')
  const [description, setDescription] = useState(start.description ?? '')
  const [date, setDate] = useState<ISODate>(start.date ?? todayLocal())
  const [accountId, setAccountId] = useState<number | null>(start.accountId ?? null)
  const [destId, setDestId] = useState<number | null>(start.destAccountId ?? null)
  const [categoryId, setCategoryId] = useState<number | null>(start.categoryId ?? null)
  const [status, setStatus] = useState<TxStatus>(start.status ?? 'pago')
  const [tags, setTags] = useState<string[]>(start.tags ?? [])
  const [notes, setNotes] = useState(start.notes ?? '')
  const [errors, setErrors] = useState<Partial<Record<TxError, string>>>({})
  const [saving, setSaving] = useState(false)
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

  const active = useMemo(() => accounts?.filter((a) => !a.archived) ?? [], [accounts])

  // Lançamento novo (duplicado ou preenchido por outra tela) não nasce em conta ou categoria
  // arquivada: o campo volta a vazio e a pessoa escolhe uma ativa. A edição mantém o que tinha.
  useEffect(() => {
    if (stored || !accounts) return
    const usable = (id: number | null) => id === null || accounts.some((a) => a.id === id && !a.archived)
    if (!usable(accountId)) setAccountId(null)
    if (!usable(destId)) setDestId(null)
    // Só quando as contas chegam: depois disso as escolhas vêm do seletor, que só oferece ativas.
  }, [stored, accounts])
  useEffect(() => {
    if (stored || !categories || categoryId === null) return
    if (!categories.some((c) => c.id === categoryId && !c.archived)) setCategoryId(null)
  }, [stored, categories])

  // Conta padrão de um lançamento novo: a última usada, se ainda ativa; senão a primeira.
  useEffect(() => {
    if (stored || accountId !== null || !accounts || !lastAccountFetched) return
    const last = Number(lastAccount)
    const pick = active.find((a) => a.id === last) ?? active[0]
    if (pick) setAccountId(pick.id)
  }, [stored, accountId, accounts, active, lastAccount, lastAccountFetched])

  const keepAccounts = [stored?.accountId, stored?.destAccountId]
  const accountChoices = useMemo(() => accountOptions(accounts ?? [], keepAccounts), [accounts, stored])
  const destChoices = useMemo(() => accountChoices.filter((o) => o.value !== accountId), [accountChoices, accountId])
  const categoryChoices = useMemo(
    () => (kind === 'transferencia' ? [] : categoryOptions(categories ?? [], kind, stored?.categoryId)),
    [categories, kind, stored]
  )

  function changeKind(next: TxKind): void {
    edit(setKind, 'categoria', 'destino')(next)
    // Categoria de despesa não serve para receita (e transferência não tem categoria).
    if (next !== kind) setCategoryId(null)
    if (next !== 'transferencia') setDestId(null)
  }

  async function save(next: 'close' | 'again'): Promise<void> {
    if (saving || !accounts || !categories) return
    const input: TransactionInput = {
      kind,
      status,
      date,
      amountCents: cents ?? 0,
      accountId: accountId ?? 0,
      cardId: null,
      destAccountId: kind === 'transferencia' ? destId : null,
      categoryId: kind === 'transferencia' ? null : categoryId,
      description: description.trim(),
      notes,
      tags
    }
    const local = validateTransaction(input, { accounts, categories, cards: [], stored })
    if (local.length > 0) {
      const messages: Partial<Record<TxError, string>> = Object.fromEntries(local.map((code) => [code, FIELD_MESSAGES[code]]))
      if (messages.valor && amountState === 'invalido') messages.valor = UNREADABLE
      setErrors(messages)
      return
    }

    setSaving(true)
    try {
      const result = await callApi(() => (stored ? grao.transactions.update(stored.id, input) : grao.transactions.create(input)))
      if (result.ok) {
        queryClient.setQueryData(keys.ultimaConta, String(input.accountId))
        void callApi(async () => {
          await grao.settings.set('ultimaConta', String(input.accountId))
          return { ok: true, value: undefined }
        })
        await invalidateAll()
        toast.show(stored ? 'Lançamento atualizado' : 'Lançamento salvo')
        onSaved(next, { kind: input.kind, accountId: input.accountId, date: input.date })
        return
      }
      const known = (result.codes ?? []).filter((code): code is TxError => code in FIELD_MESSAGES)
      if (known.length > 0) {
        setErrors(Object.fromEntries(known.map((code) => [code, FIELD_MESSAGES[code]])))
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

  // Último recurso: o formulário ainda trata toda linha como de conta; salvar uma linha do cartão a tiraria
  // da fatura. As telas não oferecem editar essas linhas (a Tarefa 12 ensina o formulário).
  if (stored && isCardRow(stored)) {
    return (
      <div className={styles.noAccounts}>
        <h3>{CARD_EDIT_SOON}</h3>
        <p>Por enquanto, exclua a compra e lance de novo, ou mova-a de fatura na tela do cartão.</p>
        <Button variant="secondary" onClick={onCancel}>
          Fechar
        </Button>
      </div>
    )
  }

  if (accounts && active.length === 0 && !stored) {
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
      <p id={`${id}-${field}-erro`} className={styles.error} role="alert">
        {errors[field]}
      </p>
    ) : null
  const describedBy = (field: TxError) => (errors[field] ? `${id}-${field}-erro` : undefined)

  return (
    <form id={ids.form} className={styles.form} onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <div className={styles.kind}>
        <Segmented options={KINDS} value={kind} onChange={(v) => changeKind(v as TxKind)} label="Tipo de lançamento" />
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.amount}>
          Valor
        </label>
        <MoneyInput
          id={ids.amount}
          valueCents={cents}
          onChange={(value, state) => {
            edit(setCents, 'valor')(value)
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

      <div className={styles.field}>
        <span className={styles.label} id={ids.account}>
          {kind === 'transferencia' ? 'De qual conta' : 'Conta'}
        </span>
        <Picker
          labelledBy={ids.account}
          options={accountChoices}
          value={accountId}
          onChange={(v) => {
            edit(setAccountId, 'conta', 'destino')(v)
            if (v === destId) setDestId(null)
          }}
          placeholder="Escolha a conta"
          invalid={!!errors.conta}
          describedBy={describedBy('conta')}
        />
        {error('conta')}
      </div>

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
        </div>
      )}

      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.date}>
          Data
        </label>
        <DateField id={ids.date} value={date} onChange={edit(setDate, 'data')} invalid={!!errors.data} describedBy={describedBy('data')} />
        {error('data')}
      </div>

      <div className={styles.field}>
        <span className={styles.label}>Situação</span>
        <div className={styles.status}>
          <Segmented options={STATUSES} value={status} onChange={(v) => edit(setStatus)(v as TxStatus)} label="Situação" />
          <span className={styles.statusHint}>{status === 'pago' ? 'Entra no saldo' : 'Ainda não mexe no saldo'}</span>
        </div>
      </div>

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
          Não foi possível carregar as contas e categorias.
          <button
            type="button"
            onClick={() => {
              if (accountsQuery.isError) void accountsQuery.refetch()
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
            <Button variant="primary" type="submit" form={ids.form} disabled={saving || !accounts || !categories}>
              {stored ? 'Salvar' : 'Lançar'}
            </Button>
          </div>
        </div>
      </DialogFooter>
    </form>
  )
}
