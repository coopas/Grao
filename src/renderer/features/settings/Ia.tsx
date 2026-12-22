import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, PencilLine, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import type { AiStatus } from '@shared/api'
import { GENERIC_ERROR, grao } from '../../api'
import { Button } from '../../ui/Button'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { claudeCodeCommand, claudeDesktopConfig, lastAccessText } from './iaText'
import prefs from './Preferencias.module.css'
import celular from './Celular.module.css'
import styles from './Ia.module.css'

const statusKey = ['ai', 'status'] as const
/** Com a aba aberta, o último acesso é relido de tempos em tempos. */
const POLL_MS = 5_000

const LEVELS = [
  { value: 'consultar', label: 'Só consultar' },
  { value: 'alterar', label: 'Consultar e alterar' }
]

/**
 * Configurações › IA: libera o acesso de um programa de IA (Claude Code, Claude Desktop) aos dados deste computador e
 * mostra como conectar. Só no PC.
 */
export function Ia({ onOpenBackup }: { onOpenBackup(): void }) {
  const client = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const ai = grao.ai
  const { data } = useQuery({
    queryKey: statusKey,
    queryFn: () => ai!.status(),
    refetchInterval: POLL_MS,
    enabled: ai !== undefined
  })
  if (!ai || !data) return null

  async function run(action: () => Promise<AiStatus>, done?: string): Promise<void> {
    setBusy(true)
    try {
      client.setQueryData(statusKey, await action())
      if (done) toast.show(done)
    } catch {
      toast.show(GENERIC_ERROR)
    } finally {
      setBusy(false)
    }
  }

  async function copy(text: string, done: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      toast.show(done)
    } catch {
      toast.show('Não deu para copiar. Selecione o texto e use Ctrl+C.')
    }
  }

  const command = claudeCodeCommand(data.command)
  const config = claudeDesktopConfig(data.command)
  return (
    <div className={prefs.stack}>
      <section className={prefs.panel} aria-labelledby="ia-titulo">
        <h2 id="ia-titulo" className={prefs.heading}>
          Usar com IA
        </h2>
        <div className={prefs.row} role="group" aria-label="Acesso da IA">
          <span className={prefs.icon} aria-hidden>
            <Sparkles size={18} strokeWidth={1.75} />
          </span>
          <div className={prefs.text}>
            <span className={prefs.label}>Permitir que uma IA use o Grão</span>
            <span className={prefs.hint}>
              Um programa de IA neste computador, como o Claude, consulta os seus dados quando você pede: analisa gastos,
              simula uma compra, confere faturas.
            </span>
          </div>
          <Switch checked={data.enabled} onChange={(on) => void run(() => ai.setEnabled(on))}>
            {data.enabled ? 'Ligado' : 'Desligado'}
          </Switch>
        </div>
        {data.error && (
          <p className={celular.error} role="alert">
            {data.error}
          </p>
        )}
        <div className={celular.note}>
          <ShieldCheck size={16} strokeWidth={1.75} aria-hidden />
          <span>
            O que a IA consulta vai para a empresa dela pela internet, como tudo o que você escreve na conversa: valores,
            descrições e nomes. Com o acesso desligado, nada sai do Grão.
          </span>
        </div>
      </section>

      {data.enabled && (
        <>
          <section className={prefs.panel} aria-labelledby="ia-nivel">
            <h2 id="ia-nivel" className={prefs.heading}>
              O que ela pode fazer
            </h2>
            <div className={prefs.row}>
              <span className={prefs.icon} aria-hidden>
                <PencilLine size={18} strokeWidth={1.75} />
              </span>
              <div className={prefs.text}>
                <span className={prefs.label}>{data.write ? 'Consultar e alterar' : 'Só consultar'}</span>
                <span className={prefs.hint}>
                  {data.write
                    ? 'A IA também lança, edita e exclui. Antes de excluir, o Grão mostra uma prévia a ela e pede a sua confirmação.'
                    : 'A IA lê e analisa, mas não muda nada.'}{' '}
                  Depois de trocar, reconecte o Grão na IA para a lista de ferramentas mudar.
                </span>
              </div>
              <Segmented
                options={LEVELS}
                value={data.write ? 'alterar' : 'consultar'}
                onChange={(v) => void run(() => ai.setWrite(v === 'alterar'))}
                label="O que a IA pode fazer"
              />
            </div>
            {data.write && (
              <div className={styles.copyNote}>
                <span className={prefs.hint}>
                  A primeira alteração do dia guarda antes uma cópia dos dados. Alguns programas de IA não sabem perguntar a
                  você: neles, é a própria IA que diz que você confirmou.
                </span>
                <Button variant="ghost" onClick={onOpenBackup}>
                  Ver as cópias
                </Button>
              </div>
            )}
          </section>

          <section className={prefs.panel} aria-labelledby="ia-conectar">
            <h2 id="ia-conectar" className={prefs.heading}>
              Conectar
            </h2>
            <div className={styles.way}>
              <span className={prefs.label}>Claude Code</span>
              <span className={prefs.hint}>Rode este comando uma vez no terminal:</span>
              <pre className={styles.code}>{command}</pre>
              <Button icon={Copy} onClick={() => void copy(command, 'Comando copiado')}>
                Copiar comando
              </Button>
            </div>
            <div className={styles.way}>
              <span className={prefs.label}>Claude Desktop</span>
              <span className={prefs.hint}>
                Em Configurações › Desenvolvedor › Editar configuração, cole isto no arquivo e abra o Claude de novo. Se o
                arquivo já tiver “mcpServers”, junte só a parte “grao”.
              </span>
              <pre className={styles.code}>{config}</pre>
              <Button icon={Copy} onClick={() => void copy(config, 'Configuração copiada')}>
                Copiar configuração
              </Button>
            </div>
            <p className={prefs.hint}>
              {data.opensApp
                ? 'Se o Grão estiver fechado, a IA o abre só no ícone perto do relógio.'
                : 'O Grão precisa estar aberto para a IA usar.'}{' '}
              Quando o Grão se atualiza, a conexão cai: reconecte na IA. Se você mudar o Grão portátil de pasta, conecte de
              novo com o comando daqui.
            </p>
          </section>

          <section className={prefs.panel} aria-labelledby="ia-outros">
            <h2 id="ia-outros" className={prefs.heading}>
              Outros programas
            </h2>
            <p className={prefs.hint}>
              Para um programa que conecta por endereço (MCP por HTTP): use o endereço abaixo e a chave como “Bearer token”.
              Só funciona neste computador. Quem tem a chave usa os seus dados: não a mostre a ninguém.
            </p>
            <pre className={styles.code}>{data.url}</pre>
            <div className={celular.actions}>
              <Button icon={Copy} onClick={() => void copy(data.key, 'Chave copiada')}>
                Copiar chave
              </Button>
              <Button
                icon={RefreshCw}
                disabled={busy}
                onClick={() => void run(() => ai.rotateKey(), 'Chave nova. A antiga deixou de valer.')}
              >
                Gerar nova chave
              </Button>
            </div>
          </section>

          <p className={prefs.hint}>{lastAccessText(data.lastAccess)}</p>
        </>
      )}
    </div>
  )
}
