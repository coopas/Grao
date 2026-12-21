import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertCircle, Archive, ArchiveRestore, ChevronDown, ChevronLeft, CreditCard, Pencil, Plus } from 'lucide-react'
import type { CardSummary } from '@shared/api'
import { formatBRL } from '@shared/money'
import { callApi, grao } from '../api'
import { cardArt, CardForm } from '../features/card-form/CardForm'
import { cardBalanceNotes, owedToday, payableDue } from '../features/card-form/cardBalance'
import { dueText } from '../dueText'
import { dayOf, invoiceTitle } from '../features/invoice/invoiceText'
import { CardInvoices } from '../features/invoice/InvoiceView'
import { InstallmentPlans } from '../features/invoice/InstallmentPlans'
import { carriedOverdue } from '../features/invoice/statement'
import { closeCard, go, openCard, useCardFocus } from '../nav'
import { invalidateAll, useAccounts, useCards, useInvoices } from '../queries'
import { useToday } from '../today'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { Drawer } from '../ui/Drawer'
import { EmptyState } from '../ui/EmptyState'
import { Modal } from '../ui/Modal'
import { reducedFade, useReducedMotion } from '../ui/motion'
import { useNarrow } from '../ui/narrow'
import { RollingNumber } from '../ui/RollingNumber'
import { useToast } from '../ui/Toast'
import { ScreenHeader } from './ScreenHeader'
import styles from './Cartoes.module.css'
import { useAvailableBanks } from '../features/banks/useBanks'

/** `null` fecha a gaveta; `'new'` cria; um cartão edita. */
type DrawerState = null | 'new' | CardSummary

export function Cartoes() {
  const banks = useAvailableBanks()
  const { data: cards, isError } = useCards()
  // Sem nenhuma conta, o primeiro passo é a conta que paga a fatura.
  const { data: accounts } = useAccounts()
  const noAccounts = accounts?.length === 0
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
            // Sempre que a lista chegou; só no vazio total o botão fica no convite do centro (um só).
            actions={cards && cards.length > 0 ? newButton : undefined}
            launch={cards && cards.length === 0 ? 'secondary' : 'primary'}
          />

          {isError && <p className={styles.notice}>Não foi possível carregar os cartões.</p>}

          {cards && active.length === 0 && archived.length === 0 && (
            <EmptyState
              art="vazios/sem-cartoes"
              fallbackIcon={CreditCard}
              title="Nenhum cartão cadastrado"
              text={
                noAccounts
                  ? 'Comece pela conta que paga a fatura; depois, com o limite e os dias de fechamento e vencimento, cada compra cai sozinha na fatura certa.'
                  : 'Com o limite e os dias de fechamento e vencimento, cada compra cai sozinha na fatura certa.'
              }
              action={
                noAccounts
                  ? { label: 'Nova conta', icon: Plus, onClick: () => go('contas') }
                  : { label: 'Novo cartão', icon: Plus, onClick: () => setDrawer('new') }
              }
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

          {active.length > 0 && <InstallmentPlans />}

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
                        <Art name={cardArt(card.artKey, banks)} size={40} fallbackIcon={CreditCard} label="" />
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
  const banks = useAvailableBanks()
  const today = useToday()
  const { owedCents, committedCents, availableCents } = card.position
  // Pago a mais: o devido fica em zero e o que passou vai para "Adiantado" e "Crédito no cartão" (da API).
  const notes = cardBalanceNotes(card)
  const open = card.current
  // Usado = o que falta do limite (a API já desconta devido, comprometido e o pago a mais): com crédito, o
  // disponível passa do limite e nada está usado.
  const used = availableCents === null ? 0 : Math.min(card.limitCents, Math.max(0, card.limitCents - availableCents))
  const over = availableCents !== null && availableCents < 0
  const beyond = availableCents !== null && availableCents > card.limitCents
  // Só `due` diz o que está a pagar; uma fatura com o saldo levado adiante nunca é cobrada.
  const due = payableDue(card)
  const dueSoon = due ? dueText(due.dueDate, today) : null
  const overdue = due?.state === 'vencida'
  // O saldo de uma fechada anterior que já venceu, dentro do que pagar agora: "R$ X em atraso".
  const { data: invoices } = useInvoices(due ? card.id : null)
  const late = due && invoices ? carriedOverdue(due, invoices, today) : null
  const narrow = useNarrow()
  // Sem fatura fechada a pagar, um saldo da anterior não é devido em lugar nenhum (`dueCents` da aberta
  // é só dela): nada de "mais R$ X da fatura anterior", que contaria duas vezes ou prometeria uma cobrança.

  return (
    <Card className={styles.tile}>
      <div className={styles.top}>
        <Art name={cardArt(card.artKey, banks)} size={narrow ? 44 : 56} fallbackIcon={CreditCard} label="" />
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
        <span className={styles.owedLabel}>Devido hoje</span>
        <RollingNumber cents={owedToday(card)} className={styles.figure} />
      </div>

      {/* As partes do devido, que somam à vista o número de cima: a fechada a pagar e a parte da aberta. */}
      <dl className={styles.parts} aria-label="De onde vem o devido">
        {due && (
          <div className={styles.part} data-overdue={overdue || undefined}>
            <dt>
              {invoiceTitle(due, today)}
              <small>
                {overdue && <AlertCircle size={13} strokeWidth={1.75} aria-hidden />}
                {overdue ? dueSoon?.text : `fechada · ${dueSoon?.text}`}
                {late && ` · ${formatBRL(late.cents)} em atraso`}
              </small>
            </dt>
            <dd>{formatBRL(due.dueCents)}</dd>
          </div>
        )}
        {open && (
          <div className={styles.part}>
            <dt>
              {invoiceTitle(open, today)}
              <small>
                aberta · fecha dia {dayOf(open.closingDate)} · vence dia {dayOf(open.dueDate)}
              </small>
            </dt>
            <dd>{formatBRL(open.dueCents)}</dd>
          </div>
        )}
      </dl>

      <div className={styles.extras}>
        {notes.map((note) => (
          <p key={note.key} className={styles.extraLine}>
            <span className={styles.noteLabel}>
              <span>{note.label}</span>
              {note.hint && <small>{note.hint}</small>}
            </span>
            <span className={`${styles.amount} ${styles.positive}`}>{formatBRL(note.cents)}</span>
          </p>
        ))}
        <p className={styles.extraLine}>
          <span title="Parcelas que caem nas próximas faturas">Comprometido</span>
          <span className={styles.amount}>{formatBRL(Math.max(0, committedCents))}</span>
        </p>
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
                ) : beyond ? (
                  <>
                    Disponível <span className={styles.amount}>{formatBRL(availableCents)}</span> (acima do limite de{' '}
                    {formatBRL(card.limitCents)} pelo que foi pago a mais)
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
                aria-valuenow={used}
                aria-valuetext={`${Math.round((used / card.limitCents) * 100)}% do limite usado`}
              >
                <span style={{ width: `${(used / card.limitCents) * 100}%` }} />
              </span>
            </>
          )}
        </div>
      </div>
    </Card>
  )
}

/** Detalhe do cartão: as faturas, uma por vez (ver `CardInvoices`). */
function CardDetail({ card, invoiceId, onEdit }: { card: CardSummary; invoiceId?: number; onEdit(): void }) {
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
      <CardInvoices card={card} focusId={invoiceId} />
      <InstallmentPlans cardId={card.id} />
    </>
  )
}
