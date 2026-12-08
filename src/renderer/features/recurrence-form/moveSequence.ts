import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { AmountStep, RecurrenceInput } from '@shared/types'
import { callApi, grao } from '../../api'
import { invalidateAll } from '../../queries'
import { dateWords } from './recurrenceText'

// "Mudar o dia ou onde cobra" em passos guardados: encerra a antiga, cria a nova e passa para ela as mudanças
// de valor já marcadas. Cada passo feito fica anotado no próprio pedido: tentar de novo continua exatamente de
// onde parou, nunca repete um passo que deu certo (nem cria a nova duas vezes).

export interface MoveJob {
  id: number
  name: string
  /** Última data da antiga (`end`). */
  lastDate: ISODate
  input: RecurrenceInput
  /** Mudanças de valor da antiga depois do início da nova, a passar com `changeAmount`. */
  steps: AmountStep[]
  ended: boolean
  createdId: number | null
  stepsDone: number
  running: boolean
}

export type MoveResult = { ok: true } | { ok: false; stage: 'end' | 'create' | 'steps' | 'busy'; error: string; codes?: string[] }

export function moveJob(id: number, name: string, lastDate: ISODate, input: RecurrenceInput, steps: AmountStep[]): MoveJob {
  return { id, name, lastDate, input, steps, ended: false, createdId: null, stepsDone: 0, running: false }
}

export const moveFinished = (job: MoveJob) => job.createdId !== null && job.stepsDone >= job.steps.length

export async function runMove(job: MoveJob): Promise<MoveResult> {
  if (job.running) return { ok: false, stage: 'busy', error: '' }
  job.running = true
  try {
    if (!job.ended) {
      const ended = await callApi(() => grao.recurrences.end(job.id, job.lastDate))
      if (!ended.ok) return { ok: false, stage: 'end', error: ended.error, codes: ended.codes }
      job.ended = true
    }
    if (job.createdId === null) {
      const created = await callApi(() => grao.recurrences.create(job.input))
      if (!created.ok) return { ok: false, stage: 'create', error: created.error, codes: created.codes }
      job.createdId = created.value.id
    }
    while (job.stepsDone < job.steps.length) {
      const step = job.steps[job.stepsDone]
      const id = job.createdId
      const changed = await callApi(() => grao.recurrences.changeAmount(id, step.fromDate, step.amountCents))
      if (!changed.ok) return { ok: false, stage: 'steps', error: changed.error, codes: changed.codes }
      job.stepsDone += 1
    }
    return { ok: true }
  } finally {
    job.running = false
  }
}

const lastWords = (job: MoveJob, today: ISODate) => (job.lastDate === today ? 'hoje' : dateWords(job.lastDate, today))

/** "“Internet” agora cobra a partir de 20 de dezembro" */
export const moveDoneText = (job: MoveJob, today: ISODate) =>
  `“${job.name}” agora cobra a partir de ${dateWords(job.input.startDate, today)}`

/** Como ficou, quando um passo falhou depois de a antiga ser encerrada. */
export function moveStateText(job: MoveJob, error: string, today: ISODate): string {
  if (job.createdId === null) {
    return `“${job.name}” já foi encerrada (nada mais é cobrado por ela depois de ${lastWords(job, today)}), mas a nova ainda não foi criada: ${error} Até criar a nova, nada é cobrado.`
  }
  const step = job.steps[job.stepsDone]
  return `A nova “${job.name}” já cobra a partir de ${dateWords(job.input.startDate, today)}, mas a mudança de valor marcada para ${dateWords(step.fromDate, today)} (${formatBRL(step.amountCents)}) ainda não passou para ela: ${error} Até passar, ela continua com o valor de hoje.`
}

export const moveRetryLabel = (job: MoveJob) => (job.createdId === null ? 'Criar a nova agora' : 'Passar a mudança de valor agora')

/**
 * A gaveta fechou no meio do caminho: um aviso diz como ficou e oferece completar. Se completar falhar de novo,
 * o aviso volta (com o mesmo pedido, que lembra o que já foi feito).
 */
export function offerMoveRetry(job: MoveJob, toast: { show(message: string, action?: { label: string; run(): void }): void }, today: ISODate): void {
  const message =
    job.createdId === null ? `“${job.name}” foi encerrada e a nova não foi criada` : `A mudança de valor de “${job.name}” não passou para a nova`
  toast.show(message, {
    label: job.createdId === null ? 'Criar a nova' : 'Passar a mudança',
    run() {
      void (async () => {
        const result = await runMove(job)
        await invalidateAll()
        if (result.ok) toast.show(moveDoneText(job, today))
        else if (result.stage !== 'busy') offerMoveRetry(job, toast, today)
      })()
    }
  })
}
