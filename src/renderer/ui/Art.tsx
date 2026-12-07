import { useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ART, type ArtKey } from '@shared/art-manifest'
import styles from './Art.module.css'

const PASTELS = 6

/** Tom pastel fixo por arte, para o substituto não mudar de cor entre aberturas. */
function pastelFor(name: string): string {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return `var(--pastel-${(hash % PASTELS) + 1})`
}

export function artUrl(name: ArtKey): string {
  return `grao-art://art/${ART[name]}`
}

interface ArtProps {
  name: ArtKey
  size: number
  fallbackIcon: LucideIcon
  label: string
  className?: string
}

/**
 * Arte 3D do manifesto. Se o arquivo não existir, mostra um círculo pastel com
 * o ícone de linha, no mesmo tamanho (sem salto de layout). Para o Nino, um círculo
 * neutro com a inicial.
 */
export function Art({ name, size, fallbackIcon: Icon, label, className }: ArtProps) {
  const [failedName, setFailedName] = useState<ArtKey | null>(null)
  const box = { width: size, height: size }

  if (failedName === name && name.startsWith('nino/')) {
    // O Nino ausente vira um círculo neutro com a inicial (assets/art/LEIAME.md).
    return (
      <span
        role="figure"
        aria-label={label}
        className={[styles.fallback, styles.initial, className].filter(Boolean).join(' ')}
        style={{ ...box, fontSize: Math.round(size * 0.42) }}
      >
        <span aria-hidden>N</span>
      </span>
    )
  }

  if (failedName === name) {
    return (
      <span
        role="figure"
        aria-label={label}
        className={[styles.fallback, className].filter(Boolean).join(' ')}
        style={{ ...box, background: pastelFor(name) }}
      >
        <Icon size={Math.max(12, Math.round(size * 0.46))} strokeWidth={size >= 96 ? 1.25 : 1.6} aria-hidden />
      </span>
    )
  }

  return (
    <img
      src={artUrl(name)}
      alt={label}
      width={size}
      height={size}
      draggable={false}
      className={[styles.image, className].filter(Boolean).join(' ')}
      style={box}
      onError={() => setFailedName(name)}
    />
  )
}
