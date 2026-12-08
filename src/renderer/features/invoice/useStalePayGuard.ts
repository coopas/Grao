import { useEffect } from 'react'
import type { InvoiceView } from '@shared/types'
import { useToday } from '../../today'
import { useToast } from '../../ui/Toast'
import { invoiceName } from './invoiceText'

/**
 * A fatura do modal de pagar deixou de se pagar (outra tela pagou, ela fechou, foi apagada): quem abriu o
 * modal o fecha (`close`) com um aviso, em vez de mostrar outra fatura ou um modal vazio. Espera as faturas
 * chegarem (`invoices` indefinido não decide nada).
 */
export function useStalePayGuard(
  payingId: number | null, invoices: InvoiceView[] | undefined, payable: InvoiceView[], close: () => void
): void {
  const toast = useToast()
  const today = useToday()
  useEffect(() => {
    if (payingId === null || !invoices) return
    if (payable.some((v) => v.id === payingId)) return
    const gone = invoices.find((v) => v.id === payingId)
    close()
    toast.show(gone ? `A ${invoiceName(gone, today)} não tem mais o que pagar` : 'Essa fatura não existe mais')
  }, [payingId, invoices, payable, close, toast, today])
}
