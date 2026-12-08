import type { InvoiceView } from '@shared/types'
import { STATE_TEXT } from './invoiceText'
import type { Statement } from './statement'

/**
 * Estado como a tela mostra: futura é "Prevista"; uma antiga já quitada pela regra da mais antiga
 * primeiro é "Paga"; a que passou o resto adiante nunca é "Vencida".
 */
export function stateLabel(inv: InvoiceView, statement: Statement): { key: string; text: string } {
  if (statement.role === 'prevista') return { key: 'prevista', text: 'Prevista' }
  if (statement.role === 'antiga' && statement.result.kind === 'paga') return { key: 'paga', text: STATE_TEXT.paga }
  const state = inv.rolledOver && inv.state === 'vencida' ? 'fechada' : inv.state
  return { key: state, text: STATE_TEXT[state] }
}
