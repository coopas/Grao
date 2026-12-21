import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertCircle, ChevronDown, Plus, Repeat } from 'lucide-react'
import type { CardSummary, RecurrenceSummary } from '@shared/api'
import type { Account, Category } from '@shared/types'
import { addDays, localDate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import { billArt, isEnded, modeWords, stateSeal, whereInfo } from '../features/recurrence-form/billInfo'
import { fixedMonthCents } from '../features/recurrence-form/fixedMonth'
import { chargedToday } from '../features/recurrence-form/movePlan'
import { overdueText, useOverdueCharges, type OverdueCharges } from '../features/recurrence-form/overdueCharges'
import { BillArt, RecurrenceDetail } from '../features/recurrence-form/RecurrenceDetail'
import { BillDialog, type BillAction } from '../features/recurrence-form/RecurrenceDialogs'
import { RecurrenceForm, type RecurrenceFormMode } from '../features/recurrence-form/RecurrenceForm'
import { dateWords, frequencyText, nextChargeText } from '../features/recurrence-form/recurrenceText'
import { termEndedText, termInfo, termWords } from '../features/recurrence-form/term'
import { relativeDay } from '../dueText'
import { clearBillFocus, useBillFocus } from '../nav'
import { useAccounts, useCards, useCategories, useRecurrences } from '../queries'
import { useToday } from '../today'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { Drawer } from '../ui/Drawer'
import { EmptyState } from '../ui/EmptyState'
import { reducedFade, useReducedMotion } from '../ui/motion'
import { RollingNumber } from '../ui/RollingNumber'
import { ScreenHeader } from './ScreenHeader'
import styles from './Recorrentes.module.css'
import { useAvailableBanks } from '../features/banks/useBanks'

/** A gaveta: o detalhe de uma conta fixa, ou o formulário (nova, editar, mudar o dia). */
type DrawerState =
  | null
  | { view: 'detalhe'; id: number }
  | { view: 'form'; mode: RecurrenceFormMode; back: number | null }

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** Ordem da lista: as que pedem atenção, depois as que cobram (pela próxima data), as pausadas por último. */
function byNext(a: RecurrenceSummary, b: RecurrenceSummary): number {
  const rank = (r: RecurrenceSummary) => (r.attention ? 0 : r.state === 'ativa' ? 1 : 2)
  return rank(a) - rank(b) || (a.nextDate ?? '9999').localeCompare(b.nextDate ?? '9999') || a.description.localeCompare(b.description)
}

export function Recorrentes() {
  const { data: list, isError } = useRecurrences()
  const { data: accounts = [] } = useAccounts()
  const { data: cards = [] } = useCards()
  const { data: categories = [] } = useCategories()
  const today = useToday()
  const reduced = useReducedMotion()
  const [drawer, setDrawer] = useState<DrawerState>(null)
  const [dialog, setDialog] = useState<{ action: BillAction; id: number } | null>(null)
  const [showEnded, setShowEnded] = useState(false)
  // Vindo de outra tela ("Ver conta fixa" no calendário): abre o detalhe pedido.
  const billFocus = useBillFocus()
  useEffect(() => {
    if (billFocus === null) return
    setDrawer({ view: 'detalhe', id: billFocus })
    clearBillFocus()
  }, [billFocus])

  // Encerrada hoje (a última cobrança foi a de hoje) já não cobra mais: vai para as encerradas também.
  const live = (list ?? []).filter((r) => !isEnded(r, today))
  const fixed = live.filter((r) => r.kind === 'despesa').sort(byNext)
  const others = live.filter((r) => r.kind !== 'despesa').sort(byNext)
  const ended = (list ?? []).filter((r) => isEnded(r, today))
  // O que as contas fixas cobram no mês de hoje, como a api conta (o já cobrado mais o que ainda cai nele).
  const monthTotal = fixedMonthCents(list ?? [])
  const next = fixed.find((r) => r.state === 'ativa' && r.nextDate !== null)
  // Cobrando: ativas que cobram neste mês ou têm a próxima pela frente. As que pedem atenção contam à parte.
  // As que ainda não começaram contam à parte ("1 começa em janeiro").
  const notStarted = fixed.filter((r) => r.state === 'ativa' && r.startDate > today)
  const activeCount = fixed.filter((r) => r.state === 'ativa' && r.startDate <= today && (r.monthCents > 0 || r.nextDate !== null)).length
  const startMonths = [...new Set(notStarted.map((r) => MONTH.format(localDate(r.startDate))))]
  const notStartedText =
    notStarted.length === 0
      ? null
      : startMonths.length === 1
        ? `${notStarted.length} ${notStarted.length === 1 ? 'começa' : 'começam'} em ${startMonths[0]}`
        : `${notStarted.length} ainda não começaram`
  const pausedCount = fixed.filter((r) => r.state === 'pausada' && !r.attention).length
  const attentionCount = fixed.filter((r) => r.attention).length

  const find = (id: number | undefined) => list?.find((r) => r.id === id) ?? null
  const shown = drawer?.view === 'detalhe' ? find(drawer.id) : null
  const open = (id: number) => setDrawer({ view: 'detalhe', id })
  const closeForm = () => setDrawer((d) => (d?.view === 'form' && d.back !== null ? { view: 'detalhe', id: d.back } : null))

  const newButton = (
    <Button variant="secondary" icon={Plus} onClick={() => setDrawer({ view: 'form', mode: { kind: 'new' }, back: null })}>
      Nova conta fixa
    </Button>
  )

  const drawerTitle =
    drawer === null
      ? ''
      : drawer.view === 'detalhe'
        ? (shown?.description ?? '')
        : drawer.mode.kind === 'new'
          ? 'Nova conta fixa'
          : drawer.mode.kind === 'edit'
            ? 'Editar conta fixa'
            : 'Mudar o dia ou onde cobra'

  const overdue = useOverdueCharges(today)
  const rowProps = { overdue, accounts, cards, categories, today, onOpen: open }

  return (
    <>
      <ScreenHeader
        title="Contas fixas"
        subtitle="O que cobra sozinho todo mês, até você parar ou até o prazo acabar"
        actions={list && list.length > 0 ? newButton : undefined}
        launch={list && list.length === 0 ? 'secondary' : 'primary'}
      />

      {isError && <p className={styles.notice}>Não foi possível carregar as contas fixas.</p>}

      {list && list.length === 0 && (
        <EmptyState
          art="vazios/sem-lancamentos"
          fallbackIcon={Repeat}
          title="Nenhuma conta fixa ainda"
          text="Internet, streaming, academia: cadastre uma vez e ela entra sozinha todo mês, na conta ou no cartão."
          action={{ label: 'Nova conta fixa', icon: Plus, onClick: () => setDrawer({ view: 'form', mode: { kind: 'new' }, back: null }) }}
        />
      )}

      {list && list.length > 0 && (
        <>
          <Card className={styles.summary} aria-label="Neste mês">
            <div className={styles.total}>
              <span className={styles.summaryLabel}>Neste mês · {MONTH.format(localDate(today))}</span>
              <RollingNumber cents={monthTotal} className={styles.figure} />
              <span className={styles.caption}>em contas fixas</span>
            </div>
            <dl className={styles.facts}>
              <div>
                <dt>Próxima cobrança</dt>
                <dd>
                  {next?.nextDate ? (
                    <>
                      <span className={styles.factMain}>
                        {next.description} · <span className={styles.amount}>{formatBRL(next.currentAmountCents)}</span>
                      </span>
                      <span className={styles.factSub}>
                        {relativeDay(next.nextDate, today)}, {dateWords(next.nextDate, today)}
                      </span>
                    </>
                  ) : (
                    <span className={styles.factMain}>Nenhuma pela frente</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Situação</dt>
                <dd>
                  <span className={styles.factMain}>
                    {activeCount} cobrando
                  </span>
                  <span className={styles.factSub}>
                    {[
                      notStartedText,
                      attentionCount > 0 ? `${attentionCount} ${attentionCount === 1 ? 'precisa' : 'precisam'} de atenção` : null,
                      pausedCount > 0 ? `${pausedCount} ${pausedCount === 1 ? 'pausada' : 'pausadas'}` : null,
                      ended.length > 0 ? `${ended.length} ${ended.length === 1 ? 'encerrada' : 'encerradas'}` : null
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'nenhuma parada'}
                  </span>
                </dd>
              </div>
            </dl>
          </Card>

          <BillSection title="Despesas" bills={fixed} empty="Nenhuma despesa fixa cobrando agora." {...rowProps} />
          {others.length > 0 && <BillSection title="Entradas e transferências" bills={others} {...rowProps} />}

          {ended.length > 0 && (
            <section className={styles.ended}>
              <button
                type="button"
                className={styles.endedToggle}
                aria-expanded={showEnded}
                aria-controls="contas-fixas-encerradas"
                onClick={() => setShowEnded(!showEnded)}
              >
                <ChevronDown size={16} strokeWidth={1.75} aria-hidden data-open={showEnded || undefined} />
                Encerradas ({ended.length})
              </button>
              <AnimatePresence initial={false}>
                {showEnded && (
                  <motion.div
                    id="contas-fixas-encerradas"
                    className={styles.endedBody}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={reduced ? reducedFade : { duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <ul className={styles.panel}>
                      {ended.map((r) => (
                        <BillRow key={r.id} bill={r} {...rowProps} />
                      ))}
                    </ul>
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          )}
        </>
      )}

      <Drawer open={drawer !== null && (drawer.view === 'form' || shown !== null)} onClose={() => setDrawer(null)} title={drawerTitle}>
        {drawer?.view === 'detalhe' && shown && (
          <RecurrenceDetail
            bill={shown}
            overdue={overdue.get(shown.id) ? overdueText(overdue.get(shown.id)!, today) : null}
            accounts={accounts}
            cards={cards}
            categories={categories}
            onAction={(action) => setDialog({ action, id: shown.id })}
            onEdit={() => setDrawer({ view: 'form', mode: { kind: 'edit', stored: shown }, back: shown.id })}
            onMove={() => setDrawer({ view: 'form', mode: { kind: 'move', stored: shown }, back: shown.id })}
            onClose={() => setDrawer(null)}
          />
        )}
        {drawer?.view === 'form' && (
          <RecurrenceForm
            key={drawer.mode.kind === 'new' ? 'new' : `${drawer.mode.kind}-${drawer.mode.stored.id}`}
            mode={drawer.mode}
            onClose={closeForm}
          />
        )}
      </Drawer>

      <BillDialog
        all={list ?? []}
        action={dialog?.action ?? null}
        bill={find(dialog?.id)}
        onClose={() => setDialog(null)}
        onRemoved={() => setDrawer(null)}
      />
    </>
  )
}

interface RowContext {
  /** Cobranças vencidas e ainda pendentes, por conta fixa. */
  overdue: Map<number, OverdueCharges>
  accounts: Account[]
  cards: CardSummary[]
  categories: Category[]
  today: string
  onOpen(id: number): void
}

function BillSection({ title, bills, empty, ...ctx }: RowContext & { title: string; bills: RecurrenceSummary[]; empty?: string }) {
  if (bills.length === 0 && !empty) return null
  return (
    <section className={styles.section} aria-label={title}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      {bills.length === 0 ? (
        <p className={styles.notice}>{empty}</p>
      ) : (
        <ul className={styles.panel}>
          {bills.map((r) => (
            <BillRow key={r.id} bill={r} {...ctx} />
          ))}
        </ul>
      )}
    </section>
  )
}

function BillRow({ bill, overdue, accounts, cards, categories, today, onOpen }: RowContext & { bill: RecurrenceSummary }) {
  const late = overdue.get(bill.id)
  const banks = useAvailableBanks()
  const where = whereInfo(bill, accounts, cards, banks)
  const art = billArt(bill, categories)
  const blocked = bill.state === 'pausada' && !bill.attention && bill.pausedReason !== null

  const seal = stateSeal(bill, today)
  // Conta com fim: a próxima cobrança é a "2 de 3".
  const term = bill.nextDate ? termInfo(bill, bill.nextDate) : null
  let status: React.ReactNode
  if (bill.attention) status = 'O relógio voltou no tempo: as cobranças ficam em espera.'
  else if (blocked) status = `${bill.pausedReason} Nada é cobrado enquanto isso.`
  else if (bill.state === 'pausada') status = 'Pausada por você: nada é cobrado até retomar.'
  else if (isEnded(bill, today))
    status =
      termEndedText(bill, today) ??
      (bill.endDate ? (bill.endDate >= today ? 'Nada mais é cobrado depois de hoje' : `Sem cobranças desde ${dateWords(addDays(bill.endDate, 1), today)}`) : 'Encerrada')
  else if (bill.startDate > today) status = `começa em ${dateWords(bill.startDate, today)}` + (term ? ` · ${term.total} ${term.total === 1 ? 'vez' : 'vezes'}` : '')
  // Com fim: qual cobrança é a próxima ("2 de 3"); o selo já diz quando termina.
  else if (bill.nextDate) status = nextChargeText(bill.nextDate, today) + (term ? ` · ${termWords(term)}` : bill.endDate ? ` · até ${dateWords(bill.endDate, today)}` : '')
  else status = 'Sem cobranças pela frente'
  // O que ela cobra neste mês (da api), para o total de cima conferir de olho.
  const inToday = bill.state === 'ativa' && chargedToday(bill, today)

  return (
    <li className={styles.row} data-state={bill.attention ? 'atencao' : bill.state} data-kind={bill.kind}>
      <BillArt art={art} size={40} />
      <div className={styles.main}>
        <span className={styles.titleLine}>
          <button type="button" className={styles.open} onClick={() => onOpen(bill.id)}>
            {bill.description}
          </button>
          {bill.attention ? (
            <span className={styles.seal} data-tone="attention">
              <AlertCircle size={12} strokeWidth={2} aria-hidden />
              Precisa de atenção
            </span>
          ) : (
            seal && <span className={styles.seal}>{seal}</span>
          )}
        </span>
        <span className={styles.meta}>
          <span>{frequencyText(bill)}</span>
          <span className={styles.where}>
            {where.art && <Art name={where.art} size={16} fallbackIcon={where.icon} label="" />}
            {where.name}
          </span>
          <span>{modeWords(bill)}</span>
        </span>
        <span className={styles.status}>{status}</span>
        {late && (
          <span className={styles.overdue}>
            <AlertCircle size={12} strokeWidth={2} aria-hidden />
            {overdueText(late, today)}
          </span>
        )}
      </div>
      <span className={styles.end}>
        <span className={styles.amount} data-kind={bill.kind}>
          {formatBRL(bill.currentAmountCents, { sign: bill.kind === 'receita' })}
        </span>
        {(bill.monthCents > 0 || inToday) && (
          <span className={styles.month}>
            {bill.attention ? 'já entrou neste mês' : 'neste mês'} {formatBRL(bill.monthCents)}
            {inToday ? ' · já entrou hoje' : ''}
          </span>
        )}
      </span>
    </li>
  )
}
