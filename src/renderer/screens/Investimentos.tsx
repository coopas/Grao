import { useMemo, useState } from 'react'
import { PiggyBank, Plus, RefreshCw, X } from 'lucide-react'
import type { InvestOverview, Position } from '@shared/invest'
import { shortDate } from '@core/invest'
import { formatTenths } from '@core/planning'
import { callApi, grao } from '../api'
import { ContributeDrawer, type ContributePreset } from '../features/invest/ContributeDrawer'
import { GrowthChart } from '../features/invest/GrowthChart'
import { LinkDrawer } from '../features/invest/LinkDrawer'
import { HideToggle, Money } from '../features/invest/Money'
import { PositionCard } from '../features/invest/PositionCard'
import { PositionDetail } from '../features/invest/PositionDetail'
import { RedeemDrawer } from '../features/invest/RedeemDrawer'
import { PurchaseSimulator } from '../features/invest/Simulators'
import { refreshText } from '../features/invest/text'
import { openInvestment, useInvestFocus } from '../nav'
import { invalidateAll, useInvestAlerts, useInvestOverview } from '../queries'
import { isRemote } from '../remote'
import { useToday } from '../today'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { EmptyState } from '../ui/EmptyState'
import { Picker, type PickerOption } from '../ui/Picker'
import { Segmented } from '../ui/Segmented'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from '../features/invest/Invest.module.css'

const ALL = ''

/** Os avisos do momento; dispensar vale para esta ocorrência. */
export function InvestAlerts() {
  const today = useToday()
  const { data = [] } = useInvestAlerts()
  if (data.length === 0) return null
  return (
    <ul className={styles.alerts} aria-label="Avisos">
      {data.map((a) => (
        <li key={a.key} data-kind={a.kind}>
          <span>
            <strong>{a.title}</strong>
            {(a.name || a.date) && ` · ${[a.name, a.date ? shortDate(a.date, today) : null].filter(Boolean).join(' · ')}`}
          </span>
          {a.accountId !== null && (
            <Button variant="ghost" onClick={() => openInvestment(a.accountId as number)}>
              Abrir
            </Button>
          )}
          <Button
            variant="ghost"
            icon={X}
            aria-label={`Dispensar o aviso: ${a.title}${a.name ? `, ${a.name}` : ''}`}
            onClick={() => void callApi(() => grao.investments.dismissAlert(a.key), { keepUndo: true }).then(invalidateAll)}
          />
        </li>
      ))}
    </ul>
  )
}

function Totals({ data }: { data: InvestOverview }) {
  const today = useToday()
  const t = data.totals
  const cdi = data.positions.filter((p) => p.mode === 'cdi')
  const fresh = cdi.length > 0 && cdi.every((p) => p.cutDate.slice(0, 7) === today.slice(0, 7))
  return (
    <Card className={styles.panel}>
      <div className={styles.figures}>
        <div>
          <p className={styles.quiet}>Guardado, líquido estimado</p>
          <p className={styles.big}>
            <Money cents={t.netCents} />
          </p>
        </div>
        <div>
          <p className={styles.quiet}>Dá para resgatar agora</p>
          <p className={styles.figure}>
            <Money cents={t.availableCents} />
          </p>
        </div>
        <div>
          <p className={styles.quiet}>{fresh ? 'Rendeu desde o vínculo (bruto)' : 'Rendeu neste mês (bruto)'}</p>
          <p className={styles.figure}>
            <Money cents={t.monthYieldCents} />
          </p>
        </div>
      </div>
      {t.withoutNetCount > 0 && (
        <p className={styles.note}>
          Fora do líquido: <Money cents={t.withoutNetCents} /> bruto em {t.withoutNetCount} {t.withoutNetCount === 1 ? 'caixinha' : 'caixinhas'} sem estimativa de imposto.
        </p>
      )}
      {t.blockedCents > 0 && (
        <p className={styles.note}>
          Ainda bloqueado (carência ou vencimento): <Money cents={t.blockedCents} />.
        </p>
      )}
      {t.inTransitCents > 0 && (
        <p className={styles.note}>
          Resgates a caminho: <Money cents={t.inTransitCents} />
          {t.inTransitOn ? `, a partir de ${shortDate(t.inTransitOn, today)}` : ''}.
        </p>
      )}
      {t.incomplete && <p className={styles.warn}>Alguma caixinha tem um resgate a conciliar ou taxas faltando: o total está incompleto.</p>}
      <GrowthChart accountId={null} />
    </Card>
  )
}

