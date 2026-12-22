import { useState } from 'react'
import { Backup } from '../features/settings/Backup'
import { Bancos } from '../features/settings/Bancos'
import { takeSettingsTab } from '../features/settings/settingsTab'
import { Categorias } from '../features/settings/Categorias'
import { Celular } from '../features/settings/Celular'
import { Etiquetas } from '../features/settings/Etiquetas'
import { Ia } from '../features/settings/Ia'
import { Preferencias } from '../features/settings/Preferencias'
import { isRemote } from '../remote'
import { Segmented } from '../ui/Segmented'
import { ScreenHeader } from './ScreenHeader'
import styles from './Configuracoes.module.css'

const TABS = [
  { value: 'categorias', label: 'Categorias' },
  { value: 'etiquetas', label: 'Etiquetas' },
  { value: 'preferencias', label: 'Preferências' },
  { value: 'bancos', label: 'Bancos' },
  { value: 'backup', label: 'Backup' },
  { value: 'celular', label: 'Celular' },
  { value: 'ia', label: 'IA' }
]

/** Só no computador: baixam arquivos, abrem diálogos e mexem nos servidores dele. */
const PC_ONLY = ['bancos', 'backup', 'celular', 'ia']
const REMOTE_TABS = TABS.filter((t) => !PC_ONLY.includes(t.value))

export function Configuracoes() {
  const remote = isRemote()
  // Outra tela pode ter pedido uma aba (o atalho do campo do banco); no celular, só as dele.
  const [tab, setTab] = useState<string>(() => {
    const asked = takeSettingsTab()
    return asked && (remote ? REMOTE_TABS : TABS).some((t) => t.value === asked) ? asked : 'categorias'
  })
  return (
    <>
      <ScreenHeader
        title="Configurações"
        subtitle={remote ? 'Categorias, etiquetas e preferências' : 'Categorias, etiquetas, preferências, bancos, backup, celular e IA'}
      />
      <div className={styles.tabs}>
        <Segmented options={remote ? REMOTE_TABS : TABS} value={tab} onChange={setTab} label="Seções das configurações" />
      </div>
      {tab === 'categorias' && <Categorias />}
      {tab === 'etiquetas' && <Etiquetas />}
      {tab === 'preferencias' && <Preferencias onOpenBackup={remote ? undefined : () => setTab('backup')} />}
      {tab === 'bancos' && !remote && <Bancos />}
      {tab === 'backup' && !remote && <Backup />}
      {tab === 'celular' && !remote && <Celular />}
      {tab === 'ia' && !remote && <Ia onOpenBackup={() => setTab('backup')} />}
    </>
  )
}
