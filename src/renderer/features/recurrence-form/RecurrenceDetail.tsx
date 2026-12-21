import type { ReactNode } from 'react'
import {
  AlertCircle, CalendarClock, CirclePause, CirclePlay, CircleStop, Pencil, RotateCcw, Trash2, Wallet, type LucideIcon
} from 'lucide-react'
import { addDays } from '@shared/dates'
import type { ArtName } from '@shared/art-manifest'
import { formatBRL } from '@shared/money'
import type { CardSummary, RecurrenceSummary } from '@shared/api'
import type { Account, Category } from '@shared/types'
import { useToday } from '../../today'
import { Art } from '../../ui/Art'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { RollingNumber } from '../../ui/RollingNumber'
import { repeatText } from '../transaction-form/RepeatField'
import { ATTENTION_TEXT, billArt, isEnded, whereInfo } from './billInfo'
import type { BillAction } from './RecurrenceDialogs'
import { relativeDay } from '../../dueText'
import { chargesThrough, dateWords, frequencyText, whenWords } from './recurrenceText'
import { termEndedText, termInfo, termLeftText, termWords } from './term'
import { useTakenAhead } from './useTerms'
import styles from './RecurrenceDetail.module.css'
import { useAvailableBanks } from '../banks/useBanks'

interface Props {
  bill: RecurrenceSummary
  accounts: Account[]
  cards: CardSummary[]
  categories: Category[]
  onAction(action: BillAction): void
  onEdit(): void
  onMove(): void
  onClose(): void
  /** "uma cobrança pendente venceu há 18 dias": cobranças vencidas ainda pendentes (a tela passa). */
  overdue?: string | null
}

