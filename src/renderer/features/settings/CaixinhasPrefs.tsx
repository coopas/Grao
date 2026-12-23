import { useId } from 'react'
import { PiggyBank } from 'lucide-react'
import type { SettingKey } from '@shared/api'
import { callApi, grao } from '../../api'
import { invalidateAll, keys, queryClient, useSetting } from '../../queries'
import { isRemote } from '../../remote'
import { MoneyInput } from '../../ui/MoneyInput'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import own from '../invest/Invest.module.css'
import styles from './Preferencias.module.css'

/** Guarda uma preferência: vale na hora; se a gravação falhar, volta e avisa. */
function useSavePreference() {
  const toast = useToast()
  return async (key: SettingKey, value: string): Promise<void> => {
    const before = queryClient.getQueryData(keys.setting(key))
    queryClient.setQueryData(keys.setting(key), value)
    const result = await callApi(
      async () => {
        await grao.settings.set(key, value)
        return { ok: true as const, value: undefined }
      },
      { keepUndo: true }
    )
    if (!result.ok) {
      queryClient.setQueryData(keys.setting(key), before)
      return toast.show(result.error)
    }
    await invalidateAll()
  }
}

const toCents = (text: string | null | undefined): number | null => (text && /^\d{1,12}$/.test(text) && Number(text) > 0 ? Number(text) : null)

/** Um valor em reais guardado ao sair do campo. */
function MoneyPreference({ setting, label, hint }: { setting: SettingKey; label: string; hint: string }) {
  const id = useId()
  const save = useSavePreference()
  const { data, isFetched } = useSetting(setting)
  const saved = toCents(data)
  let typed = saved
  return (
    <div className={own.field} onBlur={() => typed !== saved && void save(setting, typed === null ? '' : String(typed))}>
      <label htmlFor={id} className={own.label}>
        {label}
      </label>
      {isFetched && (
        <MoneyInput
          id={id}
          valueCents={saved}
          allowZero
          onChange={(cents, state) => {
            typed = state === 'invalido' ? saved : cents || null
          }}
        />
      )}
      <p className={own.hint}>{hint}</p>
    </div>
  )
}

/** Configurações › Preferências: o "Meu mês", os avisos e a busca do CDI. */
export function CaixinhasPrefs() {
  const save = useSavePreference()
  const horizon = useSetting('horizonteLivre').data === 'proxima-renda' ? 'proxima-renda' : 'mes'
  const alerts = useSetting('avisosInvestimentos').data !== 'nao'
  const cdi = useSetting('atualizarCdi').data !== 'nao'
  const flag = (on: boolean) => (on ? 'sim' : 'nao')
  return (
    <section className={styles.panel} aria-labelledby="pref-caixinhas">
      <h2 id="pref-caixinhas" className={styles.heading}>
        Meu mês e investimentos
      </h2>
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden>
          <PiggyBank size={18} strokeWidth={1.75} />
        </span>
        <div className={styles.text}>
          <span className={styles.label}>Livre para gastar até</span>
          <span className={styles.hint}>As contas e os aportes até essa data saem do livre. Sem renda prevista, vale o fim do mês.</span>
        </div>
        <Segmented
          label="Livre para gastar até"
          options={[
            { value: 'mes', label: 'Fim do mês' },
            { value: 'proxima-renda', label: 'Próxima renda' }
          ]}
          value={horizon}
          onChange={(v) => void save('horizonteLivre', v)}
        />
      </div>
      <div className={own.prefs}>
        <MoneyPreference setting="margemProtegida" label="Margem protegida" hint="Um valor que nunca aparece como livre. Em branco: nenhuma." />
        <MoneyPreference setting="gastoEssencial" label="Gasto essencial por mês" hint="Para medir a reserva em meses. Em branco: a média dos últimos 3 meses." />
        <Switch checked={alerts} onChange={(v) => void save('avisosInvestimentos', flag(v))}>
          Mostrar avisos de aportes, vencimentos e metas
        </Switch>
        {!isRemote() && (
          <>
            <Switch checked={cdi} onChange={(v) => void save('atualizarCdi', flag(v))}>
              Buscar o CDI pela internet
            </Switch>
            <p className={own.hint}>
              Só com uma caixinha que rende pelo CDI. O pedido ao Banco Central leva apenas o número da série e as datas: nenhum valor, nome ou conta sai do computador.
            </p>
          </>
        )}
      </div>
    </section>
  )
}
