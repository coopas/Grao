import { expect, test } from 'vitest'
import { fitSidebar, type FitInput, type SidebarFit } from '../../../src/renderer/ui/sidebarFit'

// Medidas parecidas com as do menu de verdade: linha de conta 36, rótulo "Cartões" (ou a linha só com o
// devido) 28, cabeçalho e poço do bloco 40, "Este mês" inteiro 158 e compacto 64. A 1040×680 sobram 192px
// embaixo da navegação; a 1280×820, 332; a 1440×1000, 512.
const base: Omit<FitInput, 'available' | 'accounts' | 'cards'> = { monthFull: 158, monthCompact: 64, chrome: 40, row: 36, groupHead: 28 }
const fit = (available: number, accounts: number, cards = 0): SidebarFit => fitSidebar({ ...base, available, accounts, cards })

/** A altura que o resultado ocupa, pela mesma conta do CSS. */
function used(f: SidebarFit): number {
  const month = f.month === 'full' ? base.monthFull : f.month === 'compact' ? base.monthCompact : 0
  if (!f.block) return month
  const cardsPart = f.cards > 0 || f.cardsLine ? base.groupHead + f.cards * base.row : 0
  return month + base.chrome + f.accounts * base.row + cardsPart
}

const none = { cards: 0, cardsMore: false, cardsLine: false }

test('janela alta: o mês inteiro e todas as linhas, sem "ver todas"', () => {
  expect(fit(500, 5, 2)).toEqual({ month: 'full', block: true, accounts: 5, accountsMore: false, cards: 2, cardsMore: false, cardsLine: false })
})

test('1040×680 com 2 contas: o mês fica compacto para as duas caberem inteiras', () => {
  // Inteiro sobrariam 34px (nenhuma linha); compacto, 128 − 40 = 88: duas linhas de 36.
  expect(fit(192, 2)).toEqual({ month: 'compact', block: true, accounts: 2, accountsMore: false, ...none })
})

test('1040×680 com 5 contas: as linhas que cabem inteiras e "ver todas"', () => {
  expect(fit(192, 5)).toEqual({ month: 'compact', block: true, accounts: 2, accountsMore: true, ...none })
})

test('1040×680 com cartões: as contas cedem uma linha para a linha só com o devido dos cartões', () => {
  // 128 − 40 − 28 = 60 → 1 conta; a linha dos cartões sempre aparece.
  expect(fit(192, 5, 2)).toEqual({ month: 'compact', block: true, accounts: 1, accountsMore: true, cards: 0, cardsMore: false, cardsLine: true })
  expect(fit(192, 2, 3)).toMatchObject({ accounts: 1, accountsMore: true, cardsLine: true })
})

test('o mês inteiro quando não custa nenhuma linha; sobra de espaço vai para ele, não fica vazia', () => {
  // 1280×820: com 5 contas, inteiro só caberiam 3; compacto, as 5.
  expect(fit(332, 5)).toMatchObject({ month: 'compact', accounts: 5, accountsMore: false })
  // Com 2 contas o mês inteiro cabe junto com as duas.
  expect(fit(332, 2)).toMatchObject({ month: 'full', accounts: 2, accountsMore: false })
  // 1440×1000 com 9 contas: inteiro, 8; compacto, as 9.
  expect(fit(512, 9)).toMatchObject({ month: 'compact', accounts: 9, accountsMore: false })
  // 14 contas: nem compacto cabem todas; inteiro caberiam 8, compacto 11: compacto.
  expect(fit(512, 14)).toMatchObject({ month: 'compact', accounts: 11, accountsMore: true })
  // 1280×820 com 2 contas e 3 cartões: inteiro, nenhum cartão; compacto, os três.
  expect(fit(332, 2, 3)).toMatchObject({ month: 'compact', accounts: 2, cards: 3, cardsMore: false, cardsLine: false })
  expect(fit(400, 2, 2)).toMatchObject({ month: 'full', accounts: 2, cards: 2, cardsMore: false })
  // As mesmas linhas com ele inteiro ou compacto (o resto ficaria vazio): inteiro.
  // 300: compacto 236 − 40 − 28 → 4 contas de 5 (sobram 24 vazios); inteiro 142 − 40 − 28 → 2. Compacto.
  expect(fit(300, 5, 1)).toMatchObject({ month: 'compact', accounts: 4 })
  // 300 com 1 conta e 1 cartão: compacto e inteiro mostram tudo → inteiro.
  expect(fit(300, 1, 1)).toMatchObject({ month: 'full', accounts: 1, cards: 1 })
})

test('cartões depois das contas, com o rótulo; os que não cabem viram "ver todos" no rótulo', () => {
  // Compacto: 260 − 64 − 40 − 72 − 28 = 56 → 1 cartão e "ver todos".
  expect(fit(260, 2, 3)).toMatchObject({ month: 'compact', accounts: 2, cards: 1, cardsMore: true, cardsLine: false })
  // 220 − 64 − 40 − 72 = 44: nenhuma linha de cartão: a linha só com o devido.
  expect(fit(220, 2, 3)).toMatchObject({ month: 'compact', accounts: 2, cards: 0, cardsMore: false, cardsLine: true })
})

test('sem lugar para o cabeçalho e uma linha, o bloco some; o mês vem antes das contas', () => {
  expect(fit(110, 3)).toEqual({ month: 'compact', block: false, accounts: 0, accountsMore: false, ...none })
  expect(fit(40, 3)).toMatchObject({ month: 'none', block: false })
})

test('sem medida (0, como no jsdom), mostra tudo', () => {
  expect(fit(0, 9, 3)).toEqual({ month: 'full', block: true, accounts: 9, accountsMore: false, cards: 3, cardsMore: false, cardsLine: false })
})

test('nunca passa da altura nem mostra linha pela metade; com cartão, sempre uma linha sobre eles', () => {
  for (let available = 30; available <= 700; available += 7) {
    for (const accounts of [1, 2, 5, 9, 14]) {
      for (const cards of [0, 1, 3]) {
        const f = fit(available, accounts, cards)
        const what = `${available}px, ${accounts} contas, ${cards} cartões`
        expect(used(f), what).toBeLessThanOrEqual(available)
        expect(f.accounts).toBeLessThanOrEqual(accounts)
        expect(f.cards).toBeLessThanOrEqual(cards)
        // "ver todas" só quando falta alguma; sem faltar, nada de "ver todas".
        expect(f.accountsMore, what).toBe(f.block && f.accounts < accounts)
        expect(f.cardsMore, what).toBe(f.cards > 0 && f.cards < cards)
        if (f.cards > 0) expect(f.accounts).toBe(accounts)
        if (f.block) expect(f.accounts).toBeGreaterThan(0)
        // Com cartão e o bloco à vista: o rótulo com linhas ou a linha só com o devido, nunca os dois.
        if (f.block && cards > 0) expect(f.cards > 0 !== f.cardsLine, what).toBe(true)
        if (cards === 0) expect(f.cardsLine).toBe(false)
        // O mês inteiro nunca custa uma linha que o compacto mostraria.
        if (f.month === 'full') {
          const compact = fitSidebar({ ...base, monthFull: base.monthCompact, available, accounts, cards })
          expect(f.accounts + f.cards, what).toBe(compact.accounts + compact.cards)
        }
      }
    }
  }
})
