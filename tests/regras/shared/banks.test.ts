import { describe, expect, it } from 'vitest'
import { BANKS, BANK_IDS, findBank, searchBanks } from '@shared/banks'

describe('lista de bancos', () => {
  it('tem os 85 bancos escolhidos, com ids únicos no formato', () => {
    expect(BANKS).toHaveLength(85)
    expect(BANK_IDS.size).toBe(85)
    for (const b of BANKS) expect(b.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  it('cada caminho é um SVG dentro do repositório', () => {
    for (const b of BANKS) {
      expect(b.path.endsWith('.svg')).toBe(true)
      expect(b.path.split('/')).not.toContain('..')
      expect(b.path.startsWith('/')).toBe(false)
    }
  })

  it('acha o banco pelo id', () => {
    expect(findBank('nubank')?.name).toBe('Nubank')
    expect(findBank('nao-existe')).toBeUndefined()
    expect(findBank(null)).toBeUndefined()
  })

  it('busca sem acento e sem maiúscula, no nome e nos apelidos', () => {
    expect(searchBanks('itau').map((b) => b.id)).toContain('itau')
    expect(searchBanks('caixa economica').map((b) => b.id)).toContain('caixa')
    expect(searchBanks('PAGSEGURO').map((b) => b.id)).toContain('pagbank')
    expect(searchBanks('  ')).toHaveLength(85)
  })
})