/** A situação do CDI e "Atualizar agora" (só no computador). */
function Rates({ data }: { data: InvestOverview }) {
  const today = useToday()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const r = data.rates
  if (!r.needed) return null
  async function refresh(): Promise<void> {
    setBusy(true)
    try {
      const got = await grao.rates.refresh()
      toast.show(refreshText(got, r.lastRateDate, today))
      await invalidateAll()
    } catch {
      toast.show('Não foi possível buscar o CDI agora')
    }
    setBusy(false)
  }
  return (
    <div className={styles.ratesLine}>
      <p className={styles.quiet}>
        {r.lastRateDate ? `CDI de ${shortDate(r.lastRateDate, today)}: ${(r.lastRatePct ?? '').replace('.', ',')}% ao ano (Banco Central)` : 'Ainda sem as taxas do CDI'}
        {r.missingDates.length === 1 && ' · taxa mais recente ainda não recebida'}
        {r.missingDates.length > 1 && ` · faltam ${r.missingDates.length} dias`}
      </p>
      {!isRemote() && (
        <Button variant="ghost" icon={RefreshCw} disabled={busy} onClick={() => void refresh()}>
          {busy ? 'Atualizando…' : 'Atualizar agora'}
        </Button>
      )}
    </div>
  )
}

function ReserveCard({ data }: { data: InvestOverview }) {
  const r = data.reserve
  return (
    <Card className={styles.panel}>
      <h2 className={styles.title}>Reserva de emergência</h2>
      <p className={styles.figure}>{r.tenths === null ? <Money cents={r.accessibleCents} /> : `${formatTenths(r.tenths)} ${r.tenths === 10 ? 'mês' : 'meses'}`}</p>
      <p className={styles.note}>
        {r.monthlyCents === null ? (
          'Dá para usar hoje. Informe o gasto essencial do mês em Configurações › Preferências para ver quantos meses a reserva cobre.'
        ) : (
          <>
            <Money cents={r.accessibleCents} /> que dá para usar hoje, com gastos de <Money cents={r.monthlyCents} /> por mês (
            {r.monthlySource === 'informado' ? 'o essencial que você informou' : 'a média dos últimos 3 meses'}).
          </>
        )}
      </p>
      {r.unknownCount > 0 && <p className={styles.warn}>{`${r.unknownCount} ${r.unknownCount === 1 ? 'caixinha está' : 'caixinhas estão'} fora da conta: falta estimar o líquido.`}</p>}
    </Card>
  )
}

