import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import { dateWords } from './recurrenceText'

// As frases de "Mudar o dia ou onde cobra": o que salvar vai fazer, dito antes de salvar. Cada parte é uma frase
// curta e completa; nada de "e… e…" encadeado.

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
/** "dezembro" de uma chave 'AAAA-MM'. */
export const monthName = (month: string): string => MONTH.format(localDate(`${month}-01`))
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
/** "a, b e c". */
const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0])

/** Como a cobrança atrasada entra: paga (conta automática), pendente (espera confirmação) ou no cartão. */
export type LateHow =
  | { kind: 'paga' }
  | { kind: 'pendente' }
  | { kind: 'cartao'; dueDate: ISODate | null; note: string | null }

/** "já paga" · "como pendente já vencida" · "na fatura que vence em 15 de dezembro". */
export function lateWords(how: LateHow, today: ISODate): string {
  if (how.kind === 'paga') return 'já paga'
  if (how.kind === 'pendente') return 'como pendente já vencida'
  return how.dueDate ? `na fatura que vence em ${dateWords(how.dueDate, today)}` : 'na fatura do cartão'
}

/** "R$ 99,90 entra agora com a data de 5 de dezembro, como pendente já vencida." (e, no cartão, o estado da fatura) */
export function lateChargeText(cents: number, date: ISODate, how: LateHow, today: ISODate): string {
  const note = how.kind === 'cartao' && how.note ? ` ${how.note}` : ''
  return `${formatBRL(cents)} entra agora com a data de ${dateWords(date, today)}, ${lateWords(how, today)}.${note}`
}

export interface MoveWords {
  name: string
  today: ISODate
  /** Já houve cobrança (senão a mesma conta fixa só muda, sem encerrar). */
  charged: boolean
  /** Primeira cobrança da nova. */
  start: ISODate
  /** A antiga não é mensal: para depois da última cobrança até hoje, e a nova começa depois de hoje. */
  simple: boolean
  /** Última data da antiga. */
  lastDate: ISODate
  /** A cobrança de hoje já entrou (e é a última da antiga). */
  chargedToday: boolean
  /** A antiga ainda faz esta cobrança, do mês que não tem o dia novo. */
  keepUntil: ISODate | null
  /** O mês que não tem o dia novo; `paused`: a antiga está parada e não o cobraria. */
  shortMonth: { month: string; day: number; paused: boolean } | null
  /** A primeira cobrança da nova é de data passada e entra agora; `why`: o mês que ela cobre sem a pessoa escolher. */
  late: { how: LateHow; why: string | null } | null
  /** Mudanças de valor que passam para a nova; `already`: já valia antes de hoje (a nova segue com esse valor). */
  steps: { fromDate: ISODate; amountCents: number; already: boolean }[]
  /** Conta com prazo: as cobranças que faltam (a nova faz esse número, no dia novo) e a data da última delas. */
  term: { left: number; last: ISODate } | null
  /** Limite de data (não é prazo) que a nova herda. */
  endDate: ISODate | null
  /** Meses ('AAAA-MM') que ficam sem cobrança pela data escolhida à mão. */
  skippedMonths: string[]
  /** Mês que a data escolhida à mão cobraria duas vezes. */
  doubleMonth: { month: string; oldDate: ISODate; newDate: ISODate } | null
}

/** O que salvar faz, em frases curtas. */
export function moveSentences(w: MoveWords): string[] {
  const d = (x: ISODate) => dateWords(x, w.today)
  if (!w.charged) {
    const first = `Ainda não houve cobrança: “${w.name}” só muda, e a primeira passa a ser em ${d(w.start)}.`
    if (!w.term) return [first]
    return [first, w.term.left === 1 ? `Continua com uma cobrança só.` : `Continua com ${w.term.left} cobranças, até ${d(w.term.last)}.`]
  }
  const out: string[] = []
  const kept = 'o que já foi lançado continua'
  if (w.keepUntil && w.shortMonth) {
    out.push(`Ao salvar, “${w.name}” ainda faz a cobrança de ${d(w.keepUntil)} (${monthName(w.shortMonth.month)} não tem dia ${w.shortMonth.day}) e para depois dela; ${kept}.`)
  } else if (w.simple) {
    out.push(`Ao salvar, “${w.name}” para de cobrar depois da última cobrança até hoje; ${kept}.`)
  } else if (w.chargedToday) {
    out.push(`Ao salvar, “${w.name}” para de cobrar depois de hoje (a cobrança de hoje já entrou e fica); ${kept}.`)
  } else {
    out.push(`Ao salvar, “${w.name}” para de cobrar depois de ${d(w.lastDate)}; ${kept}.`)
  }

  if (w.late) {
    out.push(`A nova, com estes dados, começa com a cobrança de ${d(w.start)}, que entra agora ${lateWords(w.late.how, w.today)}.`)
    if (w.late.how.kind === 'cartao' && w.late.how.note) out.push(w.late.how.note)
    if (w.late.why) out.push(`Assim ${w.late.why} não fica sem cobrança.`)
  } else {
    out.push(`A nova, com estes dados, começa a cobrar em ${d(w.start)}.`)
  }
  if (w.shortMonth && !w.keepUntil) {
    const month = capital(monthName(w.shortMonth.month))
    out.push(`${month} fica sem cobrança: não tem dia ${w.shortMonth.day}${w.shortMonth.paused ? ` e “${w.name}” está pausada` : ''}.`)
  }

  const already = w.steps.filter((s) => s.already)
  const ahead = w.steps.filter((s) => !s.already)
  const parts: string[] = []
  if (already.length) parts.push(`segue já com o valor de ${formatBRL(already[already.length - 1].amountCents)}`)
  if (ahead.length === 1) parts.push(`mantém a mudança de valor marcada para ${d(ahead[0].fromDate)} (${formatBRL(ahead[0].amountCents)})`)
  if (ahead.length > 1) parts.push(`mantém as mudanças de valor marcadas para ${listed(ahead.map((s) => `${d(s.fromDate)} (${formatBRL(s.amountCents)})`))}`)
  if (w.term) {
    parts.push(
      w.term.left === 1
        ? `faz a última cobrança que falta e termina depois dela`
        : `faz as ${w.term.left} cobranças que faltam, até ${d(w.term.last)}`
    )
  } else if (w.endDate) parts.push(`termina, como a antiga, depois de ${d(w.endDate)}`)
  if (parts.length === 2 && ahead.length <= 1) out.push(`${capital(parts[0])} e ${parts[1]}.`)
  else for (const p of parts) out.push(`${capital(p)}.`)

  if (w.skippedMonths.length) {
    const names = w.skippedMonths.map(monthName)
    out.push(`${capital(listed(names))} ${names.length === 1 ? 'fica' : 'ficam'} sem cobrança.`)
  }
  if (w.doubleMonth) {
    out.push(
      `${capital(monthName(w.doubleMonth.month))} fica com duas cobranças: a de ${d(w.doubleMonth.oldDate)}, da antiga, e a de ${d(w.doubleMonth.newDate)}, da nova.`
    )
  }
  return out
}
