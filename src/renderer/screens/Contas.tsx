import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Archive, ArchiveRestore, ChevronDown, Pencil, Plus, Wallet } from 'lucide-react'
import type { Account } from '@shared/types'
import { callApi, grao } from '../api'
import { ACCOUNT_TYPE_INFO } from '../features/account-form/accountTypes'
import { AccountForm } from '../features/account-form/AccountForm'
import { invalidateAll, useAccounts, useGoals } from '../queries'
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
import styles from './Contas.module.css'
import { accountArt } from '../features/banks/bankArt'
import { useAvailableBanks } from '../features/banks/useBanks'

type AccountRow = Account & { balanceCents: number }
/** `null` fecha a gaveta; `'new'` cria; uma conta edita. */
type DrawerState = null | 'new' | AccountRow

export function Contas() {
  const banks = useAvailableBanks()
  const { data: accounts, isError } = useAccounts()
  const plans = useGoals()
  const savedIds = new Set((plans.data ?? []).filter((p) => p.saved).map((p) => p.accountId))
  const toast = useToast()
  const reduced = useReducedMotion()
  const narrow = useNarrow()
  const [drawer, setDrawer] = useState<DrawerState>(null)
  const [archiving, setArchiving] = useState<AccountRow | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const active = accounts?.filter((a) => !a.archived) ?? []
  const archived = accounts?.filter((a) => a.archived) ?? []

  async function setArchived(account: AccountRow, value: boolean): Promise<void> {
    const result = await callApi(() => grao.accounts.update(account.id, { archived: value }))
    if (result.ok) {
      await invalidateAll()
      toast.show(value ? `“${account.name}” foi arquivada` : `“${account.name}” voltou para as contas`)
    } else {
      toast.show(result.error)
    }
  }

  async function confirmArchive(): Promise<void> {
    const account = archiving
    setArchiving(null)
    if (account) await setArchived(account, true)
  }

  const newButton = (
    <Button variant="secondary" icon={Plus} onClick={() => setDrawer('new')}>
      Nova conta
    </Button>
  )

  return (
    <>
      <ScreenHeader
        title="Contas"
        subtitle="Onde o seu dinheiro está"
        actions={accounts && accounts.length > 0 ? newButton : undefined}
        launch={accounts && accounts.length === 0 ? 'secondary' : 'primary'}
      />

      {isError && <p className={styles.notice}>Não foi possível carregar as contas.</p>}

      {accounts && active.length === 0 && archived.length === 0 && (
        <EmptyState
          art="vazios/sem-contas"
          fallbackIcon={Wallet}
          title="Nenhuma conta cadastrada"
          text="Conta corrente, poupança, dinheiro na carteira: cada uma aparece aqui com o seu saldo."
          action={{ label: 'Nova conta', icon: Plus, onClick: () => setDrawer('new') }}
        />
      )}

      {accounts && active.length === 0 && archived.length > 0 && (
        <p className={styles.notice}>Todas as contas estão arquivadas.</p>
      )}

      {active.length > 0 && (
        <ul className={styles.grid}>
          {active.map((account) => {
            const info = ACCOUNT_TYPE_INFO[account.type]
            return (
              <li key={account.id}>
                <Card className={styles.account}>
                  <div className={styles.top}>
                    <Art name={accountArt(account, banks)} size={narrow ? 48 : 64} fallbackIcon={info.icon} label={info.label} />
                    <div className={styles.tools}>
                      <button
                        type="button"
                        className={styles.tool}
                        aria-label={`Editar ${account.name}`}
                        onClick={() => setDrawer(account)}
                      >
                        <Pencil size={16} strokeWidth={1.75} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={styles.tool}
                        aria-label={`Arquivar ${account.name}`}
                        onClick={() => setArchiving(account)}
                      >
                        <Archive size={16} strokeWidth={1.75} aria-hidden />
                      </button>
                    </div>
                  </div>
                  <h2 className={styles.name}>{account.name}</h2>
                  <p className={styles.type}>
                    {info.label}
                    {savedIds.has(account.id) ? ' · guardado, fora do saldo total' : ''}
                  </p>
                  <RollingNumber
                    cents={account.balanceCents}
                    className={`${styles.balance} ${account.balanceCents < 0 ? styles.negative : ''}`}
                  />
                </Card>
              </li>
            )
          })}
        </ul>
      )}

      {archived.length > 0 && (
        <section className={styles.archived}>
          <button
            type="button"
            className={styles.archivedToggle}
            aria-expanded={showArchived}
            aria-controls="contas-arquivadas"
            onClick={() => setShowArchived(!showArchived)}
          >
            <ChevronDown size={16} strokeWidth={1.75} aria-hidden data-open={showArchived || undefined} />
            Arquivadas ({archived.length})
          </button>
          <AnimatePresence initial={false}>
            {showArchived && (
              <motion.ul
                id="contas-arquivadas"
                className={styles.archivedList}
                initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={reduced ? reducedFade : { duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              >
                {archived.map((account) => {
                  const info = ACCOUNT_TYPE_INFO[account.type]
                  return (
                    <li key={account.id} className={styles.archivedRow}>
                      <Art name={accountArt(account, banks)} size={40} fallbackIcon={info.icon} label={info.label} />
                      <div className={styles.archivedText}>
                        <span>{account.name}</span>
                        <small>{info.label}</small>
                      </div>
                      <Button variant="ghost" icon={ArchiveRestore} onClick={() => setArchived(account, false)}>
                        Desarquivar
                      </Button>
                    </li>
                  )
                })}
              </motion.ul>
            )}
          </AnimatePresence>
        </section>
      )}

      <Drawer
        open={drawer !== null}
        onClose={() => setDrawer(null)}
        title={drawer !== null && drawer !== 'new' ? 'Editar conta' : 'Nova conta'}
      >
        {drawer !== null && (
          <AccountForm
            key={drawer === 'new' ? 'new' : drawer.id}
            account={drawer === 'new' ? undefined : drawer}
            onClose={() => setDrawer(null)}
          />
        )}
      </Drawer>

      <Modal open={archiving !== null} onClose={() => setArchiving(null)} title="Arquivar conta?">
        <p className={styles.modalText}>
          “{archiving?.name}” sai da lista e dos totais. Os lançamentos dela continuam guardados, e dá para desarquivar
          quando quiser.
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
