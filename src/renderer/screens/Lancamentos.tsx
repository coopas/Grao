import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus, ReceiptText, Search, SearchX, X } from 'lucide-react'
import { addMonths, localDate, periodRange, todayLocal, type ISODate } from '@shared/dates'
import { SEARCH_MAX } from '@shared/limits'
import { formatBRL } from '@shared/money'
import type { Result } from '@shared/api'
import type { InvoiceView, Transaction, TransactionInput, TxFilter, TxKind, TxStatus } from '@shared/types'
import { callApi, grao } from '../api'
import { invoiceRole } from '../features/invoice/invoiceText'
import { ScopeConfirm, type Scope } from '../features/invoice/ScopeConfirm'
import { openQuickEntry, openTransactionEditor } from '../features/transaction-form/QuickEntry'
import {
  accountOptions, ACCOUNTS_GROUP, archivedCategoryOptions, cardOption, CARDS_GROUP, categoryOptions, parseWhere
} from '../features/transaction-form/options'
import { GONE_MESSAGE, isGone } from '../features/transaction-form/stale'
import { dayLabel, groupByDay, monthLabel, rangeLabel } from '../features/transaction-list/days'
import { clearListPreset, listPreset, onListPreset } from '../features/transaction-list/preset'
import { MarkPaid, type Payment } from '../features/transaction-list/MarkPaid'
import { TransactionRow, type RowActions } from '../features/transaction-list/TransactionRow'
import { useTerms } from '../features/recurrence-form/useTerms'
import { invalidateAll, keys, useAccounts, useCards, useCategories, useDaySums, usePeople, useTransactions, useTransactionsRefreshing } from '../queries'
import { EmptyState } from '../ui/EmptyState'
import { useNarrow } from '../ui/narrow'
import { Modal } from '../ui/Modal'
import { Picker, type PickerOption } from '../ui/Picker'
import { useToast } from '../ui/Toast'
import { useToday } from '../today'
import { go } from '../nav'
import { markedPaidText, markPaidLabel } from '../features/transaction-list/paidWords'
import { ScreenHeader } from './ScreenHeader'
import styles from './Lancamentos.module.css'
import { useAvailableBanks } from '../features/banks/useBanks'

const SEARCH_DELAY_MS = 250
const ARCHIVED_GROUP = 'Arquivadas'

interface Filters {
  accountId?: number
  cardId?: number
  categoryId?: number
  kind?: TxKind
  status?: TxStatus
  tag?: string
  personId?: number
}

const KIND_OPTIONS: PickerOption<TxKind>[] = [
  { value: 'despesa', label: 'Despesas' },
  { value: 'receita', label: 'Receitas' },
  { value: 'transferencia', label: 'Transferências' }
]
const STATUS_OPTIONS: PickerOption<TxStatus>[] = [
  { value: 'pago', label: 'Pagos' },
  { value: 'pendente', label: 'Pendentes' }
]

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}

const toInput = ({ id: _id, ...rest }: Transaction): TransactionInput => rest

/**
 * "Duplicar": um lançamento novo com o que a linha tem, na data de hoje. Do cartão, sai uma compra à vista
 * no mesmo cartão (a fatura é refeita pela data; de uma parcela, só o valor dela, nunca o grupo).
 */
const duplicateOf = (tx: Transaction, date: string): Partial<TransactionInput> => ({
  kind: tx.kind, status: tx.status, date, amountCents: tx.amountCents, accountId: tx.accountId, cardId: tx.cardId,
  destAccountId: tx.destAccountId, categoryId: tx.categoryId, description: tx.description, notes: tx.notes, tags: tx.tags,
  personId: tx.personId ?? null
})

type Confirm = { tx: Transaction; closed: boolean }

/** Estável (fora do componente): o resultado só muda quando as faturas mudam. */
const invoiceData = (results: { data?: InvoiceView[] }[]) => results.map((r) => r.data)

