import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import buttonStyles from './Button.module.css'
import styles from './ErrorBoundary.module.css'

/** Manda um erro da página para o `grao.log`. Nunca rejeita: sem ponte (ou com ela quebrada), não faz nada. */
export function reportError(where: string, error: unknown): void {
  const text = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error)
  try {
    void window.grao?.log?.report(`${where}: ${text}`).catch(() => {})
  } catch {
    // Sem ponte: nada a fazer.
  }
}

/** Liga o relato dos erros soltos (exceções fora do React e promessas rejeitadas sem `catch`). */
export function reportUncaught(target: Window): void {
  target.addEventListener('error', (event) => reportError('erro solto', event.error ?? event.message))
  target.addEventListener('unhandledrejection', (event) => reportError('promessa rejeitada', event.reason))
}

interface State {
  failed: boolean
}

/**
 * Sem isto, um erro ao desenhar uma tela desmontava o app inteiro e deixava só o fundo, sem aviso. Aqui o erro vai
 * para o log e a tela mostra o que aconteceu, com um botão para recarregar. Os dados não são afetados.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError('tela', `${error.name}: ${error.message}\n${error.stack ?? ''}\n${info.componentStack ?? ''}`)
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className={styles.page} role="alert">
        <div className={styles.box}>
          <h1 className={styles.title}>Algo deu errado nesta tela</h1>
          <p className={styles.text}>Seus dados estão salvos. Recarregue para voltar ao app.</p>
          <button type="button" className={[buttonStyles.button, buttonStyles.primary].join(' ')} onClick={() => window.location.reload()}>
            <RefreshCw size={17} strokeWidth={1.75} aria-hidden />
            Recarregar
          </button>
        </div>
      </div>
    )
  }
}
