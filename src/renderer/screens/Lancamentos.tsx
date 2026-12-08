import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, ReceiptText, Search, SearchX, X } from 'lucide-react'
import { addMonths, localDate, periodRange, todayLocal, type ISODate } from '@shared/dates'
import { SEARCH_MAX } from '@shared/limits'
import { formatBRL } from '@shared/money'
import type { Result } from '@shared/api'
import type { Transaction, TransactionInput, TxFilter, TxKind, TxStatus } from '@shared/types'
import { callApi, grao } from '../api'
import { openQuickEntry, openTransactionEditor } from '../features/transaction-form/QuickEntry'
import { accountOptions, archivedCategoryOptions, categoryOptions } from '../features/transaction-form/options'
import { GONE_MESSAGE, isGone } from '../features/transaction-form/stale'
import { dayLabel, groupByDay, monthLabel, rangeLabel } from '../features/transaction-list/days'
import { clearListPreset, listPreset, onListPreset } from '../features/transaction-list/preset'
import { MarkPaid, type Payment } from '../features/transaction-list/MarkPaid'
import { TransactionRow, type RowActions } from '../features/transaction-list/TransactionRow'
import { invalidateAll, keys, useAccounts, useCategories, useTransactions, useTransactionsRefreshing } from '../queries'
import { EmptyState } from '../ui/EmptyState'
import { Modal } from '../ui/Modal'
import { Picker, type PickerOption } from '../ui/Picker'
import { useToast } from '../ui/Toast'
import { useToday } from '../today'
import { ScreenHeader } from './ScreenHeader'
import styles from './Lancamentos.module.css'

const SEARCH_DELAY_MS = 250
const ARCHIVED_GROUP = 'Arquivadas'

interface Filters {
  accountId?: number
  categoryId?: number
  kind?: TxKind
  status?: TxStatus
  tag?: string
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
  const { data: accounts } = useAccounts()
  const { data: categories } = useCategories()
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
  const groups = useMemo(() => groupByDay(rows), [rows])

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
      await invalidateAll()
      toastRef.current.show('Marcado como pago', {
        label: 'Desfazer',
        async run() {
          const back = await callApi(() =>
            grao.transactions.update(tx.id, { ...toInput(result.value), status: tx.status, date: tx.date, accountId: tx.accountId })
          )
          if (!back.ok) return void (await failed(back))
          await invalidateAll()
        }
      })
    } finally {
      busy.current.delete(tx.id)
      setPayBusy(false)
    }
  }

  const actions = useMemo<RowActions>(
    () => ({
      edit: (tx) => openTransactionEditor(tx),
      duplicate: (tx) => openQuickEntry({ ...toInput(tx), date: todayLocal() }),
      async remove(tx) {
        if (busy.current.has(tx.id)) return
        busy.current.add(tx.id)
        try {
          const result = await callApi(() => grao.transactions.remove(tx.id))
          if (!result.ok) return void (await failed(result))
          await invalidateAll()
          const removed = result.value
          toastRef.current.show(removed.description ? `“${clamp(removed.description)}” foi excluído` : 'Lançamento excluído', {
            label: 'Desfazer',
            async run() {
              const back = await callApi(() => grao.transactions.restore(removed))
              await invalidateAll()
              toastRef.current.show(back.ok ? 'Lançamento restaurado' : back.error)
            }
          })
        } finally {
          busy.current.delete(tx.id)
        }
      },
      // Pede a data e a conta antes de gravar (modal abaixo).
      markPaid: (tx) => setPaying(tx)
    }),
    [failed]
  )

  // Opções dos filtros
  // Arquivadas também filtram (lançamentos antigos), num grupo à parte no fim.
  const accountChoices = useMemo(() => {
    const all = accountOptions(accounts ?? [], (accounts ?? []).map((a) => a.id))
    return [
      ...all.filter((o) => !o.hint),
      ...all.filter((o) => o.hint).map((o) => ({ ...o, hint: undefined, group: ARCHIVED_GROUP }))
    ]
  }, [accounts])
  const categoryChoices = useMemo(() => {
    const all = categories ?? []
    return [
      ...categoryOptions(all, 'despesa'),
      ...categoryOptions(all, 'receita').map((o) => ({ ...o, hint: 'receita' })),
      ...archivedCategoryOptions(all).map((o) => ({ ...o, group: ARCHIVED_GROUP }))
    ]
  }, [categories])
  const tagChoices = useMemo<PickerOption<string>[]>(() => tags.map((t) => ({ value: t, label: t })), [tags])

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
  if (search) pills.push({ key: 'busca', label: `Busca: “${search}”`, clear: () => setSearchText('') })

  const clearAll = () => {
    setRange(null)
    setFilters({})
    setSearchText('')
  }

  const loaded = list.isSuccess && !list.isPlaceholderData
  const nothingAtAll = anyTx.data?.total === 0
  const monthName = monthLabel(month)
  const shownName = range ? rangeLabel(range) : monthName.toLowerCase()
  const stepMonth = (n: number) => {
    setRange(null)
    setMonth(addMonths(month, n))
  }

  return (
    <>
      <ScreenHeader title="Lançamentos" subtitle="Entradas, saídas e transferências" />

      {nothingAtAll ? (
        <EmptyState
          art="vazios/sem-lancamentos"
          fallbackIcon={ReceiptText}
          title="Nenhum lançamento ainda"
          text="Registre um gasto, uma entrada ou uma transferência em “Lançar”. Ctrl+N abre o lançamento rápido de qualquer tela."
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
              label="Filtrar por conta"
              placeholder="Conta"
              options={accountChoices}
              value={filters.accountId ?? null}
              active={filters.accountId !== undefined}
              onChange={(v) => setFilter('accountId', v)}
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
              compact
            />
          )}

          {total > 0 && (
            <>
              <p className={styles.count}>
                {total === 1 ? '1 lançamento' : `${total.toLocaleString('pt-BR')} lançamentos`}
              </p>
              <div className={styles.days}>
                {groups.map((group) => (
                  <section key={group.date} className={styles.day} aria-label={dayLabel(group.date, localDate(today))}>
                    <header className={styles.dayHeader}>
                      <h2>{dayLabel(group.date, localDate(today))}</h2>
                      <span data-sign={Math.sign(group.netCents)}>{formatBRL(group.netCents, { sign: true })}</span>
                    </header>
                    <ul className={styles.rows}>
                      {group.rows.map((tx) => (
                        <TransactionRow key={tx.id} tx={tx} accounts={accountMap} categories={categories ?? []} actions={actions} />
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
              <div ref={sentinel} className={styles.more} aria-hidden={!isFetchingNextPage}>
                {isFetchingNextPage ? 'Carregando mais…' : hasNextPage ? '' : rows.length > 20 ? 'Fim da lista' : ''}
              </div>
            </>
          )}
        </>
      )}

      <Modal open={paying !== null} onClose={() => !payBusy && setPaying(null)} title="Marcar como pago">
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
