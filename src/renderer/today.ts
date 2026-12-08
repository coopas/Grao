import { useSyncExternalStore } from 'react'
import { todayLocal, type ISODate } from '@shared/dates'
import { queryClient } from './queries'
import { grao } from './api'

// "Hoje" do app inteiro. Vira à meia-noite local; também confere ao voltar à janela (relógio
// acertado, computador que dormiu, fuso trocado) e, por garantia, de hora em hora. Quando o dia
// muda, painel, saldos e listas são relidos (o saldo de hoje passa a contar o que era futuro).
// O processo principal também avisa a virada (depois de gerar as cobranças do dia novo): o aviso só
// confere a data, e como `check` relê apenas quando o dia daqui ainda não virou, os dois relógios
// juntos releem uma vez só.

const MAX_WAIT_MS = 60 * 60 * 1000

let current: ISODate = todayLocal()
let timer: ReturnType<typeof setTimeout> | undefined
let stopMain: (() => void) | undefined
const listeners = new Set<() => void>()

function check(): void {
  const next = todayLocal()
  if (next !== current) {
    current = next
    listeners.forEach((l) => l())
    void queryClient.invalidateQueries()
  }
  schedule()
}

function schedule(): void {
  clearTimeout(timer)
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  // Um segundo depois da meia-noite: um relógio que dispara um pouco antes não perde a virada.
  timer = setTimeout(check, Math.min(midnight.getTime() - now.getTime() + 1000, MAX_WAIT_MS))
}

const onVisible = () => {
  if (document.visibilityState !== 'hidden') check()
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    current = todayLocal()
    schedule()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisible)
    // Sem a ponte (testes de tela com uma ponte parcial), só o relógio daqui.
    stopMain = grao?.events?.onDayChange?.(() => check())
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisible)
      stopMain?.()
      stopMain = undefined
    }
  }
}

/** A data local de hoje (`YYYY-MM-DD`), que muda sozinha quando o dia vira. */
export function useToday(): ISODate {
  // Sem ninguém inscrito o relógio está parado: o valor guardado pode ser de ontem.
  return useSyncExternalStore(subscribe, () => (listeners.size === 0 ? (current = todayLocal()) : current))
}
