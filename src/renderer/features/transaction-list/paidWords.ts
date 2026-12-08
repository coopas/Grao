import type { TxKind } from '@shared/types'

// Como se diz que um pendente foi pago, no app inteiro (lista, painel do dia, Início, modal e avisos): numa
// receita, "recebido".

/** "Marcar como pago", ou "Marcar como recebido" numa receita pendente: o botão e o título do modal. */
export const markPaidLabel = (kind: TxKind): string => (kind === 'receita' ? 'Marcar como recebido' : 'Marcar como pago')

/** O curto do botão na linha estreita: "Pagar" ou "Receber". */
export const markPaidShort = (kind: TxKind): string => (kind === 'receita' ? 'Receber' : 'Pagar')

/** O aviso depois de gravar: "Marcado como pago" ou "Marcado como recebido". */
export const markedPaidText = (kind: TxKind): string => (kind === 'receita' ? 'Marcado como recebido' : 'Marcado como pago')
