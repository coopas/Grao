import { Eye, EyeOff } from 'lucide-react'
import { formatBRL } from '@shared/money'
import { callApi, grao } from '../../api'
import { keys, queryClient, useSetting } from '../../queries'
import { Button } from '../../ui/Button'
import styles from './Invest.module.css'

/** Os valores de Investimentos e do "Meu mês" estão escondidos. */
export function useHidden(): boolean {
  return useSetting('ocultarValores').data === 'sim'
}

/** Um valor em reais, ou o lugar dele com os valores escondidos (o leitor de tela diz "valor oculto"). */
export function Money({ cents, sign, className }: { cents: number; sign?: boolean; className?: string }) {
  const hidden = useHidden()
  const cls = [styles.money, className].filter(Boolean).join(' ')
  if (!hidden) return <span className={cls}>{formatBRL(cents, { sign })}</span>
  return (
    <span className={cls}>
      <span className="visually-hidden">valor oculto</span>
      <span aria-hidden>R$ ••••</span>
    </span>
  )
}

/** "Ocultar valores" / "Mostrar valores", guardado para a próxima vez. */
export function HideToggle() {
  const hidden = useHidden()
  const label = hidden ? 'Mostrar valores' : 'Ocultar valores'
  return (
    <Button
      variant="ghost"
      icon={hidden ? Eye : EyeOff}
      aria-label={label}
      title={label}
      onClick={() => {
        const next = hidden ? 'nao' : 'sim'
        queryClient.setQueryData(keys.setting('ocultarValores'), next)
        void callApi(
          async () => {
            await grao.settings.set('ocultarValores', next)
            return { ok: true, value: undefined }
          },
          { keepUndo: true }
        )
      }}
    />
  )
}
