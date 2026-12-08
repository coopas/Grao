// Um só "Desfazer" vivo no app inteiro. O aviso com a ação (ToastProvider) registra aqui como tirá-lo do
// ar; toda gravação (`callApi`) chama `retireUndo` antes de rodar. Desfazer depois de outra mudança
// poderia duplicar linhas (o banco reaproveita ids), então a última ação sempre vence.

let retire: (() => void) | null = null

/** O ToastProvider registra como aposentar o "Desfazer" vivo; devolve o "parar". */
export function registerUndoRetirer(fn: () => void): () => void {
  retire = fn
  return () => {
    if (retire === fn) retire = null
  }
}

/** Tira do ar o "Desfazer" vivo, se houver. */
export function retireUndo(): void {
  retire?.()
}
