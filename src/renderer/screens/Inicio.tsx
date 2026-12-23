import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowLeftRight, ChevronRight, CreditCard, Wallet } from 'lucide-react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import type { CardSummary, Dashboard } from '@shared/api'
import { localDate, periodRange, type ISODate, type PeriodKind } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, Card as CardEntity, Category, Transaction } from '@shared/types'
import { callApi, grao } from '../api'
import { cardArt } from '../features/card-form/cardArt'
import { BudgetBlock } from '../features/home/BudgetBlock'
import { CardsOwed } from '../features/home/CardsOwed'
import { EvolutionBlock } from '../features/home/EvolutionBlock'
import { ForecastBlock } from '../features/home/ForecastBlock'
import { blockState, HomeBlock, MoreLink, type BlockState } from '../features/home/HomeBlock'
import { MonthBlock } from '../features/home/MonthBlock'
import { MyMonth } from '../features/home/MyMonth'
import { AGENDA_ID, nextBill, UpcomingBills } from '../features/home/UpcomingBills'
import { openTransactionEditor } from '../features/transaction-form/QuickEntry'
import { CATEGORY_ICON, categoryArt, isPayment } from '../features/transaction-form/options'
import { amountText } from '../features/transaction-list/amount'
import { dayLabel } from '../features/transaction-list/days'
import { openLancamentosWith } from '../features/transaction-list/preset'
import { go } from '../nav'
import { queryClient, useAccounts, useCards, useCategories, useDashboard } from '../queries'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { AreaChart } from '../ui/charts/AreaChart'
import { BarChart, type BarDatum } from '../ui/charts/BarChart'
import { RollingNumber } from '../ui/RollingNumber'
import { Segmented } from '../ui/Segmented'
import { useReducedMotion } from '../ui/motion'
import { useToday } from '../today'
import { ScreenHeader } from './ScreenHeader'
import styles from './Inicio.module.css'
import { useAvailableBanks } from '../features/banks/useBanks'

const PERIODS: { value: PeriodKind; label: string }[] = [
  { value: 'dia', label: 'Dia' },
  { value: 'semana', label: 'Semana' },
  { value: 'mes', label: 'Mês' }
]
const PERIOD_KEY = ['settings', 'periodoInicio'] as const
const ART_SET = new Set<string>(ART_KEYS)

const MONTH_YEAR = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })
const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
const MONTH_SHORT = new Intl.DateTimeFormat('pt-BR', { month: 'short' })

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const shortMonth = (d: Date) => MONTH_SHORT.format(d).replace('.', '')

function asPeriod(value: string | null | undefined): PeriodKind {
  return value === 'dia' || value === 'semana' || value === 'mes' ? value : 'mes'
}

