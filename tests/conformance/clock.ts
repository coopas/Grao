// O `CURRENT_TIMESTAMP` do SQLite durante a gravação e o replay em TypeScript. Sem isto, `created_at` e
// `updated_at` levariam a hora real do computador para os retratos e para os bytes dos arquivos.
//
// Regra (a mesma que o replay da Tarefa 10 registra na sua conexão de teste, como função escalar sem
// argumentos `current_timestamp`): durante um passo (`call`, `sql`, `start`/`restart` de um fluxo de backup)
// vale o texto da hora LOCAL do `now` desse passo, `AAAA-MM-DD HH:MM:SS` (o `now` com espaço no lugar do `T`).
// O SQLite de verdade usaria UTC; aqui é a hora de parede local, de propósito: um texto só, sem fuso.
// Fora de passo (montagem de arquivos e dos bancos das suítes antes de um `load`) vale `IDLE_TIMESTAMP`; esses
// valores só chegam ao replay pelos retratos `load` e pelos bytes dos arquivos, nunca por uma conta. Ele é um
// valor que nenhum passo, nenhuma importação e nenhum arquivo escrito à mão usa: uma conta que deixasse de gravar
// a hora (ou gravasse onde não devia) aparece no retrato seguinte.
// As importações de conferência do manifesto (record.ts, `importOutcome`) correm com o relógio do SQLite em
// `IMPORT_STAMP`, diferente da hora guardada em qualquer arquivo: uma importação que regravasse `created_at` ou
// `updated_at` aparece no retrato do manifesto.
// Este arquivo não importa `node:sqlite` (o vi.mock de node:sqlite o importa).

export const IDLE_TIMESTAMP = '2001-02-03 04:05:06'

/** Agora (hora local) das importações de conferência do manifesto; o relógio do SQLite vale o mesmo texto. */
export const IMPORT_STAMP = '2031-07-19T21:43:17'

let current: string | null = null

/** O texto que `current_timestamp` devolve agora. */
export const sqlClock = (): string => current ?? IDLE_TIMESTAMP

/** Põe o relógio do SQLite no texto dado (`null` volta ao de fora de passo). */
export function setSqlClock(text: string | null): void {
  current = text
}

/** `AAAA-MM-DD HH:MM:SS` da hora local de `d`. */
export function sqlClockOf(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** O mesmo a partir do `now` de um passo (`AAAA-MM-DDTHH:MM:SS`). */
export const sqlClockOfStamp = (stamp: string): string => stamp.replace('T', ' ')
