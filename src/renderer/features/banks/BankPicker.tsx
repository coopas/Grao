import { useMemo } from 'react'
import { Landmark } from 'lucide-react'
import { BANKS } from '@shared/banks'
import { isRemote } from '../../remote'
import { Picker, type PickerOption } from '../../ui/Picker'
import { Button } from '../../ui/Button'
import { openSettings } from '../settings/settingsTab'
import { useAvailableBanks } from './useBanks'
import styles from './BankPicker.module.css'

/** O valor da opção "Nenhum" (o Picker não aceita null como opção). */
const NONE = ''

interface BankPickerProps {
  /** O id do banco, ou null sem banco. */
  value: string | null
  onChange(id: string | null): void
  labelledBy: string
}

/**
 * O banco de uma conta (ou o logo de um cartão): só os bancos com logo baixado, com busca pelo nome e pelos apelidos,
 * e "Nenhum". Sem logos baixados, o aviso para baixar (no PC, com o atalho para Configurações › Bancos).
 */
export function BankPicker({ value, onChange, labelledBy }: BankPickerProps) {
  const available = useAvailableBanks()
  const options = useMemo<PickerOption<string>[]>(
    () => [
      { value: NONE, label: 'Nenhum', icon: Landmark },
      ...BANKS.filter((b) => available.has(b.id)).map((b) => ({
        value: b.id,
        label: b.name,
        art: `bancos/${b.id}` as const,
        icon: Landmark,
        keywords: b.aliases
      }))
    ],
    [available]
  )

  if (available.size === 0) {
    if (isRemote()) return <p className={styles.note}>Baixe os logos nas Configurações do computador para escolher o banco.</p>
    return (
      <div className={styles.empty}>
        <p className={styles.note}>Baixe os logos em Configurações para escolher o banco.</p>
        <Button variant="ghost" onClick={() => openSettings('bancos')}>
          Abrir Configurações
        </Button>
      </div>
    )
  }

  return (
    <Picker
      options={options}
      value={value !== null && available.has(value) ? value : NONE}
      placeholder="Nenhum"
      labelledBy={labelledBy}
      searchable
      searchPlaceholder="Buscar banco"
      onChange={(id) => onChange(id === NONE ? null : id)}
    />
  )
}
