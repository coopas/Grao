import { useEffect } from 'react'
import { callApi, grao } from '../../api'
import { parsePref, setThemePref, type ThemePref } from '../../theme'

/**
 * Lê o tema salvo no banco e corrige a tela (e o espelho) se diferir do espelho. Fica na raiz do app, como
 * `SavedMotionPref`.
 */
export function SavedThemePref() {
  useEffect(() => {
    let current = true
    grao.settings
      .get('tema')
      .then((value) => {
        if (current) setThemePref(parsePref(value))
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])
  return null
}

/** Grava o tema; o resultado vem no formato de qualquer outra gravação. */
export function saveThemePref(value: ThemePref) {
  return callApi(async () => {
    await grao.settings.set('tema', value)
    return { ok: true as const, value: undefined }
  }, { keepUndo: true })
}