/** Uma conta fixa por inteiro: quanto, quando, onde, como entra, e as ações com o que cada uma faz. */
export function RecurrenceDetail({ bill, overdue = null, accounts, cards, categories, onAction, onEdit, onMove, onClose }: Props) {
  const today = useToday()
  const banks = useAvailableBanks()
  const where = whereInfo(bill, accounts, cards, banks)
  const art = billArt(bill, categories)
  const onCard = bill.cardId != null
  // Encerrada, ou com a última cobrança hoje e nada pela frente: as ações são as das encerradas.
  const ended = isEnded(bill, today)
  const blocked = bill.state === 'pausada' && !bill.attention && bill.pausedReason !== null
  const userPaused = bill.paused && !ended
  const lastChargeLeft =
    bill.endDate !== null && bill.nextDate !== null && chargesThrough(bill, addDays(bill.nextDate, 1), bill.endDate).length === 0
  const steps = bill.amounts.filter((s) => s.fromDate > today && s.fromDate !== bill.startDate)

  const how = repeatText(onCard, onCard || bill.auto, bill.startDate, whenWords(bill)).replace(/^Daqui em diante, /, '')

  let when: string
  // Com fim, a próxima diz qual é ("2 de 3"); a que já não cobra diz quando terminou ("Terminou em 10 de março (3 de 3)").
  const term = bill.nextDate ? termInfo(bill, bill.nextDate) : null
  // O que falta conta só o que ainda vai entrar: as pagas antes do dia (de qualquer data) já não contam.
  // Sem o calendário (ainda chegando, ou com erro), a linha não aparece.
  const { taken } = useTakenAhead(ended ? null : bill, today)
  const left = ended || !taken ? null : termLeftText(bill, taken, today)
  if (ended)
    when = !bill.endDate
      ? 'Encerrada'
      : (termEndedText(bill, today) ??
        (bill.endDate >= today ? 'Nenhuma: a de hoje foi a última' : `Encerrada: sem cobranças desde ${dateWords(addDays(bill.endDate, 1), today)}`))
  else if (bill.attention) when = 'Em espera até a data voltar ao normal'
  else if (blocked || userPaused) when = 'Pausada: nada é cobrado'
  else if (bill.startDate > today) when = `Começa em ${dateWords(bill.startDate, today)}`
  else if (bill.nextDate) when = capital(`${relativeDay(bill.nextDate, today)} · ${dateWords(bill.nextDate, today)}${term ? ` · ${termWords(term)}` : ''}`)
  else when = 'Sem cobranças pela frente'

  return (
    <div className={styles.detail}>
      <header className={styles.head}>
        <BillArt art={art} size={56} />
        <div className={styles.headText}>
          <RollingNumber cents={bill.currentAmountCents} className={`${styles.figure} ${bill.kind === 'receita' ? styles.positive : ''}`} />
          <p className={styles.freq}>{frequencyText(bill)}</p>
        </div>
      </header>

      {bill.attention && (
        <Notice icon={AlertCircle} tone="attention" title="Precisa de atenção">
          <p>{ATTENTION_TEXT}</p>
          <Button variant="primary" icon={RotateCcw} onClick={() => onAction('reparar')}>
            Voltar a cobrar a partir de hoje
          </Button>
        </Notice>
      )}
      {blocked && (
        <Notice icon={CirclePause} tone="quiet" title="Pausada">
          <p>
            {bill.pausedReason} Enquanto isso, nada é cobrado; ao desarquivar, ela volta a cobrar da próxima data em diante.
          </p>
        </Notice>
      )}

      <dl className={styles.facts}>
        <div>
          <dt>Próxima</dt>
          <dd>{when}</dd>
        </div>
        {left && (
          <div>
            <dt>Prazo</dt>
            <dd>{left}</dd>
          </div>
        )}
        {overdue && (
          <div data-tone="vencido">
            <dt>Pendente</dt>
            <dd className={styles.overdue}>{capital(overdue)}</dd>
          </div>
        )}
        <div className={styles.centerRow}>
          <dt>Onde</dt>
          <dd className={styles.where}>
            {where.art && <Art name={where.art} size={20} fallbackIcon={where.icon} label="" />}
            {where.name}
          </dd>
        </div>
        <div>
          <dt>Como entra</dt>
          <dd>{capital(how)}</dd>
        </div>
        <div>
          <dt>Neste mês</dt>
          <dd className={styles.amount}>{formatBRL(bill.monthCents)}</dd>
        </div>
        {steps.map((s) => (
          <div key={s.fromDate}>
            <dt>Valor novo</dt>
            <dd>
              a partir de {dateWords(s.fromDate, today)}: <span className={styles.amount}>{formatBRL(s.amountCents)}</span>
            </dd>
          </div>
        ))}
        <div>
          <dt>Desde</dt>
          <dd>{dateWords(bill.startDate, today)}</dd>
        </div>
      </dl>

      <ul className={styles.actions} aria-label="Ações">
        <Action icon={Pencil} label="Editar" text="Nome, categoria e se entra sozinha" onClick={onEdit} />
        {!ended && (
          <Action icon={Wallet} label="Mudar o valor" text="Vale a partir de uma data; o que já foi cobrado não muda" onClick={() => onAction('valor')} />
        )}
        {/* Só a última cobrança pela frente (a antiga de um "mudar o dia"): mudar o dia de novo criaria outra por cima. */}
        {!ended && bill.kind !== 'transferencia' && !lastChargeLeft && (
          <Action icon={CalendarClock} label="Mudar o dia ou onde cobra" text="Encerra esta e começa uma igual, no dia novo" onClick={onMove} />
        )}
        {!ended &&
          (bill.paused ? (
            <Action icon={CirclePlay} label="Retomar" text="Volta a cobrar da próxima data; o período pausado não é cobrado" onClick={() => onAction('retomar')} />
          ) : (
            <Action icon={CirclePause} label="Pausar" text="Nada é cobrado enquanto estiver pausada" onClick={() => onAction('pausar')} />
          ))}
        {ended ? (
          <Action icon={CirclePlay} label="Reativar" text="Volta a cobrar da próxima data em diante" onClick={() => onAction('reativar')} />
        ) : (
          <Action icon={CircleStop} label="Encerrar" text="Para de cobrar a partir de uma data e guarda o histórico" onClick={() => onAction('encerrar')} />
        )}
        <Action icon={Trash2} label="Excluir" text="Tira da lista; os lançamentos pagos ficam" onClick={() => onAction('excluir')} />
      </ul>

      <DialogFooter>
        <div className={styles.footer}>
          <Button variant="secondary" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </DialogFooter>
    </div>
  )
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** A arte da categoria; sem ela, o ícone num círculo quieto (como nas linhas de lançamento). */
export function BillArt({ art, size }: { art: { art?: ArtName; icon: LucideIcon }; size: number }) {
  if (art.art) return <Art name={art.art} size={size} fallbackIcon={art.icon} label="" />
  const Icon = art.icon
  return (
    <span className={styles.badgeIcon} style={{ width: size, height: size }} aria-hidden>
      <Icon size={Math.round(size * 0.45)} strokeWidth={1.75} />
    </span>
  )
}

function Notice({ icon: Icon, tone, title, children }: { icon: LucideIcon; tone: 'attention' | 'quiet'; title: string; children: ReactNode }) {
  return (
    <section className={styles.notice} data-tone={tone} aria-label={title}>
      <Icon size={18} strokeWidth={1.75} aria-hidden />
      <div className={styles.noticeBody}>
        <h3>{title}</h3>
        {children}
      </div>
    </section>
  )
}

function Action({ icon: Icon, label, text, onClick }: { icon: LucideIcon; label: string; text: string; onClick(): void }) {
  return (
    <li>
      <button type="button" className={styles.action} onClick={onClick}>
        <Icon size={18} strokeWidth={1.75} aria-hidden />
        <span className={styles.actionText}>
          <span className={styles.actionLabel}>{label}</span>
          <span className={styles.actionHint}>{text}</span>
        </span>
      </button>
    </li>
  )
}
