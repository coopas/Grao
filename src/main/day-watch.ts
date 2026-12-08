import { todayLocal, type ISODate } from '@shared/dates'

/** Mesmo com o relógio do sistema mudado (ou o computador acordando) a data é conferida pelo menos de hora em hora. */
const MAX_WAIT_MS = 60 * 60 * 1000

export type DayWatch = (() => void) & {
  /** Confere a data agora (ao acordar o computador, por exemplo) e reprograma o relógio. */
  check(): void
}

/**
 * Chama `onDayChange` quando a data local muda (timer até a meia-noite + 1 s, no máximo de hora em hora,
 * e a cada `check()`). Avisa uma vez por mudança, também se o relógio pular dias ou voltar. O timer não
 * segura o processo vivo. Devolve o "parar" (com `check`).
 */
export function startDayWatch(onDayChange: (today: ISODate) => void, now: () => Date = () => new Date()): DayWatch {
  let current = todayLocal(now())
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  function schedule(): void {
    clearTimeout(timer)
    if (stopped) return
    const n = now()
    const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1)
    // Um segundo depois da meia-noite: um relógio que dispara um pouco antes não perde a virada.
    const wait = Math.max(1000, Math.min(midnight.getTime() - n.getTime() + 1000, MAX_WAIT_MS))
    timer = setTimeout(check, wait)
    ;(timer as { unref?: () => void }).unref?.()
  }

  function check(): void {
    if (stopped) return
    const next = todayLocal(now())
    if (next !== current) {
      current = next
      try {
        onDayChange(next)
      } catch (e) {
        console.error('virada do dia:', e)
      }
    }
    schedule()
  }

  schedule()
  const stop = () => {
    stopped = true
    clearTimeout(timer)
  }
  return Object.assign(stop, { check })
}
