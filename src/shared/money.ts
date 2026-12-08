export const MAX_CENTS = 99_999_999_999 // R$ 999.999.999,99

/** Converte texto digitado em reais para centavos inteiros (> 0), ou null se inválido. ",50" vale 50 centavos. */
export function parseBRL(input: string): number | null {
  const text = input.replace(/\s+/g, '').replace(/^R\$/i, '')
  if (!/^[0-9.,]+$/.test(text)) return null

  // Sem a parte inteira (",50" ou ".5") vale zero reais.
  let intPart: string
  let decPart = ''
  const commas = text.split(',').length - 1
  if (commas > 1) return null
  if (commas === 1) {
    const [left, right] = text.split(',')
    if (!/^\d{1,2}$/.test(right)) return null
    const int = integerPart(left)
    if (int === null) return null
    intPart = int
    decPart = right
  } else {
    const m = /^(.*)\.(\d{1,2})$/.exec(text)
    const dots = text.split('.').length - 1
    if (dots === 1 && m) {
      intPart = m[1] === '' ? '0' : m[1]
      decPart = m[2]
    } else {
      const int = integerPart(text)
      if (int === null) return null
      intPart = int
    }
  }
  if (!/^\d+$/.test(intPart) || intPart.length > 12) return null

  const cents = Number(intPart) * 100 + Number(decPart.padEnd(2, '0') || '0')
  if (cents <= 0 || cents > MAX_CENTS) return null
  return cents
}

/** Parte inteira sem pontos; com pontos, eles só podem separar milhares ("1.234.567"). */
function integerPart(text: string): string | null {
  if (text === '') return '0'
  if (!text.includes('.')) return text
  return /^\d{1,3}(\.\d{3})+$/.test(text) ? text.replace(/\./g, '') : null
}

/** Espaço que não quebra: um valor em dinheiro nunca se parte entre linhas ("R$" de um lado, o número do outro). */
const NBSP = '\u00a0'

/**
 * Formata centavos como `R$ 1.234,56`, com sinal U+2212 para negativos. Os espaços dentro do valor (depois do
 * sinal e depois de "R$") não quebram: o valor fica inteiro numa linha, no app todo.
 */
export function formatBRL(cents: number, opts?: { sign?: boolean }): string {
  const abs = Math.abs(Math.trunc(cents))
  const reais = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const body = `R$${NBSP}${reais},${String(abs % 100).padStart(2, '0')}`
  if (cents < 0) return `\u2212${NBSP}${body}`
  return opts?.sign && cents > 0 ? `+${NBSP}${body}` : body
}
