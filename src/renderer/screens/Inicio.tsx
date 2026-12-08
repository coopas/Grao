import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, ArrowRight, ChevronRight, CreditCard, Wallet } from 'lucide-react'
import { ART_KEYS, type ArtKey } from '@shared/art-manifest'
import { localDate, periodRange, type ISODate, type PeriodKind } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, Card as CardEntity, Category, Transaction } from '@shared/types'
import { callApi, grao } from '../api'
import { cardArt } from '../features/card-form/cardArt'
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
import { dueText } from '../dueText'
import { useToday } from '../today'
import { ScreenHeader } from './ScreenHeader'
import styles from './Inicio.module.css'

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
 * Largura aproximada do número em `em`, para ele caber no cartão: o tamanho da fonte
 * vira o menor entre o máximo do token e a largura do cartão dividida por isto.
 */
function fitEm(cents: number): number {
  const whole = formatBRL(cents).replace(/^− /, '').replace(/^R\$ /, '').split(',')[0]
  return 0.6 * whole.length + 1.5 + (cents < 0 ? 0.7 : 0)
}

function CardHead({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className={styles.head}>
      <h2 className={styles.title}>{title}</h2>
      {hint && <span className={styles.hint}>{hint}</span>}
      {action}
    </div>
  )
}

/** `fit`: largura do número em `em` (ver `fitEm`), decidida por quem monta os cartões. */
function Total({ label, hint, cents, fit, big }: { label: string; hint: string; cents: number; fit: number; big?: boolean }) {
  return (
    <Card className={big ? `${styles.total} ${styles.totalBig}` : styles.total}>
      <CardHead title={label} hint={hint} />
      <div className={styles.figureBox} style={{ '--fit-em': fit } as React.CSSProperties}>
        <RollingNumber cents={cents} className={`${styles.figure} ${cents < 0 ? styles.negative : ''}`} />
      </div>
    </Card>
  )
}

interface RowProps {
  tx: Transaction
  meta: React.ReactNode
  accounts: Map<number, Account>
  cards: Map<number, CardEntity>
  categories: Category[]
}

function TxRow({ tx, meta, accounts, cards, categories }: RowProps) {
  const category = tx.categoryId == null ? undefined : categories.find((c) => c.id === tx.categoryId)
  const isTransfer = tx.kind === 'transferencia'
  const title = tx.description || (isTransfer ? 'Transferência' : (category?.name ?? 'Lançamento'))
  // Cartão: a arte pequena e o nome, onde estaria a conta.
  const cardName = (id: number) => (
    <span className={styles.where}>
      <Art name={cardArt(cards.get(id)?.artKey ?? null)} size={16} fallbackIcon={CreditCard} label="" />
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

export function Inicio() {
  const today = useToday()
  const accountsQuery = useAccounts()
  const { data: categories = [] } = useCategories()
  const saved = useQuery({ queryKey: PERIOD_KEY, queryFn: () => grao.settings.get('periodoInicio'), retry: false })
  const [chosen, setChosen] = useState<PeriodKind | null>(null)
  const period = chosen ?? asPeriod(saved.data)

  const accounts = accountsQuery.data
  const noAccounts = accounts?.length === 0
  const dashboard = useDashboard(period, today, saved.isFetched && !!accounts && !noAccounts)
  const data = dashboard.data

  const accountMap = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const { data: cards } = useCards()
  const cardMap = useMemo(() => new Map((cards ?? []).map((c) => [c.id, c])), [cards])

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
  // As 7 maiores, a maior em destaque. "Sem categoria" (id 0) não tem filtro em Lançamentos: sem clique.
  const bars: BarDatum[] = [...(data?.byCategory ?? [])]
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
  // Entradas e Saídas no mesmo tamanho; a medida inclui o saldo para não mudar a cada
  // período (nem no meio da rolagem dos dígitos).
  const pairFit = data ? Math.max(fitEm(data.incomeCents), fitEm(data.expenseCents), fitEm(Math.abs(data.totalCents))) : 5
  const worth = (data?.netWorth ?? []).map((p) => ({ label: shortMonth(localDate(`${p.month}-01`)), value: p.cents }))
  const worthEmpty = worth.every((p) => p.value === 0)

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
      />

      {noAccounts && (
        <Card className={styles.invite}>
          <Art name="nino/acenando" size={148} fallbackIcon={Wallet} label="Nino acenando" />
          <div className={styles.inviteText}>
            <h2>Comece pela sua primeira conta</h2>
            <p>
              Cadastre onde o seu dinheiro está (conta corrente, poupança, a carteira) e esta tela passa a mostrar o
              saldo, as entradas, as saídas e as próximas contas.
            </p>
            <Button variant="primary" icon={Wallet} onClick={() => go('contas')}>
              Criar a primeira conta
            </Button>
          </div>
        </Card>
      )}

      {(dashboard.isError || accountsQuery.isError) && <p className={styles.notice}>Não foi possível carregar o resumo.</p>}

      {data && !noAccounts && (
        <div className={styles.page}>
          <div className={styles.totals}>
            <Total label="Saldo total" hint="hoje, em todas as contas" cents={data.totalCents} fit={fitEm(data.totalCents)} big />
            <Total label="Entradas" hint={hint} cents={data.incomeCents} fit={pairFit} />
            <Total label="Saídas" hint={hint} cents={data.expenseCents} fit={pairFit} />
          </div>

          <div className={styles.charts}>
            <Card className={styles.chartCard}>
              <CardHead title="Gastos por categoria" hint={hint} />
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
            </Card>

            <Card className={styles.chartCard}>
              <CardHead title="Patrimônio" hint="últimos 6 meses" />
              {worthEmpty ? (
                <p className={styles.nothing}>Nada neste período</p>
              ) : (
                <AreaChart points={worth} label="Patrimônio nos últimos 6 meses" height={218} />
              )}
            </Card>
          </div>

          <div className={styles.lists}>
            <Card className={styles.listCard}>
              <CardHead
                title="Últimos lançamentos"
                action={
                  <button type="button" className={styles.more} onClick={() => go('lancamentos')}>
                    Ver todos
                    <ArrowRight size={14} strokeWidth={1.75} aria-hidden />
                  </button>
                }
              />
              {data.recent.length > 0 ? (
                <ul className={styles.rows}>
                  {data.recent.map((tx) => (
                    <TxRow key={tx.id} tx={tx} accounts={accountMap} cards={cardMap} categories={categories} meta={<span>{dayLabel(tx.date, localDate(today))}</span>} />
                  ))}
                </ul>
              ) : (
                <p className={styles.quiet}>Nenhum lançamento pago ainda.</p>
              )}
            </Card>

            <Card className={styles.listCard}>
              <CardHead title="Próximas contas" />
              {data.upcoming.length > 0 ? (
                <ul className={styles.rows}>
                  {data.upcoming.map((tx) => {
                    const due = dueText(tx.date, today)
                    return (
                      <TxRow
                        key={tx.id}
                        tx={tx}
                        accounts={accountMap}
                        cards={cardMap}
                        categories={categories}
                        meta={<span className={due.overdue ? styles.overdue : undefined}>{due.text}</span>}
                      />
                    )
                  })}
                </ul>
              ) : (
                <p className={styles.quiet}>Nenhuma conta pendente.</p>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  )
}