const TOAST_TEXT_MAX = 40
/** Descrição curta para caber numa linha do aviso. */
const clamp = (text: string) => (text.length > TOAST_TEXT_MAX ? `${text.slice(0, TOAST_TEXT_MAX - 1).trimEnd()}…` : text)

/** Primeiro ancestral com rolagem: a raiz do observador que carrega a próxima página. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p)
    if (overflowY === 'auto' || overflowY === 'scroll') return p
  }
  return null
}

export function Lancamentos() {
  const toast = useToast()
  const narrow = useNarrow()
  // Como abrir o lançamento rápido de qualquer tela: o atalho no PC, o botão do meio da barra no celular.
  const anywhere = narrow ? 'o + no meio da barra abre o lançamento rápido de qualquer tela' : 'Ctrl+N abre o lançamento rápido de qualquer tela'
  const { data: accounts } = useAccounts()
  const { data: categories } = useCategories()
  const { data: cards } = useCards()
  // Faturas de cada cartão: o nome curto na linha ("fatura de jan") e se a fatura já fechou.
  const invoiceLists = useQueries({
    queries: (cards ?? []).map((c) => ({
      queryKey: keys.invoices(c.id),
      queryFn: async () => {
        const result = await grao.cards.invoices(c.id)
        if (!result.ok) throw new Error(result.error)
        return result.value
      }
    })),
    combine: invoiceData
  })
  const { data: tags = [] } = useQuery({ queryKey: keys.tags, queryFn: () => grao.tags.list() })
  const anyTx = useQuery({ queryKey: ['transactions', 'any'], queryFn: () => grao.transactions.list({ limit: 1 }) })

  // Vindo de outra tela (barra do Início), abre no mês e nos filtros dela.
  const [month, setMonth] = useState<ISODate>(() => periodRange('mes', listPreset()?.month ?? todayLocal()).from)
  const [filters, setFilters] = useState<Filters>(() => ({ ...listPreset()?.filters }))
  // Pedaço do mês vindo de uma barra do Início em Dia ou Semana; sem ele, o mês inteiro.
  const [range, setRange] = useState<{ from: ISODate; to: ISODate } | null>(() => listPreset()?.range ?? null)
  useEffect(clearListPreset, [])
  const [searchText, setSearchText] = useState('')
  // Já na tela, um preset novo (conta clicada no menu) troca mês, filtros e período.
  useEffect(
    () =>
      onListPreset((preset) => {
        setMonth(periodRange('mes', preset.month).from)
        setFilters({ ...preset.filters })
        setRange(preset.range ?? null)
        setSearchText('')
        clearListPreset()
      }),
    []
  )

  // O dia virou: quem olhava o mês corrente passa para o novo mês corrente.
  const today = useToday()
  const shownToday = useRef(today)
  useEffect(() => {
    const before = periodRange('mes', shownToday.current).from
    shownToday.current = today
    const now = periodRange('mes', today).from
    if (now !== before) setMonth((m) => (m === before ? now : m))
  }, [today])
  const search = useDebounced(searchText.trim(), SEARCH_DELAY_MS)

  const shown = range ?? periodRange('mes', month)
  const filter: Omit<TxFilter, 'limit' | 'offset'> = { from: shown.from, to: shown.to, ...filters, ...(search ? { search } : {}) }
  const list = useTransactions(filter)
  const { rows, total, hasNextPage, isFetching, isFetchingNextPage, fetchNextPage } = list
  const refreshing = useTransactionsRefreshing()

  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const { data: people = [] } = usePeople()
  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people])
  const cardMap = useMemo(() => new Map((cards ?? []).map((c) => [c.id, c])), [cards])
  // Cobrança de conta fixa com fim: "2 de 3" na linha.
  const terms = useTerms()
  const invoiceMap = useMemo(() => {
    const map = new Map<number, InvoiceView>()
    for (const list of invoiceLists) for (const v of list ?? []) map.set(v.id, v)
    return map
  }, [invoiceLists])
  const groups = useMemo(() => groupByDay(rows), [rows])
  // O total de cada dia: sem filtro (só o período), o da API, mesmo com o dia cortado entre duas páginas. Com um
  // filtro que a API não soma, o dos lançamentos do dia, só quando o dia chegou inteiro (o último dia carregado,
  // com mais páginas por vir, pode estar cortado: fica sem total).
  const plainList = Object.keys(filter).every((k) => k === 'from' || k === 'to')
  const { data: apiDays } = useDaySums(shown.from, shown.to, plainList)
  const apiDayMap = useMemo(() => new Map((apiDays ?? []).map((d) => [d.date, d])), [apiDays])
  const dayTotal = (group: (typeof groups)[number], index: number): number | null => {
    if (plainList) {
      const d = apiDayMap.get(group.date)
      return d && d.count > 0 ? d.receivedCents - d.spentCents : null
    }
    const whole = index < groups.length - 1 || !hasNextPage
    return whole && group.counted ? group.netCents : null
  }

  // Próxima página ao chegar perto do fim.
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    // Nada enquanto qualquer busca da lista estiver em andamento (inclusive a releitura depois
    // de uma gravação): pedir a próxima página no meio dela juntaria páginas de momentos diferentes.
    if (!el || !hasNextPage || isFetching || refreshing || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void fetchNextPage({ cancelRefetch: false })
      },
      { root: scrollParent(el), rootMargin: '0px 0px 900px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasNextPage, isFetching, refreshing, fetchNextPage, rows.length])

  // Ações por linha: estáveis entre renders, para as linhas memorizadas não redesenharem.
  const busy = useRef(new Set<number>())
  const toastRef = useRef(toast)
  toastRef.current = toast

  const [paying, setPaying] = useState<Transaction | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)

  /** A compra está numa fatura que já fechou (a mais recente ou mais antiga): pede confirmação antes de mexer. */
  const closedRef = useRef<(tx: Transaction) => boolean>(() => false)
  closedRef.current = (tx) => {
    const card = tx.cardId === null ? undefined : cardMap.get(tx.cardId)
    const all = invoiceLists[(cards ?? []).findIndex((c) => c.id === tx.cardId)]
    const inv = all?.find((v) => v.id === tx.invoiceId)
    if (!card || !all || !inv) return false
    const role = invoiceRole(inv, all, card.position.openMonth)
    return role === 'fechada' || role === 'antiga'
  }
  const todayRef = useRef(today)
  todayRef.current = today
  const [payBusy, setPayBusy] = useState(false)

  const failed = useCallback(async (result: Extract<Result<unknown>, { ok: false }>) => {
    if (isGone(result)) {
      await invalidateAll()
      toastRef.current.show(GONE_MESSAGE)
    } else {
      toastRef.current.show(result.error)
    }
  }, [])

  /** Grava o pagamento; "Desfazer" volta a situação, a data e a conta de antes. */
  async function confirmPaid(tx: Transaction, payment: Payment): Promise<void> {
    if (busy.current.has(tx.id)) return
    busy.current.add(tx.id)
    setPayBusy(true)
    try {
      const result = await callApi(() =>
        grao.transactions.update(tx.id, { ...toInput(tx), status: 'pago', date: payment.date, accountId: payment.accountId })
      )
      setPaying(null)
      if (!result.ok) return void (await failed(result))
      toastRef.current.show(markedPaidText(tx.kind), {
        label: 'Desfazer',
        async run() {
          const back = await callApi(() =>
            grao.transactions.update(tx.id, { ...toInput(result.value), status: tx.status, date: tx.date, accountId: tx.accountId })
          )
          if (!back.ok) return void (await failed(back))
          await invalidateAll()
        }
      })
      await invalidateAll()
    } finally {
      busy.current.delete(tx.id)
      setPayBusy(false)
    }
  }

  /** Aviso com "Desfazer" (a vaga única do app); o "Desfazer" relê tudo e diz como ficou. */
  const offerUndo = useCallback(
    (message: string, undo: () => Promise<Result<unknown>>, done: string) =>
      toastRef.current.show(message, {
        label: 'Desfazer',
        async run() {
          const back = await callApi(undo)
          await invalidateAll()
          toastRef.current.show(back.ok ? done : back.error)
        }
      }),
    []
  )

  const removeNow = useCallback(
    async (tx: Transaction, scope: Scope) => {
      if (busy.current.has(tx.id)) return
      busy.current.add(tx.id)
      try {
        if (scope === 'esta-e-proximas') {
          const result = await callApi(() => grao.transactions.removeGroup(tx.id))
          if (!result.ok) return void (await failed(result))
          const rows = result.value
          const what = clamp(tx.description || 'Compra')
          // O "Desfazer" sai antes da releitura: uma gravação feita enquanto a lista relê nunca fica atrás dele.
          offerUndo(
            rows.length === 1 ? `“${what}” foi excluída` : `${rows.length} parcelas de “${what}” excluídas`,
            () => grao.transactions.restoreMany(rows),
            rows.length === 1 ? 'Parcela restaurada' : 'Parcelas restauradas'
          )
          await invalidateAll()
          return
        }
        const result = await callApi(() => grao.transactions.remove(tx.id))
        if (!result.ok) return void (await failed(result))
        const removed = result.value
        offerUndo(
          removed.description ? `“${clamp(removed.description)}” foi excluído` : 'Lançamento excluído',
          () => grao.transactions.restore(removed),
          'Lançamento restaurado'
        )
        await invalidateAll()
      } finally {
        busy.current.delete(tx.id)
      }
    },
    [failed, offerUndo]
  )

  const actions = useMemo<RowActions>(
    () => ({
      edit: (tx) => openTransactionEditor(tx),
      duplicate: (tx) => openQuickEntry(duplicateOf(tx, todayRef.current)),
      remove(tx) {
        // Parcela pergunta "só esta" ou "esta e as próximas"; compra de fatura fechada pede confirmação.
        const closed = closedRef.current(tx)
        if (tx.installment || closed) setConfirm({ tx, closed })
        else void removeNow(tx, 'so-esta')
      },
      // Pede a data e a conta antes de gravar (modal abaixo).
      markPaid: (tx) => setPaying(tx),
      async move(tx, direction) {
        if (busy.current.has(tx.id)) return
        busy.current.add(tx.id)
        try {
          const result = await callApi(() => grao.transactions.move(tx.id, direction))
          if (!result.ok) return void (await failed(result))
          const side = direction === 1 ? 'seguinte' : 'anterior'
          const what = clamp(tx.description || 'Compra')
          offerUndo(
            result.value.length > 1 ? `As parcelas de “${what}” foram para a fatura ${side}` : `“${what}” foi para a fatura ${side}`,
            () => grao.transactions.move(tx.id, direction === 1 ? -1 : 1),
            'Voltou para a fatura de antes'
          )
          await invalidateAll()
        } finally {
          busy.current.delete(tx.id)
        }
      }
    }),
    [failed, offerUndo, removeNow]
  )

  // Opções dos filtros
  // Arquivadas também filtram (lançamentos antigos), num grupo à parte no fim.
  // "Onde": contas e cartões, cada um no seu grupo (sem cartões, só as contas, sem título).
  const banks = useAvailableBanks()
  const whereChoices = useMemo<PickerOption<string>[]>(() => {
    const all = accountOptions(accounts ?? [], (accounts ?? []).map((a) => a.id), banks).map((o) => ({ ...o, value: `conta:${o.value}` }))
    const allCards = cards ?? []
    const accountGroup = allCards.length > 0 ? ACCOUNTS_GROUP : undefined
    return [
      ...all.filter((o) => !o.hint).map((o) => ({ ...o, group: accountGroup })),
      ...allCards.filter((c) => !c.archived).map((c) => ({ ...cardOption(c, undefined, banks), group: CARDS_GROUP })),
      ...all.filter((o) => o.hint).map((o) => ({ ...o, hint: undefined, group: ARCHIVED_GROUP })),
      ...allCards.filter((c) => c.archived).map((c) => ({ ...cardOption(c, undefined, banks), group: ARCHIVED_GROUP }))
    ]
  }, [accounts, cards, banks])
  const categoryChoices = useMemo(() => {
    const all = categories ?? []
    return [
      ...categoryOptions(all, 'despesa'),
      ...categoryOptions(all, 'receita').map((o) => ({ ...o, hint: 'receita' })),
      ...archivedCategoryOptions(all).map((o) => ({ ...o, group: ARCHIVED_GROUP }))
    ]
  }, [categories])
  const tagChoices = useMemo<PickerOption<string>[]>(() => tags.map((t) => ({ value: t, label: t })), [tags])
  const personChoices = useMemo<PickerOption<number>[]>(() => people.map((p) => ({ value: p.id, label: p.name })), [people])

  const setFilter = <K extends keyof Filters>(key: K, value: Filters[K] | undefined) =>
    setFilters((current) => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })

  const pills: { key: string; label: string; clear(): void }[] = []
  if (range) pills.push({ key: 'periodo', label: `Período: ${rangeLabel(range)}`, clear: () => setRange(null) })
  if (filters.accountId !== undefined)
    pills.push({ key: 'conta', label: `Conta: ${accountMap.get(filters.accountId)?.name ?? '—'}`, clear: () => setFilter('accountId', undefined) })
  if (filters.cardId !== undefined)
    pills.push({ key: 'cartao', label: `Cartão: ${cardMap.get(filters.cardId)?.name ?? '—'}`, clear: () => setFilter('cardId', undefined) })
  if (filters.categoryId !== undefined)
    pills.push({
      key: 'categoria',
      label: `Categoria: ${categories?.find((c) => c.id === filters.categoryId)?.name ?? '—'}`,
      clear: () => setFilter('categoryId', undefined)
    })
  if (filters.kind)
    pills.push({ key: 'tipo', label: `Tipo: ${KIND_OPTIONS.find((o) => o.value === filters.kind)!.label}`, clear: () => setFilter('kind', undefined) })
  if (filters.status)
    pills.push({
      key: 'situacao',
      label: `Situação: ${STATUS_OPTIONS.find((o) => o.value === filters.status)!.label}`,
      clear: () => setFilter('status', undefined)
    })
  if (filters.tag) pills.push({ key: 'etiqueta', label: `Etiqueta: ${filters.tag}`, clear: () => setFilter('tag', undefined) })
  if (filters.personId !== undefined)
    pills.push({ key: 'pessoa', label: `Pessoa: ${peopleMap.get(filters.personId) ?? '—'}`, clear: () => setFilter('personId', undefined) })
  if (search) pills.push({ key: 'busca', label: `Busca: “${search}”`, clear: () => setSearchText('') })

  const clearAll = () => {
    setRange(null)
    setFilters({})
    setSearchText('')
  }

  const loaded = list.isSuccess && !list.isPlaceholderData
  const nothingAtAll = anyTx.data?.total === 0
  // Sem nenhuma conta, o convite aponta primeiro para criar uma.
  const noAccounts = accounts?.length === 0
  // Um botão principal só: o vazio que convida a lançar tira o "Lançar" do topo; o que convida a outra coisa
  // (criar uma conta, limpar os filtros) o deixa secundário.
  const emptyFiltered = !nothingAtAll && loaded && total === 0
  const launch: 'primary' | 'secondary' | 'none' =
    nothingAtAll && noAccounts ? 'secondary' : nothingAtAll || (emptyFiltered && pills.length === 0) ? 'none' : emptyFiltered ? 'secondary' : 'primary'
  const monthName = monthLabel(month)
  const shownName = range ? rangeLabel(range) : monthName.toLowerCase()
  const stepMonth = (n: number) => {
    setRange(null)
    setMonth(addMonths(month, n))
  }

  return (
    <>
      <ScreenHeader title="Lançamentos" subtitle="Entradas, saídas e transferências" launch={launch} />

      {nothingAtAll ? (
        <EmptyState
          art="vazios/sem-lancamentos"
          fallbackIcon={ReceiptText}
          title="Nenhum lançamento ainda"
          text={
            noAccounts
              ? `Comece pela sua primeira conta: depois, registre um gasto, uma entrada ou uma transferência; ${anywhere}.`
              : `Registre um gasto, uma entrada ou uma transferência; ${anywhere}.`
          }
          action={noAccounts ? { label: 'Nova conta', icon: Plus, onClick: () => go('contas') } : { label: 'Lançar', icon: Plus, onClick: () => openQuickEntry() }}
        />
      ) : (
        <>
          <div className={styles.toolbar}>
            <div className={styles.month} role="group" aria-label="Período">
              <button type="button" className={styles.monthStep} aria-label="Mês anterior" onClick={() => stepMonth(-1)}>
                <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
              </button>
              <span className={styles.monthName} aria-live="polite">
                {monthName}
              </span>
              <button type="button" className={styles.monthStep} aria-label="Próximo mês" onClick={() => stepMonth(1)}>
                <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
              </button>
            </div>

            <label className={styles.search}>
              <Search size={17} strokeWidth={1.75} aria-hidden />
              <input
                type="search"
                aria-label="Buscar lançamentos"
                placeholder="Buscar na descrição ou observação"
                maxLength={SEARCH_MAX}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                onKeyDown={(event) => event.key === 'Escape' && searchText && (event.stopPropagation(), setSearchText(''))}
              />
              {searchText && (
                <button type="button" className={styles.searchClear} aria-label="Limpar busca" onClick={() => setSearchText('')}>
                  <X size={15} strokeWidth={1.75} aria-hidden />
                </button>
              )}
            </label>
          </div>

          <div className={styles.filters}>
            <Picker
              variant="filter"
              label="Filtrar por conta ou cartão"
              placeholder="Onde"
              options={whereChoices}
              value={filters.cardId !== undefined ? `cartao:${filters.cardId}` : filters.accountId !== undefined ? `conta:${filters.accountId}` : null}
              active={filters.accountId !== undefined || filters.cardId !== undefined}
              onChange={(v) => {
                // Uma conta ou um cartão, nunca os dois.
                const p = parseWhere(v)
                setFilters((current) => {
                  const { accountId: _a, cardId: _c, ...rest } = current
                  return p?.cardId != null ? { ...rest, cardId: p.cardId } : p?.accountId != null ? { ...rest, accountId: p.accountId } : rest
                })
              }}
            />
            <Picker
              variant="filter"
              label="Filtrar por categoria"
              placeholder="Categoria"
              options={categoryChoices}
              value={filters.categoryId ?? null}
              active={filters.categoryId !== undefined}
              searchable
              searchPlaceholder="Buscar categoria"
              onChange={(v) => setFilter('categoryId', v)}
            />
            <Picker
              variant="filter"
              label="Filtrar por tipo"
              placeholder="Tipo"
              options={KIND_OPTIONS}
              value={filters.kind ?? null}
              active={filters.kind !== undefined}
              onChange={(v) => setFilter('kind', v)}
            />
            <Picker
              variant="filter"
              label="Filtrar por situação"
              placeholder="Situação"
              options={STATUS_OPTIONS}
              value={filters.status ?? null}
              active={filters.status !== undefined}
              onChange={(v) => setFilter('status', v)}
            />
            <Picker
              variant="filter"
              label="Filtrar por etiqueta"
              placeholder="Etiqueta"
              options={tagChoices}
              value={filters.tag ?? null}
              active={filters.tag !== undefined}
              searchable={tagChoices.length > 8}
              searchPlaceholder="Buscar etiqueta"
              empty="Nenhuma etiqueta em uso"
              onChange={(v) => setFilter('tag', v)}
            />
            {(people.length > 0 || filters.personId !== undefined) && (
              <Picker
                variant="filter"
                label="Filtrar por pessoa"
                placeholder="Pessoa"
                options={personChoices}
                value={filters.personId ?? null}
                active={filters.personId !== undefined}
                searchable={personChoices.length > 8}
                searchPlaceholder="Buscar pessoa"
                onChange={(v) => setFilter('personId', v)}
              />
            )}
          </div>

          {pills.length > 0 && (
            <div className={styles.pills} aria-label="Filtros ativos">
              {pills.map((pill) => (
                <button key={pill.key} type="button" className={styles.pill} onClick={pill.clear} aria-label={`Remover filtro ${pill.label}`}>
                  {pill.label}
                  <X size={14} strokeWidth={2} aria-hidden />
                </button>
              ))}
              {(pills.length > 1 || (loaded && total === 0)) && (
                <button type="button" className={styles.clearAll} onClick={clearAll}>
                  Limpar filtros
                </button>
              )}
            </div>
          )}

          {list.isError && <p className={styles.notice}>Não foi possível carregar os lançamentos.</p>}

          {loaded && total === 0 && (
            <EmptyState
              art="vazios/busca-vazia"
              fallbackIcon={SearchX}
              title="Nada por aqui"
              text={
                pills.length > 0
                  ? `Nenhum lançamento de ${shownName} combina com esses filtros.`
                  : `Nenhum lançamento em ${shownName}.`
              }
              action={
                pills.length > 0
                  ? { label: 'Limpar filtros', onClick: clearAll }
                  : { label: 'Lançar', icon: Plus, onClick: () => openQuickEntry() }
              }
              variant="band"
            />
          )}

          {total > 0 && (
            <>
              <p className={styles.count}>
                {total === 1 ? '1 lançamento' : `${total.toLocaleString('pt-BR')} lançamentos`}
              </p>
              <div className={styles.days}>
                {groups.map((group, index) => {
                  const net = dayTotal(group, index)
                  return (
                  <section key={group.date} className={styles.day} aria-label={dayLabel(group.date, localDate(today))}>
                    <header className={styles.dayHeader}>
                      <h2>{dayLabel(group.date, localDate(today))}</h2>
                      {net !== null && <span data-sign={Math.sign(net)}>{formatBRL(net, { sign: true })}</span>}
                    </header>
                    <ul className={styles.rows}>
                      {group.rows.map((tx) => (
                        <TransactionRow
                          key={tx.id}
                          tx={tx}
                          accounts={accountMap}
                          categories={categories ?? []}
                          actions={actions}
                          cards={cardMap}
                          invoices={invoiceMap}
                          terms={terms}
                          people={peopleMap}
                        />
                      ))}
                    </ul>
                  </section>
                  )
                })}
              </div>
              <div ref={sentinel} className={styles.more} aria-hidden={!isFetchingNextPage}>
                {isFetchingNextPage ? 'Carregando mais…' : hasNextPage ? '' : rows.length > 20 ? 'Fim da lista' : ''}
              </div>
            </>
          )}
        </>
      )}

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.tx.installment ? `Excluir a parcela ${confirm.tx.installment.number}/${confirm.tx.installment.count}?` : 'Excluir compra?'}
      >
        {confirm && (
          <ScopeConfirm
            tx={confirm.tx}
            closed={confirm.closed}
            onCancel={() => setConfirm(null)}
            onRemove={(scope) => {
              setConfirm(null)
              void removeNow(confirm.tx, scope)
            }}
          />
        )}
      </Modal>

      <Modal open={paying !== null} onClose={() => !payBusy && setPaying(null)} title={markPaidLabel(paying?.kind ?? 'despesa')}>
        {paying && (
          <MarkPaid
            tx={paying}
            accounts={accounts ?? []}
            busy={payBusy}
            onConfirm={(payment) => void confirmPaid(paying, payment)}
            onCancel={() => setPaying(null)}
          />
        )}
      </Modal>
    </>
  )
}
