import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, ShieldCheck, Smartphone } from 'lucide-react'
import type { LanStatus } from '@shared/api'
import { GENERIC_ERROR, grao } from '../../api'
import { Button } from '../../ui/Button'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import prefs from './Preferencias.module.css'
import styles from './Celular.module.css'

const statusKey = ['lan', 'status'] as const
/** Com a aba aberta, o estado (os celulares conectados) é relido de tempos em tempos. */
const POLL_MS = 3_000

function since(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

/**
 * Configurações › Celular: liga o servidor local e mostra o QR do pareamento. O celular abre o Grão no navegador,
 * na mesma rede Wi-Fi, e trabalha direto nos dados deste computador.
 */
export function Celular() {
  const client = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const status = useQuery({ queryKey: statusKey, queryFn: () => grao.lan.status(), refetchInterval: POLL_MS })

  // O QR muda com o token: a imagem velha não fica na tela depois de sair da aba.
  useEffect(() => () => client.removeQueries({ queryKey: statusKey }), [client])

  async function run(action: () => Promise<LanStatus>): Promise<void> {
    setBusy(true)
    try {
      client.setQueryData(statusKey, await action())
    } catch {
      toast.show(GENERIC_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const lan = status.data
  return (
    <div className={prefs.stack}>
      <section className={prefs.panel} aria-labelledby="lan-titulo">
        <h2 id="lan-titulo" className={prefs.heading}>
          Usar no celular
        </h2>
        <div className={prefs.row}>
          <span className={prefs.icon} aria-hidden>
            <Smartphone size={18} strokeWidth={1.75} />
          </span>
          <div className={prefs.text}>
            <span className={prefs.label}>Abrir o Grão no celular</span>
            <span className={prefs.hint}>
              Com o celular na mesma rede Wi-Fi, ele abre o Grão no navegador e usa os dados deste computador, ao
              vivo. Nada passa pela internet, e o computador precisa estar com o Grão aberto.
            </span>
          </div>
          {lan && (
            <Switch checked={lan.enabled} onChange={(on) => void run(() => grao.lan.setEnabled(on))}>
              {lan.enabled ? 'Ligado' : 'Desligado'}
            </Switch>
          )}
        </div>
        {lan?.error && (
          <p className={styles.error} role="alert">
            {lan.error}
          </p>
        )}
      </section>

      {lan?.running && (
        <section className={prefs.panel} aria-labelledby="lan-parear">
          <h2 id="lan-parear" className={prefs.heading}>
            Parear um celular
          </h2>
          <div className={styles.pair}>
            {lan.qrSvg ? (
              <div className={styles.qr} role="img" aria-label="QR code do endereço do Grão na rede local" dangerouslySetInnerHTML={{ __html: lan.qrSvg }} />
            ) : (
              <p className={prefs.hint}>Sem rede local agora: conecte o computador ao Wi-Fi ou ao cabo.</p>
            )}
            <ol className={styles.steps}>
              <li>Abra a câmera do celular e leia o QR.</li>
              <li>Toque no endereço que aparecer: o Grão abre no navegador.</li>
              <li>Para usar como app, escolha "Adicionar à tela inicial" no menu do navegador.</li>
              {lan.address && (
                <li className={styles.address}>
                  Endereço: <strong>{lan.address}</strong>
                </li>
              )}
            </ol>
          </div>
          <div className={styles.note}>
            <ShieldCheck size={16} strokeWidth={1.75} aria-hidden />
            <span>
              O QR tem uma chave só deste computador: quem não leu o QR não entra. Na primeira vez, o Windows pode
              perguntar se o Grão pode usar a rede: permita em redes privadas.
            </span>
          </div>
          <div className={styles.actions}>
            <Button icon={RefreshCw} disabled={busy} onClick={() => void run(() => grao.lan.rotateToken())}>
              Gerar novo QR
            </Button>
            <span className={prefs.hint}>O QR antigo deixa de valer e os celulares conectados saem.</span>
          </div>
        </section>
      )}

      {lan?.running && (
        <section className={prefs.panel} aria-labelledby="lan-aparelhos">
          <h2 id="lan-aparelhos" className={prefs.heading}>
            Conectados agora
          </h2>
          {lan.clients.length === 0 ? (
            <p className={prefs.hint}>Nenhum celular conectado.</p>
          ) : (
            <ul className={styles.clients}>
              {lan.clients.map((c, i) => (
                <li key={`${c.ip}-${c.since}-${i}`}>
                  <span>{c.ip}</span>
                  <span className={prefs.hint}>desde {since(c.since)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
