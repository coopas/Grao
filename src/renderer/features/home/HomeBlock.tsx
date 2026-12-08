import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import styles from './Home.module.css'

/** O estado da leitura de um bloco: cada bloco carrega e falha sozinho (uma falha não apaga a tela). */
export interface BlockState {
  pending: boolean
  failed: boolean
  /**
   * "Tentar de novo". Sem ele, o bloco só diz que não carregou: os blocos que leem a mesma consulta mostram
   * um aviso com o botão só no primeiro (uma falha, um botão).
   */
  retry?: () => void
}

/** De uma consulta do React Query: falhou sem dado nenhum para mostrar. */
export function blockState(query: { isPending: boolean; isError: boolean; data?: unknown; refetch(): unknown }): BlockState {
  return { pending: query.isPending && !query.isError, failed: query.isError && query.data === undefined, retry: () => void query.refetch() }
}

/** O cabeçalho de um bloco: título à esquerda, período ou ação à direita. */
export function BlockHead({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className={styles.head}>
      <h2 className={styles.title}>{title}</h2>
      {hint && <span className={styles.hint}>{hint}</span>}
      {action}
    </div>
  )
}

/** "Ver todos →", "Ver no calendário →": o caminho para a tela inteira, no canto do cabeçalho. */
export function MoreLink({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return (
    <button type="button" className={styles.more} onClick={onClick}>
      {children}
      <ArrowRight size={14} strokeWidth={1.75} aria-hidden />
    </button>
  )
}

interface HomeBlockProps {
  title: string
  id?: string
  hint?: string
  action?: ReactNode
  className?: string
  state: BlockState
  children?: ReactNode
}

/**
 * Um bloco do Início: o cabeçalho e o conteúdo. Enquanto carrega, o lugar fica guardado (a altura mínima do
 * bloco, sem pulo quando chega); se falhou, o aviso com "Tentar de novo" no lugar do conteúdo.
 */
export function HomeBlock({ title, id, hint, action, className, state, children }: HomeBlockProps) {
  return (
    <Card id={id} className={[styles.block, className].filter(Boolean).join(' ')} aria-busy={state.pending || undefined}>
      <BlockHead title={title} hint={hint} action={state.failed || state.pending ? undefined : action} />
      {state.failed ? (
        state.retry ? (
          <div className={styles.failed} role="alert">
            <p>Não foi possível carregar.</p>
            <Button variant="secondary" className={styles.retry} onClick={state.retry}>
              Tentar de novo
            </Button>
          </div>
        ) : (
          <div className={styles.failed}>
            <p>Não carregou (o “Tentar de novo” está em Saldo total).</p>
          </div>
        )
      ) : state.pending ? (
        <div className={styles.pending} aria-hidden />
      ) : (
        children
      )}
    </Card>
  )
}
