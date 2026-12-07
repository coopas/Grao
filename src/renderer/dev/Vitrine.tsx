import { useState } from 'react'
import { Bus, Briefcase, Plus, ShoppingCart, Utensils } from 'lucide-react'
import type { ArtKey } from '@shared/art-manifest'
import { formatBRL } from '@shared/money'
import { ScreenHeader } from '../screens/ScreenHeader'
import { Art } from '../ui/Art'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { Drawer } from '../ui/Drawer'
import { Modal } from '../ui/Modal'
import { MoneyInput } from '../ui/MoneyInput'
import { RollingNumber } from '../ui/RollingNumber'
import { Segmented } from '../ui/Segmented'
import { useToast } from '../ui/Toast'
import { useMotionPrefs } from '../ui/motion'
import styles from './Vitrine.module.css'

// Vitrine de desenvolvimento (abre com `?vitrine` na URL, nunca entra no build de produção):
// mostra os componentes dentro da casca para comparar com as referências.

const PERIODS = [
  { value: 'dia', label: 'Dia' },
  { value: 'semana', label: 'Semana' },
  { value: 'mes', label: 'Mês' }
]

const DATA: Record<string, [number, number, number]> = {
  dia: [1248000, 0, 8640],
  semana: [1248000, 125000, 74210],
  mes: [1248000, 620000, 391000]
}

const ROWS: { art: ArtKey; icon: typeof ShoppingCart; name: string; note: string; cents: number }[] = [
  { art: 'categorias/mercado', icon: ShoppingCart, name: 'Mercado', note: 'Hoje · Nubank', cents: -8640 },
  { art: 'categorias/transporte', icon: Bus, name: 'Uber', note: 'Ontem · Crédito', cents: -2390 },
  { art: 'categorias/restaurante', icon: Utensils, name: 'Almoço', note: '5 dez · Itaú', cents: -4200 },
  { art: 'categorias/salario', icon: Briefcase, name: 'Salário', note: '5 dez · Itaú', cents: 620000 }
]

export function Vitrine() {
  const [period, setPeriod] = useState('dia')
  const [drawer, setDrawer] = useState(false)
  const [modal, setModal] = useState(false)
  const [amount, setAmount] = useState<number | null>(null)
  const toast = useToast()
  const { reduceMotion, setReduceMotion } = useMotionPrefs()
  const [saldo, entradas, saidas] = DATA[period]

  return (
    <>
      <ScreenHeader
        title="Vitrine"
        subtitle="Componentes da base visual"
        actions={
          <>
            <Segmented options={PERIODS} value={period} onChange={setPeriod} label="Período" />
            <Button variant="primary" icon={Plus} onClick={() => setDrawer(true)} data-shot="drawer">
              Lançar
            </Button>
          </>
        }
      />

      <div className={styles.grid}>
        <Card label="Saldo total" className={styles.wide}>
          <RollingNumber cents={saldo} />
        </Card>
        <Card label="Entradas">
          <RollingNumber cents={entradas} className={styles.figure} />
        </Card>
        <Card label="Saídas">
          <RollingNumber cents={saidas} className={styles.figure} />
        </Card>
      </div>

      <div className={styles.two}>
        <Card label="Últimos lançamentos">
          <ul className={styles.rows}>
            {ROWS.map((row) => (
              <li key={row.name} className={styles.row}>
                <Art name={row.art} size={36} fallbackIcon={row.icon} label={row.name} />
                <div className={styles.rowText}>
                  <span>{row.name}</span>
                  <small>{row.note}</small>
                </div>
                <span className={row.cents > 0 ? styles.positive : styles.amount}>
                  {formatBRL(row.cents, { sign: true })}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card label="Ações">
          <div className={styles.actions}>
            <Button onClick={() => setModal(true)} data-shot="modal">
              Abrir modal
            </Button>
            <Button
              variant="ghost"
              onClick={() => toast.show('Lançamento excluído', { label: 'Desfazer', run: () => {} })}
              data-shot="toast"
            >
              Mostrar aviso
            </Button>
            <Button variant="ghost" onClick={() => setReduceMotion(!reduceMotion)} data-shot="reduzir">
              Reduzir movimento: {reduceMotion ? 'ligado' : 'desligado'}
            </Button>
          </div>
        </Card>
      </div>

      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Novo lançamento">
        <div className={styles.form}>
          <label className={styles.fieldLabel} htmlFor="vitrine-valor">
            Valor
          </label>
          <MoneyInput id="vitrine-valor" valueCents={amount} onChange={setAmount} />
          <span className={styles.fieldLabel}>Categoria</span>
          <div className={styles.chips}>
            {ROWS.slice(0, 3).map((row) => (
              <span key={row.name} className={styles.chip}>
                <Art name={row.art} size={28} fallbackIcon={row.icon} label={row.name} />
                {row.name}
              </span>
            ))}
          </div>
          <div className={styles.formActions}>
            <Button variant="ghost" onClick={() => setDrawer(false)}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={() => setDrawer(false)}>
              Salvar
            </Button>
          </div>
        </div>
      </Drawer>

      <Modal open={modal} onClose={() => setModal(false)} title="Excluir lançamento?">
        <p className={styles.modalText}>“Mercado”, de R$ 86,40, sai da lista e do saldo. Dá para desfazer logo depois.</p>
        <div className={styles.formActions}>
          <Button variant="ghost" onClick={() => setModal(false)}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={() => setModal(false)}>
            Excluir
          </Button>
        </div>
      </Modal>
    </>
  )
}
