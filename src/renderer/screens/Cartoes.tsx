import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertCircle, Archive, ArchiveRestore, ChevronDown, ChevronLeft, CreditCard, Pencil, Plus } from 'lucide-react'
import type { CardSummary } from '@shared/api'
import type { ISODate } from '@shared/dates'
import type { InvoiceView } from '@shared/types'
import { formatBRL } from '@shared/money'
import { callApi, grao } from '../api'
import { cardArt, CardForm } from '../features/card-form/CardForm'
import { dayOf, dueWords, invoiceTitle, STATE_TEXT } from '../features/invoice/invoiceText'
import { closeCard, openCard, useCardFocus } from '../nav'
import { invalidateAll, useCards, useInvoices } from '../queries'
import { useToday } from '../today'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { Drawer } from '../ui/Drawer'
import { EmptyState } from '../ui/EmptyState'
import { Modal } from '../ui/Modal'
import { reducedFade, useReducedMotion } from '../ui/motion'
import { RollingNumber } from '../ui/RollingNumber'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from './Cartoes.module.css'

/** `null` fecha a gaveta; `'new'` cria; um cartão edita. */
type DrawerState = null | 'new' | CardSummary

const SHORT_DATE = (d: ISODate) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

export function Cartoes() {
  const { data: cards, isError } = useCards()
  const focus = useCardFocus()
  const toast = useToast()
  const reduced = useReducedMotion()
  const [drawer, setDrawer] = useState<DrawerState>(null)
  const [archiving, setArchiving] = useState<CardSummary | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const active = cards?.filter((c) => !c.archived) ?? []
  const archived = cards?.filter((c) => c.archived) ?? []
  const focused = focus ? cards?.find((c) => c.id === focus.cardId) : undefined

  async function setArchived(card: CardSummary, value: boolean): Promise<void> {
    const result = await callApi(() => grao.cards.update(card.id, { archived: value }))
    if (!result.ok) {
      toast.show(result.error)
      return
    }
    await invalidateAll()
    if (!value) {
      toast.show(`“${card.name}” voltou para os cartões`)
      return
    }
    toast.show(`“${card.name}” foi arquivado`, {
      label: 'Desfazer',
      run: () => {
        void (async () => {
          const undo = await callApi(() => grao.cards.update(card.id, { archived: false }))
          if (undo.ok) await invalidateAll()
          else toast.show(undo.error)
        })()
      }
    })
  }

  async function confirmArchive(): Promise<void> {
    const card = archiving
    setArchiving(null)
    if (card) await setArchived(card, true)
  }

  const newButton = (
    <Button variant="secondary" icon={Plus} onClick={() => setDrawer('new')}>
      Novo cartão
    </Button>
  )

  const owedOnArchive = archiving ? Math.max(0, archiving.position.owedCents) : 0

  return (
    <>
      {focused ? (
        <CardDetail card={focused} invoiceId={focus?.invoiceId} onEdit={() => setDrawer(focused)} />
      ) : (
        <>
          <ScreenHeader
            title="Cartões"
            subtitle="O que você deve em cada cartão"
            actions={cards && active.length > 0 ? newButton : undefined}
          />

          {isError && <p className={styles.notice}>Não foi possível carregar os cartões.</p>}

          {cards && active.length === 0 && archived.length === 0 && (
            <EmptyState
              art="vazios/sem-cartoes"
              fallbackIcon={CreditCard}
              title="Nenhum cartão cadastrado"
              text="Com o limite e os dias de fechamento e vencimento, cada compra cai sozinha na fatura certa."
              action={newButton}
            />
          )}

          {cards && active.length === 0 && archived.length > 0 && (
            <p className={styles.notice}>Todos os cartões estão arquivados.</p>
          )}

          {active.length > 0 && (
            <ul className={styles.grid}>
              {active.map((card) => (
                <li key={card.id}>
                  <CardTile card={card} onEdit={() => setDrawer(card)} onArchive={() => setArchiving(card)} />
                </li>
              ))}
            </ul>
          )}

          {archived.length > 0 && (
            <section className={styles.archived}>
              <button
                type="button"
                className={styles.archivedToggle}
                aria-expanded={showArchived}
                aria-controls="cartoes-arquivados"
                onClick={() => setShowArchived(!showArchived)}
              >
                <ChevronDown size={16} strokeWidth={1.75} aria-hidden data-open={showArchived || undefined} />
                Arquivados ({archived.length})
              </button>
              <AnimatePresence initial={false}>
                {showArchived && (
                  <motion.ul
                    id="cartoes-arquivados"
                    className={styles.archivedList}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={reduced ? reducedFade : { duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                  >
                    {archived.map((card) => (
                      <li key={card.id} className={styles.archivedRow}>
                        <Art name={cardArt(card.artKey)} size={40} fallbackIcon={CreditCard} label="" />
                        <div className={styles.archivedText}>
                          <span>{card.name}</span>
                          <small>
                            Fecha dia {card.closingDay} · vence dia {card.dueDay}
                          </small>
                        </div>
                        <Button variant="ghost" icon={ArchiveRestore} onClick={() => setArchived(card, false)}>
                          Desarquivar
                        </Button>
                      </li>
                    ))}
                  </motion.ul>
                )}
              </AnimatePresence>
            </section>
          )}
        </>
      )}

      <Drawer
        open={drawer !== null}
        onClose={() => setDrawer(null)}
        title={drawer !== null && drawer !== 'new' ? 'Editar cartão' : 'Novo cartão'}
      >
        {drawer !== null && (
          <CardForm
            key={drawer === 'new' ? 'new' : drawer.id}
            card={drawer === 'new' ? undefined : drawer}
            onClose={() => setDrawer(null)}
          />
        )}
      </Drawer>

      <Modal open={archiving !== null} onClose={() => setArchiving(null)} title="Arquivar cartão?">
        <p className={styles.modalText}>
          {owedOnArchive > 0 ? (
            <>
              “{archiving?.name}” ainda tem <strong className={styles.modalAmount}>{formatBRL(owedOnArchive)}</strong> em
              aberto; arquivado, ele sai do saldo total.
            </>
          ) : (
            <>“{archiving?.name}” sai da lista e do saldo total.</>
          )}{' '}
          As compras dele continuam no histórico, e dá para desarquivar quando quiser.
        </p>
        <div className={styles.modalActions}>
          <Button variant="ghost" onClick={() => setArchiving(null)}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={confirmArchive}>
            Arquivar
          </Button>
        </div>
      </Modal>
    </>
  )
}

interface CardTileProps {
  card: CardSummary
  onEdit(): void
  onArchive(): void
}

function CardTile({ card, onEdit, onArchive }: CardTileProps) {
  const today = useToday()
  const { owedCents, committedCents, availableCents } = card.position
  const credit = owedCents < 0
  const open = card.current
  const used = Math.max(0, owedCents) + Math.max(0, committedCents)
  const over = availableCents !== null && availableCents < 0
  // Só `due` diz o que está a pagar; uma fatura com o saldo levado adiante nunca é cobrada.
  const due = card.due && !card.due.rolledOver && card.due.remainingCents > 0 ? card.due : null

  return (
    <Card className={styles.tile}>
      <div className={styles.top}>
        <Art name={cardArt(card.artKey)} size={56} fallbackIcon={CreditCard} label="" />
        <div className={styles.tools}>
          <button type="button" className={styles.tool} aria-label={`Editar ${card.name}`} onClick={onEdit}>
            <Pencil size={16} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className={styles.tool} aria-label={`Arquivar ${card.name}`} onClick={onArchive}>
            <Archive size={16} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      </div>

      <h2 className={styles.name}>
        <button type="button" className={styles.open} onClick={() => openCard(card.id)}>
          {card.name}
        </button>
      </h2>
      <div className={styles.owed}>
        <span className={styles.owedLabel}>{credit ? 'Crédito no cartão' : 'Devido hoje'}</span>
        <RollingNumber
          cents={Math.abs(owedCents)}
          className={`${styles.figure} ${credit ? styles.positive : ''}`}
        />
      </div>

      {due && (
        <p className={styles.due} data-overdue={due.state === 'vencida' || undefined}>
          {due.state === 'vencida' && <AlertCircle size={15} strokeWidth={1.75} aria-hidden />}
          <span>
            {invoiceTitle(due, today)} {due.state === 'vencida' ? '' : 'fechada · '}
            {dueWords(due.dueDate, today)} · falta <span className={styles.nowrap}>{formatBRL(due.remainingCents)}</span>
          </span>
        </p>
      )}

      <dl className={styles.facts}>
        {open && (
          <div className={styles.fact}>
            <dt>
              Fatura aberta
              <small>
                fecha dia {dayOf(open.closingDate)} · vence dia {dayOf(open.dueDate)}
              </small>
              {open.previousCents > 0 && <small>mais {formatBRL(open.previousCents)} da fatura anterior</small>}
            </dt>
            {/* Só o que entrou nela: o saldo anterior já está no devido (e na linha da fatura fechada). */}
            <dd>{formatBRL(open.purchasesCents - open.creditsCents)}</dd>
          </div>
        )}
        <div className={styles.fact}>
          <dt>
            Comprometido
            <small>parcelas das próximas faturas</small>
          </dt>
          <dd>{formatBRL(Math.max(0, committedCents))}</dd>
        </div>
        <div className={styles.limit}>
          {availableCents === null ? (
            <p className={styles.limitText}>Limite não informado</p>
          ) : (
            <>
              <p className={styles.limitText}>
                {over ? (
                  <>
                    Passou <span className={styles.amount}>{formatBRL(-availableCents)}</span> do limite de{' '}
                    {formatBRL(card.limitCents)}
                  </>
                ) : (
                  <>
                    Disponível <span className={styles.amount}>{formatBRL(availableCents)}</span> de{' '}
                    {formatBRL(card.limitCents)}
                  </>
                )}
              </p>
              <span
                className={styles.bar}
                role="meter"
                aria-label="Limite usado"
                aria-valuemin={0}
                aria-valuemax={card.limitCents}
                aria-valuenow={Math.min(used, card.limitCents)}
                aria-valuetext={`${Math.round((Math.min(used, card.limitCents) / card.limitCents) * 100)}% do limite usado`}
              >
                <span style={{ width: `${Math.min(100, (used / card.limitCents) * 100)}%` }} />
              </span>
            </>
          )}
        </div>
      </dl>
    </Card>
  )
}

/** "Saldo de R$ 120,00 levado para a fatura de janeiro", ou `null` se a fatura não teve o saldo levado. */
function rolledInfo(inv: InvoiceView, all: InvoiceView[], today: ISODate): string | null {
  if (!inv.rolledOver) return null
  const target = inv.rolledToMonth ? all.find((v) => v.closeMonth === inv.rolledToMonth) : undefined
  const where = target ? invoiceTitle(target, today).replace(/^Fatura/, 'fatura') : 'fatura seguinte'
  return inv.remainingCents > 0 ? `Saldo de ${formatBRL(inv.remainingCents)} levado para a ${where}` : `Saldo levado para a ${where}`
}

/** Detalhe do cartão (provisório): as faturas com nome, estado e total. A Tarefa 11 troca por a fatura completa. */
function CardDetail({ card, invoiceId, onEdit }: { card: CardSummary; invoiceId?: number; onEdit(): void }) {
  const today = useToday()
  const { data: invoices, isError } = useInvoices(card.id)

  return (
    <>
      <button type="button" className={styles.back} onClick={closeCard}>
        <ChevronLeft size={16} strokeWidth={1.75} aria-hidden />
        Cartões
      </button>
      <ScreenHeader
        title={card.name}
        subtitle={`Fecha dia ${card.closingDay} · vence dia ${card.dueDay}`}
        actions={
          <Button variant="secondary" icon={Pencil} onClick={onEdit}>
            Editar
          </Button>
        }
      />
      <Card label="Faturas e as compras de cada uma" className={styles.invoices}>
        {isError && <p className={styles.notice}>Não foi possível carregar as faturas.</p>}
        {invoices && invoices.length === 0 && <p className={styles.notice}>Nenhuma fatura ainda.</p>}
        {invoices && invoices.length > 0 && (
          <ul className={styles.invoiceList}>
            {invoices.map((inv) => {
              const rolled = rolledInfo(inv, invoices, today)
              // Saldo levado para a fatura seguinte: fechada, nunca vencida nem a pagar.
              const state = rolled && inv.state === 'vencida' ? 'fechada' : inv.state
              return (
                <li key={inv.id} className={styles.invoiceRow} data-selected={inv.id === invoiceId || undefined}>
                  <span className={styles.invoiceText}>
                    <span className={styles.invoiceTitle}>{invoiceTitle(inv, today)}</span>
                    <small>
                      fecha {SHORT_DATE(inv.closingDate)} · vence {SHORT_DATE(inv.dueDate)}
                      {(state === 'fechada' || state === 'vencida') && !rolled && inv.remainingCents > 0
                        ? ` · falta ${formatBRL(inv.remainingCents)}`
                        : ''}
                    </small>
                    {rolled && <small>{rolled}</small>}
                  </span>
                  <span className={styles.state} data-state={state}>
                    {STATE_TEXT[state]}
                  </span>
                  {/* As compras da própria fatura: o total de cada uma carrega o saldo da anterior e se repetiria. */}
                  <span className={styles.amount}>{formatBRL(inv.purchasesCents - inv.creditsCents)}</span>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </>
  )
}