/** "hoje", "6 a 12 de dez" (ou "29 de nov a 5 de dez") ou "dezembro". */
function periodHint(kind: PeriodKind, today: ISODate): string {
  if (kind === 'dia') return 'hoje'
  if (kind === 'mes') return MONTH_LONG.format(localDate(today))
  const { from, to } = periodRange('semana', today)
  const [a, b] = [localDate(from), localDate(to)]
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()} a ${b.getDate()} de ${shortMonth(b)}`
    : `${a.getDate()} de ${shortMonth(a)} a ${b.getDate()} de ${shortMonth(b)}`
}

/**
 * Largura aproximada do número em `em`, para ele caber no bloco: o tamanho da fonte
 * vira o menor entre o máximo do token e a largura do bloco dividida por isto.
 */
function fitEm(cents: number): number {
  const whole = formatBRL(cents).replace(/^−\s/, '').replace(/^R\$\s/, '').split(',')[0]
  return 0.6 * whole.length + 1.5 + (cents < 0 ? 0.7 : 0)
}

interface RowProps {
  tx: Transaction
  meta: React.ReactNode
  accounts: Map<number, Account>
  cards: Map<number, CardEntity>
  categories: Category[]
}

function TxRow({ tx, meta, accounts, cards, categories }: RowProps) {
  const banks = useAvailableBanks()
  const category = tx.categoryId == null ? undefined : categories.find((c) => c.id === tx.categoryId)
  const isTransfer = tx.kind === 'transferencia'
  const title = tx.description || (isTransfer ? 'Transferência' : (category?.name ?? 'Lançamento'))
  // Cartão: a arte pequena e o nome, onde estaria a conta.
  const cardName = (id: number) => (
    <span className={styles.where}>
      <Art name={cardArt(cards.get(id)?.artKey ?? null, banks)} size={16} fallbackIcon={CreditCard} label="" />
      {cards.get(id)?.name ?? 'Cartão'}
    </span>
  )
  const from = tx.cardId != null ? cardName(tx.cardId) : (accounts.get(tx.accountId ?? -1)?.name ?? 'Conta')
  const to = tx.destCardId != null ? cardName(tx.destCardId) : (accounts.get(tx.destAccountId ?? -1)?.name ?? 'Conta')
  const account = isTransfer ? (
    <>
      {from} → {to}
    </>
  ) : (
    from
  )
  const art = categoryArt(category, categories)
  // Pagamento de fatura não se edita (exclui e paga de novo, na tela do cartão): a linha só informa.
  const payment = isPayment(tx)
  const Main = payment ? 'div' : 'button'
  return (
    <li>
      <Main
        {...(payment ? { 'data-inert': true } : { type: 'button' as const, onClick: () => openTransactionEditor(tx) })}
        className={styles.row}
        data-kind={tx.kind}
      >
        {art ? (
          <Art name={art} size={36} fallbackIcon={CATEGORY_ICON} label="" />
        ) : (
          <span className={styles.badge} aria-hidden>
            {isTransfer ? <ArrowLeftRight size={16} strokeWidth={1.75} /> : <CATEGORY_ICON size={16} strokeWidth={1.75} />}
          </span>
        )}
        <span className={styles.rowText}>
          <span className={styles.rowTitle}>{title}</span>
          <span className={styles.rowMeta}>
            {meta}
            <span>{account}</span>
          </span>
        </span>
        <span className={styles.amount}>{amountText(tx)}</span>
        {!payment && <ChevronRight className={styles.chevron} size={16} strokeWidth={1.75} aria-hidden />}
      </Main>
    </li>
  )
}


/**
 * O dinheiro de hoje: contas menos o devido nos cartões (a API já desconta), com as duas partes à vista quando
 * há cartão no total, o que as parcelas futuras já comprometem e, embaixo, a próxima conta da agenda.
 * `withCards`: o total tem cartão (pelos números do próprio painel, ou se os cartões não carregaram).
 * `paidAhead`: algum cartão tem adiantado ou crédito, que o número dos cartões (líquido) já desconta.
 */
function Saldo(props: {
  data: Dashboard | undefined; state: BlockState; withCards: boolean; paidAhead: boolean
  next: { text: string; overdue: boolean } | null; className?: string
}) {
  const { data, state, withCards, paidAhead, next, className } = props
  const reduced = useReducedMotion()
  return (
    <HomeBlock title="Saldo total" hint={withCards ? 'hoje, contas menos cartões' : 'hoje, em todas as contas'} className={className} state={state}>
      {data && (
        <div className={styles.saldo}>
          <div className={styles.figureBox} style={{ '--fit-em': fitEm(data.totalCents) } as React.CSSProperties}>
            <RollingNumber cents={data.totalCents} className={`${styles.figure} ${data.totalCents < 0 ? styles.negative : ''}`} />
          </div>
          {withCards && (
            <div className={styles.parts}>
              <p>
                Contas {formatBRL(data.accountsCents)} · Cartões {formatBRL(-data.cardsOwedCents)}
                {paidAhead && <span className={styles.partNote}> (já descontado o que foi pago a mais)</span>}
              </p>
              {data.cardsCommittedCents > 0 && <p>Comprometido em parcelas futuras: {formatBRL(data.cardsCommittedCents)}</p>}
            </div>
          )}
          {!!data.savedCents && (
            <div className={styles.parts}>
              <p>Guardado à parte (fora do saldo): {formatBRL(data.savedCents)}</p>
              {data.savedEstimatedCents !== undefined && data.savedEstimatedCents !== data.savedCents && (
                <p>Com o rendimento estimado, antes do imposto: {formatBRL(data.savedEstimatedCents)}</p>
              )}
            </div>
          )}
          {next && (
            <button
              type="button"
              className={styles.next}
              data-overdue={next.overdue || undefined}
              onClick={() => document.getElementById(AGENDA_ID)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })}
            >
              {next.text}
              <ArrowDown size={14} strokeWidth={1.75} aria-hidden />
            </button>
          )}
        </div>
      )}
    </HomeBlock>
  )
}

export function Inicio() {
  const today = useToday()
  const accountsQuery = useAccounts()
  const cardsQuery = useCards()
  const { data: categories = [] } = useCategories()
  const saved = useQuery({ queryKey: PERIOD_KEY, queryFn: () => grao.settings.get('periodoInicio'), retry: false })
  const [chosen, setChosen] = useState<PeriodKind | null>(null)
  const period = chosen ?? asPeriod(saved.data)

  const accounts = accountsQuery.data
  const noAccounts = accounts?.length === 0
  const dashboard = useDashboard(period, today, saved.isFetched && !!accounts && !noAccounts)
  const data = dashboard.data
  // O painel só é pedido depois do período guardado: até lá, o bloco espera (sem pular).
  // Uma falha do painel, um aviso: o "Tentar de novo" fica no Saldo total; os outros blocos dele só dizem que não carregaram.
  const dashState: BlockState = { ...blockState(dashboard), pending: !data && !dashboard.isError }
  const dashQuiet: BlockState = { ...dashState, retry: undefined }

  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const cards = cardsQuery.data
  const cardMap = useMemo(() => new Map((cards ?? []).map((c) => [c.id, c])), [cards])
  const activeCards = useMemo<CardSummary[]>(() => (cards ?? []).filter((c) => !c.archived), [cards])
  const hasCards = activeCards.length > 0
  // A grade só se monta quando já se sabe se há cartões (o bloco deles muda a disposição): sem pulo.
  const settled = accountsQuery.isSuccess && (cardsQuery.isSuccess || cardsQuery.isError)

  function choose(value: string): void {
    const next = asPeriod(value)
    setChosen(next)
    queryClient.setQueryData(PERIOD_KEY, next)
    void callApi(async () => {
      await grao.settings.set('periodoInicio', next)
      return { ok: true, value: undefined }
    }, { keepUndo: true }).then((result) => {
      // A escolha continua valendo nesta sessão; só não fica lembrada para a próxima.
      if (!result.ok) console.error('início: não foi possível guardar o período', result.error)
    })
  }

  const hint = periodHint(period, today)
  // As 7 maiores, a maior em destaque. "Sem categoria" (id 0) não tem filtro em Lançamentos: sem clique. Uma
  // categoria só com estorno no período (gasto abaixo de zero, da API) não é gasto: fica fora do gráfico.
  const bars: BarDatum[] = [...(data?.byCategory ?? [])]
    .filter((c) => c.cents > 0)
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 7)
    .map((c, i) => ({
      key: c.categoryId,
      label: c.name,
      value: c.cents,
      highlight: i === 0,
      selectable: c.categoryId !== 0,
      art: c.artKey && ART_SET.has(c.artKey) ? (c.artKey as ArtKey) : undefined
    }))
  const worth = (data?.netWorth ?? []).map((p) => ({ label: shortMonth(localDate(`${p.month}-01`)), value: p.cents }))
  const worthEmpty = worth.every((p) => p.value === 0)
  const cardsFailed = cardsQuery.isError && !cards
  // O total tem cartão: pelos números do próprio painel (mesmo se a lista dos cartões falhou).
  const withCards = hasCards || cardsFailed || (!!data && (data.cardsOwedCents !== 0 || data.cardsCommittedCents !== 0))
  const paidAhead = activeCards.some((c) => c.advanceCents > 0 || c.unallocatedCents > 0)
  const names = useMemo(
    () => ({ accounts: new Map((accounts ?? []).map((a) => [a.id, a.name])), cards: new Map((cards ?? []).map((c) => [c.id, c.name])) }),
    [accounts, cards]
  )
  const archived = useMemo(() => new Set((accounts ?? []).filter((a) => a.archived).map((a) => a.id)), [accounts])
  const next = data ? nextBill(data.agenda, today, names, archived) : null

  return (
    <>
      <ScreenHeader
        title="Início"
        subtitle={
          // Sem espaço para tudo numa linha, a segunda parte quebra e fica escondida: só o mês.
          <span className={styles.subtitle}>
            <span>{capitalize(MONTH_YEAR.format(localDate(today)))}</span>
            <span>· tudo salvo neste computador</span>
          </span>
        }
        actions={
          accounts && !noAccounts ? <Segmented options={PERIODS} value={period} onChange={choose} label="Período" /> : undefined
        }
        // Sem conta, o convite ("Criar a primeira conta") é o botão principal.
        launch={noAccounts ? 'secondary' : 'primary'}
      />

      {noAccounts && (
        <Card className={styles.invite}>
          <Art name="nino/acenando" size={148} fallbackIcon={Wallet} label="Nino acenando" />
          <div className={styles.inviteText}>
            <h2>Comece pela sua primeira conta</h2>
            <p>
              Cadastre onde o seu dinheiro está (conta corrente, poupança, a carteira) e esta tela passa a mostrar o
              saldo, os cartões, as próximas contas e como vai o mês.
            </p>
            <Button variant="primary" icon={Wallet} onClick={() => go('contas')}>
              Criar a primeira conta
            </Button>
          </div>
        </Card>
      )}

      {accountsQuery.isError && !accounts && (
        <div className={styles.notice} role="alert">
          <p>Não foi possível carregar as contas.</p>
          <Button variant="secondary" onClick={() => void accountsQuery.refetch()}>
            Tentar de novo
          </Button>
        </div>
      )}

      {settled && !noAccounts && (
        <div className={styles.page}>
          {/* Com o painel fora do ar, o aviso é um só (o do saldo). */}
          {(data || !dashboard.isError) && (
            <div className={styles.myMonth}>
              <MyMonth />
            </div>
          )}
          <div className={styles.grid} data-cards={hasCards || cardsFailed || undefined}>
            <Saldo data={data} state={dashState} withCards={withCards} paidAhead={paidAhead} next={next} className={styles.saldoArea} />
            {(hasCards || cardsFailed) && (
              <CardsOwed cards={activeCards} state={blockState(cardsQuery)} className={styles.cardsArea} />
            )}
            <UpcomingBills
              agenda={data?.agenda}
              state={dashQuiet}
              cards={cards ?? []}
              accounts={accounts ?? []}
              categories={categories}
              className={styles.agendaArea}
            />
            <MonthBlock data={data} state={dashQuiet} hint={hint} className={styles.monthArea} />

            <HomeBlock title="Gastos por categoria" hint={hint} state={dashQuiet} className={`${styles.chartCard} ${styles.spendArea}`}>
              {bars.length > 0 ? (
                <BarChart
                  data={bars}
                  label={`Gastos por categoria, ${hint}`}
                  onSelect={(d) =>
                    openLancamentosWith({
                      month: today,
                      // Em Dia ou Semana a lista mostra o mesmo intervalo da barra, para os totais baterem.
                      ...(period === 'mes' ? {} : { range: periodRange(period, today) }),
                      filters: { categoryId: Number(d.key) }
                    })
                  }
                  selectLabel={(d, value) => `${d.label}: ${value}. Ver lançamentos`}
                />
              ) : (
                <p className={styles.nothing}>Nada neste período</p>
              )}
            </HomeBlock>

            <HomeBlock title="Patrimônio" hint="últimos 6 meses" state={dashQuiet} className={`${styles.chartCard} ${styles.worthArea}`}>
              {worthEmpty ? (
                <p className={styles.nothing}>Nada neste período</p>
              ) : (
                <AreaChart points={worth} label="Patrimônio nos últimos 6 meses" height={218} />
              )}
            </HomeBlock>

            <HomeBlock
              title="Últimos lançamentos"
              state={dashQuiet}
              className={`${styles.listCard} ${styles.recentArea}`}
              action={<MoreLink onClick={() => go('lancamentos')}>Ver todos</MoreLink>}
            >
              {data && data.recent.length > 0 ? (
                <ul className={styles.rows}>
                  {data.recent.map((tx) => (
                    <TxRow key={tx.id} tx={tx} accounts={accountMap} cards={cardMap} categories={categories} meta={<span>{dayLabel(tx.date, localDate(today))}</span>} />
                  ))}
                </ul>
              ) : (
                <p className={styles.quiet}>Nenhum lançamento pago ainda.</p>
              )}
            </HomeBlock>
          </div>
          <div className={styles.extras}>
            <ForecastBlock data={data} state={dashQuiet} />
            <BudgetBlock />
            <EvolutionBlock />
          </div>
        </div>
      )}
    </>
  )
}
