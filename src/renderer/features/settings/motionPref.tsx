import { useEffect } from 'react'
import { callApi, grao } from '../../api'
import { useMotionPrefs } from '../../ui/motion'

/**
 * Lê o ajuste "Reduzir movimento" salvo e o aplica no provedor. Fica na raiz do app (não na tela
 * de Configurações) para valer desde a abertura, antes de qualquer tela ser visitada.
 */
export function SavedMotionPref() {
  const { setReduceMotion } = useMotionPrefs()
  useEffect(() => {
    let current = true
    grao.settings
      .get('reduzirMovimento')
      .then((value) => {
        if (current) setReduceMotion(value === 'true')
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [setReduceMotion])
  return null
}

/** Grava o ajuste; o resultado vem no formato de qualquer outra gravação. */
export function saveReduceMotion(value: boolean) {
  return callApi(async () => {
    await grao.settings.set('reduzirMovimento', String(value))
    return { ok: true as const, value: undefined }
  }, { keepUndo: true })
}