/** Os textos diferentes de um campo, como opções de filtro. */
function choices(positions: Position[], pick: (p: Position) => string, all: string): PickerOption<string>[] {
  const found = [...new Set(positions.map(pick).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  return found.length === 0 ? [] : [{ value: ALL, label: all }, ...found.map((v) => ({ value: v, label: v }))]
}

function List() {
  const today = useToday()
  const overview = useInvestOverview()
  const data = overview.data
  const [percent, setPercent] = useState(false)
  const [objective, setObjective] = useState(ALL)
  const [institution, setInstitution] = useState(ALL)
  const [when, setWhen] = useState(ALL)
  const [linking, setLinking] = useState<{ accountId: number | null } | null>(null)
  const [contribute, setContribute] = useState<ContributePreset | null>(null)
  const [redeem, setRedeem] = useState<Position | null>(null)
  const [closedOpen, setClosedOpen] = useState(false)

  const positions = useMemo(() => data?.positions ?? [], [data])
  const shown = positions.filter(
    (p) =>
      (objective === ALL || p.objective === objective) &&
      (institution === ALL || p.institution === institution) &&
      (when === ALL || (when === 'agora' ? (p.availableCents ?? p.grossCents - p.blockedCents) > 0 : p.blockedCents > 0))
  )
  const objectives = choices(positions, (p) => p.objective, 'Todos os objetivos')
  const institutions = choices(positions, (p) => p.institution, 'Todas as instituições')
  const empty = !!data && positions.length === 0 && data.closed.length === 0
  const loose = data?.loose ?? []

  return (
    <>
      <ScreenHeader
        title="Investimentos"
        subtitle="Caixinhas, CDB e RDB, com o que rende e o que dá para resgatar"
        actions={
          empty ? undefined : (
            <>
              <HideToggle />
              <Button icon={Plus} onClick={() => setLinking({ accountId: null })}>
                Nova caixinha
              </Button>
            </>
          )
        }
        launch={empty ? 'secondary' : 'primary'}
      />
      {overview.isError && !data && (
        <div className={styles.note} role="alert">
          <p>Não foi possível carregar os investimentos.</p>
          <Button onClick={() => void overview.refetch()}>Tentar de novo</Button>
        </div>
      )}
      <InvestAlerts />
      {empty && (
        <EmptyState
          art="vazios/sem-metas"
          fallbackIcon={PiggyBank}
          title="Nenhuma caixinha ainda"
          text="Junte aqui o dinheiro guardado: uma caixinha com saldo manual, ou um CDB ou RDB que rende um percentual do CDI. O Grão só registra; nada é movimentado no banco."
          action={{ label: 'Nova caixinha', icon: Plus, onClick: () => setLinking({ accountId: null }) }}
        />
      )}
      {data && positions.length > 0 && (
        <>
          <Totals data={data} />
          <Rates data={data} />
          <div className={styles.filters}>
            {positions.length > 1 && objectives.length > 2 && (
              <Picker<string> variant="filter" label="Objetivo" placeholder={objective || 'Objetivo'} options={objectives} value={objective} onChange={setObjective} active={objective !== ALL} />
            )}
            {positions.length > 1 && institutions.length > 2 && (
              <Picker<string> variant="filter" label="Instituição" placeholder={institution || 'Instituição'} options={institutions} value={institution} onChange={setInstitution} active={institution !== ALL} />
            )}
            {positions.length > 1 && (
              <Picker<string>
                variant="filter"
                label="Disponibilidade"
                placeholder="Disponibilidade"
                options={[
                  { value: ALL, label: 'Todas' },
                  { value: 'agora', label: 'Dá para resgatar agora' },
                  { value: 'bloqueado', label: 'Com parte bloqueada' }
                ]}
                value={when}
                onChange={setWhen}
                active={when !== ALL}
              />
            )}
            <Segmented
              label="Mostrar"
              options={[
                { value: 'reais', label: 'Valores' },
                { value: 'pct', label: 'Percentuais' }
              ]}
              value={percent ? 'pct' : 'reais'}
              onChange={(v) => setPercent(v === 'pct')}
            />
          </div>
          {shown.length === 0 ? (
            <p className={styles.note}>Nenhuma caixinha com esses filtros.</p>
          ) : (
            <ul className={styles.grid}>
              {shown.map((p) => (
                <li key={p.accountId}>
                  <PositionCard
                    position={p}
                    today={today}
                    percent={percent}
                    totalCents={data.totals.grossCents}
                    onOpen={() => openInvestment(p.accountId)}
                    onContribute={() => setContribute({ accountId: p.accountId })}
                    onRedeem={() => setRedeem(p)}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {loose.length > 0 && (
        <Card className={styles.panel}>
          <h2 className={styles.title}>Poupanças e contas que podem virar caixinha</h2>
          <p className={styles.note}>Uma conta que não está marcada como dinheiro guardado continua contando no livre para gastar.</p>
          <ul className={styles.rows}>
            {loose.map((l) => (
              <li key={l.accountId} className={styles.row}>
                <span className={styles.rowMain}>{l.name}</span>
                <span className={styles.rowEnd}>
                  <Money cents={l.balanceCents} />
                  <Button variant="ghost" onClick={() => setLinking({ accountId: l.accountId })}>
                    Vincular
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data && positions.length > 0 && (
        <div className={styles.columns}>
          <ReserveCard data={data} />
          <Card className={styles.panel}>
            <h2 className={styles.title}>E se eu comprar agora?</h2>
            <PurchaseSimulator positions={positions} />
          </Card>
        </div>
      )}
      {data && data.closed.length > 0 && (
        <div>
          <Button variant="ghost" aria-expanded={closedOpen} onClick={() => setClosedOpen(!closedOpen)}>
            {`Encerradas (${data.closed.length})`}
          </Button>
          {closedOpen && (
            <ul className={styles.rows}>
              {data.closed.map((p) => (
                <li key={p.accountId}>
                  <button type="button" className={styles.row} onClick={() => openInvestment(p.accountId)}>
                    <span className={styles.rowMain}>{p.name}</span>
                    <span className={styles.quiet}>Ver histórico</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <LinkDrawer
        open={linking !== null}
        accountId={linking?.accountId ?? null}
        onClose={() => setLinking(null)}
        onDone={(p) => {
          setLinking(null)
          openInvestment(p.accountId)
        }}
      />
      <ContributeDrawer preset={contribute} onClose={() => setContribute(null)} />
      <RedeemDrawer position={redeem} onClose={() => setRedeem(null)} />
    </>
  )
}

export function Investimentos() {
  const focus = useInvestFocus()
  return <div className={styles.screen}>{focus ? <PositionDetail key={focus.accountId} accountId={focus.accountId} action={focus.action} /> : <List />}</div>
}
