import type { ISODate } from '@shared/dates'
import type { InvestEvent, Occurrence, Position, RefreshOutcome, Simulation } from '@shared/invest'
import { shortDate } from '@core/invest'
import { formatPercentBp } from '@core/planning'

// As frases das caixinhas, num lugar só. Regra: o que o Grão não sabe é dito com o motivo, nunca como zero.

export const PRODUCT: Record<Position['product'], string> = { manual: 'Saldo manual', cdb: 'CDB', rdb: 'RDB' }

/** "CDB · 110% do CDI" ou "Saldo manual". */
export function productText(p: Pick<Position, 'product' | 'cdiBp'>): string {
  return p.cdiBp === null ? PRODUCT[p.product] : `${PRODUCT[p.product]} · ${formatPercentBp(p.cdiBp)} do CDI`
}

/** Quando dá para resgatar. */
export function liquidityText(p: Pick<Position, 'liquidity' | 'graceDays' | 'maturity' | 'settleDays'>, today: ISODate): string {
  const rule =
    p.liquidity === 'diaria'
      ? 'Resgate a qualquer dia'
      : p.liquidity === 'carencia'
        ? `Resgate depois de ${p.graceDays ?? 0} dias de cada aplicação`
        : `Resgate só no vencimento${p.maturity ? ` (${shortDate(p.maturity, today)})` : ''}`
  return p.settleDays === 0 ? rule : `${rule} · cai em ${p.settleDays} ${p.settleDays === 1 ? 'dia útil' : 'dias úteis'}`
}

/** A situação do valor mostrado. */
export function statusText(p: Position, today: ISODate): string {
  const until = p.lastRateDate ? ` · cálculo até ${shortDate(p.lastRateDate, today)}` : ''
  switch (p.status) {
    case 'manual':
      return p.lastCheck ? `Conferido em ${shortDate(p.lastCheck.date, today)}` : 'Saldo dos lançamentos'
    case 'vazia':
      return 'Nada aplicado'
    case 'em-dia':
      return p.lastRateDate ? `Em dia · CDI até ${shortDate(p.lastRateDate, today)}` : 'Em dia'
    case 'aguardando':
      return `Taxa ainda não recebida${until}`
    case 'atrasada':
      return `Faltam ${p.missingDates.length} dias do CDI${until}`
    case 'lacuna':
      return `Falta o CDI de ${shortDate(p.missingDates[0] ?? today, today)}: o cálculo parou antes desse dia`
    case 'sem-taxa':
      return 'Sem as taxas do CDI: mostrando só o que foi aplicado'
  }
}

/** Algo a resolver no valor desta caixinha. */
export const needsCare = (p: Position): boolean => p.toReconcile || p.status === 'atrasada' || p.status === 'lacuna' || p.status === 'sem-taxa'

/** Por que não há líquido estimado. */
export const NET_REASON: Record<NonNullable<Position['netReason']>, string> = {
  'falta-data': 'Falta a data de aplicação para estimar o imposto',
  'falta-custo': 'Falta o valor aplicado para estimar o imposto',
  'mesmo-dia': 'Aplicação de hoje: o líquido é estimado a partir de amanhã',
  'saldo-bruto': 'O saldo conferido é bruto: o imposto não está descontado'
}

/** O que é o número grande da caixinha. */
export function valueLabel(p: Position): string {
  if (p.mode === 'manual') return p.valueKind === 'conferido' ? 'saldo conferido' : 'saldo dos lançamentos'
  return p.netCents !== null ? 'líquido estimado' : 'bruto estimado, sem descontar imposto'
}

/** O número grande: o líquido estimado ou, sem ele, o bruto. */
export const shownCents = (p: Position): number => p.netCents ?? p.grossCents

const EVENT: Record<InvestEvent['kind'], string> = { abertura: 'Posição de abertura', aporte: 'Aporte', resgate: 'Resgate' }

export function eventText(e: InvestEvent, today: ISODate): { title: string; note: string } {
  const note =
    e.state === 'transito'
      ? `A caminho${e.settledOn ? ` · deve cair em ${shortDate(e.settledOn, today)}` : ''}`
      : e.state === 'conciliar'
        ? 'A conciliar: falta dizer de quais aplicações saiu'
        : e.state === 'revertido'
          ? `Revertido${e.reason ? `: ${e.reason}` : ''}`
          : ''
  return { title: EVENT[e.kind], note }
}

export const OCCURRENCE: Record<Occurrence['state'], string> = {
  'sem-aporte': 'Sem aporte',
  feito: 'Feito',
  parcial: 'Parcial',
  pendente: 'Pendente',
  atrasado: 'Atrasado',
  futuro: 'Previsto'
}

/** O que falta para a simulação ter o líquido. */
export function gapText(sim: Simulation): string {
  const known = sim.gaps.map((g) => NET_REASON[g as keyof typeof NET_REASON]).filter(Boolean)
  return known[0] ?? 'Faltam dados para estimar o imposto'
}

/** O resultado de "Atualizar agora". */
export function refreshText(r: RefreshOutcome, lastRate: ISODate | null, today: ISODate): string {
  const until = lastRate ? ` · cálculo até ${shortDate(lastRate, today)}` : ''
  switch (r.state) {
    case 'ok':
      return r.added + r.revised > 0 ? 'Taxas do CDI atualizadas' : `Nenhuma taxa nova${until}`
    case 'nada':
      return 'Nenhuma caixinha usa o CDI'
    case 'desligado':
      return 'A atualização do CDI não está disponível aqui'
    case 'sem-rede':
      return `Sem conexão${until}`
    case 'recusado':
      return `O Banco Central não respondeu como esperado${until}`
  }
}
