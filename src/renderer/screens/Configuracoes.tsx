import { useState } from 'react'
import { Backup } from '../features/settings/Backup'
import { Categorias } from '../features/settings/Categorias'
import { Etiquetas } from '../features/settings/Etiquetas'
import { Preferencias } from '../features/settings/Preferencias'
import { Segmented } from '../ui/Segmented'
import { ScreenHeader } from './ScreenHeader'
import styles from './Configuracoes.module.css'

const TABS = [
  { value: 'categorias', label: 'Categorias' },
  { value: 'etiquetas', label: 'Etiquetas' },
  { value: 'preferencias', label: 'Preferências' },
  { value: 'backup', label: 'Backup' }
]

export function Configuracoes() {
  const [tab, setTab] = useState('categorias')
  return (
    <>
      <ScreenHeader title="Configurações" subtitle="Categorias, etiquetas, preferências e backup" />
      <div className={styles.tabs}>
        <Segmented options={TABS} value={tab} onChange={setTab} label="Seções das configurações" />
      </div>
      {tab === 'categorias' && <Categorias />}
      {tab === 'etiquetas' && <Etiquetas />}
      {tab === 'preferencias' && <Preferencias onOpenBackup={() => setTab('backup')} />}
      {tab === 'backup' && <Backup />}
    </>
  )
}
