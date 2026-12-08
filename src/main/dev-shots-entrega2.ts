import { app, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerDialogs } from './dev-shots-backup'
import { tools } from './dev-shots-cartoes'

// Conferência final da entrega 2 (Tarefa 16), só em desenvolvimento, sempre com a janela escondida:
//   GRAO_SHOTS=<pasta> GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> GRAO_SHOTS_FLOW=<roteiro> npm run dev
// - `cartoes-final`: semeia pela ponte um mês cheio (cinco contas, três cartões, parcelas, contas fixas em
//   todos os estados, pendentes e vencidos, uns trezentos lançamentos em quatro meses) e captura cada tela,
//   gaveta e diálogo nos dois tamanhos, com o menu aberto e fechado, e uma passada com "Reduzir movimento"
//   (`c-16-*.png`). No terminal, a auditoria de texto pequeno e cortado de cada captura.
// - `cartoes-final-vazio`: as telas sem dados (estados vazios).
// - `cartoes-final-recuperacao`: a tela que aparece quando o banco não abre (a pasta de dados vem com um
//   `grao.db` estragado).
// - `backup-entrega2`: o teste de fumaça (conta, compra em 3x, conta fixa, pagamento da fatura, backup e
//   CSV exportados para GRAO_SMOKE_OUT, importação do backup de volta), registrado em `c-16-fumaca.json`.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const on = (months, day) => { const x = new Date(d.getFullYear(), d.getMonth() + months, day); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) }
  const today = on(0, d.getDate())
  const cats = await g.categories.list()
  const cat = (name, kind = 'despesa') => (cats.find((c) => c.name === name && c.kind === kind) || cats.find((c) => c.kind === kind)).id
  const acc = async (name, type, cents) => must(await g.accounts.create({ name, type, initialBalanceCents: cents }), name).id
  const nubank = await acc('Nubank', 'corrente', 742000)
  const reserva = await acc('Reserva', 'poupanca', 1850000)
  const carteira = await acc('Carteira', 'dinheiro', 25000)
  const inter = await acc('Inter', 'corrente', 120000)
  const antiga = await acc('Conta antiga', 'corrente', 5000)
  const card = async (name, limit, closingDay, dueDay, pay, art) => must(await g.cards.create({ name, limitCents: limit, closingDay, dueDay, payAccountId: pay, artKey: art }), name).id
  const roxinho = await card('Roxinho', 800000, 3, 15, nubank, 'contas/carteira')
  const laranja = await card('Laranjinha', 300000, 1, 5, reserva, null)
  const azul = await card('Azul', 400000, 3, 15, inter, 'contas/investimento')
  const tx = async (over) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', amountCents: 0, accountId: null, cardId: null, destAccountId: null, categoryId: null,
    description: '', notes: '', tags: [], ...over
  }), over.description)
  // Quatro meses de conta: salário, aluguel, mercado e o miúdo de todo dia.
  const daily = [['Padaria', 'Mercado', 1890], ['Uber', 'Transporte', 2370], ['Almoço', 'Restaurante', 3290], ['Farmácia', 'Farmácia', 4560],
    ['Café', 'Restaurante', 890], ['Mercado da semana', 'Mercado', 21340], ['Pizza de sexta', 'Delivery', 6890], ['Cinema', 'Lazer', 5400]]
  let n = 0
  for (let m = -3; m <= 0; m++) {
    const last = m === 0 ? d.getDate() : 28
    await tx({ kind: 'receita', date: on(m, Math.min(5, last)), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
    if (m < 0) await tx({ date: on(m, 10), amountCents: 180000, accountId: nubank, categoryId: cat('Aluguel'), description: 'Aluguel' })
    for (let day = 1; day <= last; day++) {
      for (let k = 0; k < 3; k++) {
        const [description, category, cents] = daily[(day * 3 + k + m * 7 + 64) % daily.length]
        const account = [nubank, carteira, inter][(day + k) % 3]
        await tx({ date: on(m, day), amountCents: cents + ((day * 37 + k * 11) % 900), accountId: account, categoryId: cat(category), description, tags: k === 0 ? ['dia a dia'] : [] })
        n++
      }
    }
    if (m < 0) await tx({ kind: 'transferencia', date: on(m, 12), amountCents: 50000, accountId: nubank, destAccountId: reserva, description: 'Guardar para a viagem' })
  }
  await tx({ date: on(-2, 14), amountCents: 4200, accountId: antiga, categoryId: cat('Outros'), description: 'Tarifa da conta antiga' })
  must(await g.accounts.update(antiga, { archived: true }), 'arquivar')
  // Roxinho: a fatura que fechou dia 3 vence dia 15; compras na aberta e um celular em 6x.
  await tx({ date: on(-1, 12), amountCents: 28790, cardId: roxinho, categoryId: cat('Mercado'), description: 'Mercado do mês' })
  await tx({ date: on(-1, 24), amountCents: 13440, cardId: roxinho, categoryId: cat('Restaurante'), description: 'Jantar de aniversário com a família toda' })
  await tx({ date: on(0, Math.min(4, d.getDate())), amountCents: 8990, cardId: roxinho, categoryId: cat('Delivery'), description: 'Pizza' })
  await tx({ date: on(-1, 20), amountCents: 239940, cardId: roxinho, categoryId: cat('Compras'), description: 'Celular novo', installments: 6 })
  // Laranjinha: fechou dia 1, venceu dia 5, sem pagamento (vencida).
  await tx({ date: on(-1, 9), amountCents: 21900, cardId: laranja, categoryId: cat('Combustível'), description: 'Posto' })
  // Azul: geladeira em 2x e um pagamento maior que tudo: a sobra abate a 2ª parcela e o resto fica de crédito.
  const geladeira = await tx({ date: on(0, Math.min(2, d.getDate())), amountCents: 40000, cardId: azul, categoryId: cat('Compras'), description: 'Geladeira', installments: 2 })
  must(await g.cards.pay({ cardId: azul, invoiceId: geladeira.invoiceId, accountId: inter, amountCents: 50000, date: today }), 'pagamento adiantado')
  // Verde: só um estorno na aberta (nenhuma compra): a fatura aberta mostra "Crédito de R$ 120,00".
  const verde = await card('Verde', 200000, 10, 20, nubank, null)
  const cats2 = cats.find((c) => c.kind === 'receita')
  await tx({ kind: 'receita', date: today, amountCents: 12000, cardId: verde, categoryId: cats2 ? cats2.id : null, description: 'Estorno da loja' })
  // Hoje: uma transferência (o painel do dia mostra o grupo das transferências e pagamentos de fatura).
  await tx({ kind: 'transferencia', date: today, amountCents: 30000, accountId: nubank, destAccountId: reserva, description: 'Guardar para a viagem' })
  // Pendentes: vencido, de hoje, futuros e uma receita.
  await tx({ date: on(0, Math.max(1, d.getDate() - 4)), status: 'pendente', amountCents: 9870, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Conta de água' })
  await tx({ date: today, status: 'pendente', amountCents: 4590, accountId: nubank, categoryId: cat('Assinaturas'), description: 'Música' })
  await tx({ date: on(0, d.getDate() + 6), status: 'pendente', amountCents: 21350, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Luz' })
  await tx({ kind: 'receita', date: on(0, d.getDate() + 9), status: 'pendente', amountCents: 150000, accountId: reserva, categoryId: cat('Freelance', 'receita'), description: 'Freela do site' })
  // Contas fixas: manual com a do mês passado vencida, automática, no cartão, pausada, encerrada e com valor novo.
  const fixed = async (over) => must(await g.recurrences.create({
    kind: 'despesa', accountId: nubank, cardId: null, destAccountId: null, categoryId: null, notes: '', unit: 'mes', every: 1,
    endDate: null, auto: false, ...over
  }), over.description)
  await fixed({ description: 'Internet', amountCents: 9990, categoryId: cat('Internet e telefone'), startDate: on(-1, 20) })
  const academia = await fixed({ description: 'Academia', amountCents: 11900, categoryId: cat('Academia'), startDate: on(-2, 5), auto: true })
  must(await g.recurrences.changeAmount(academia.id, on(1, 5), 12900), 'valor novo')
  await fixed({ description: 'Streaming', amountCents: 5590, accountId: null, cardId: roxinho, categoryId: cat('Assinaturas'), startDate: on(-1, 18), auto: true })
  const seguro = await fixed({ description: 'Seguro do carro', amountCents: 21900, categoryId: cat('Carro'), startDate: on(-2, 25), auto: true })
  must(await g.recurrences.setPaused(seguro.id, true), 'pausar')
  const curso = await fixed({ description: 'Curso de inglês', amountCents: 32000, categoryId: cat('Educação'), startDate: on(-3, 8), auto: true })
  must(await g.recurrences.end(curso.id, on(0, Math.max(1, d.getDate() - 1))), 'encerrar')
  await fixed({ kind: 'receita', description: 'Aluguel do quarto', amountCents: 90000, categoryId: cat('Aluguel recebido', 'receita'), startDate: on(-1, 28) })
  return 'ok: ' + (n + 30) + ' lançamentos'
})().catch((e) => ({ error: String(e && e.message || e) }))`

export async function runEntrega2Shots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    mkdirSync(dir, { recursive: true })
    await wait(1500)
    if (flow === 'cartoes-final-recuperacao') return await recoveryScreen(win, dir)
    if (flow === 'cartoes-final-vazio') return await allScreens(win, dir, 'vazio')
    if (flow === 'backup-entrega2') return await smoke(win, dir)
    return await allScreens(win, dir, 'cheio')
  } finally {
    app.quit() // nunca deixar uma janela escondida viva se o roteiro quebrar
  }
}

async function recoveryScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { shot, each } = tools(win, dir)
  await each(async (w) => {
    await shot(`c-16-recuperacao-${w}`, 1200)
  })
}

/**
 * Auditoria das capturas, além da do texto pequeno e cortado (`tools`): textos vizinhos que se encostam por cima
 * um do outro (caixas de texto de parentes próximos que se cruzam) e texto que passa da borda de um pai que
 * corta (overflow hidden/clip) sem estar inteiro fora dele (o que está inteiro fora é escondido de propósito).
 * As caixas são as do texto (Range), não as do elemento.
 */
const AUDIT2 = `(() => {
  const out = []
  const boxes = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim()
    const el = n.parentElement
    if (!text || !el || el.closest('.visually-hidden, [aria-hidden="true"] svg, script, style')) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
    const range = document.createRange()
    range.selectNodeContents(n)
    const r = range.getBoundingClientRect()
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue
    // Algum pai esconde (display none, opacidade 0)?
    let hidden = false
    for (let a = el; a; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.display === 'none' || Number(s.opacity) === 0) { hidden = true; break }
    }
    if (hidden) continue
    // A caixa visível: o texto recortado por todo pai que corta (o próprio elemento com reticências inclusive).
    const v = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    let cutBy = null
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a)
      // Uma área que rola: o que passa da borda dela é rolagem, não defeito (e o que corta acima também).
      if (a !== el && /auto|scroll/.test(s.overflowX + s.overflowY)) break
      const clipX = /hidden|clip|auto|scroll/.test(s.overflowX), clipY = /hidden|clip|auto|scroll/.test(s.overflowY)
      if (!clipX && !clipY) continue
      const b = a.getBoundingClientRect()
      const cut = (clipX && (v.left < b.left - 1 || v.right > b.right + 1)) || (clipY && (v.top < b.top - 1 || v.bottom > b.bottom + 1))
      if (cut && !cutBy && a !== el && cs.textOverflow !== 'ellipsis') {
        const outsideAll = v.right <= b.left || v.left >= b.right || v.bottom <= b.top || v.top >= b.bottom
        if (!outsideAll) cutBy = a
      }
      if (clipX) { v.left = Math.max(v.left, b.left); v.right = Math.min(v.right, b.right) }
      if (clipY) { v.top = Math.max(v.top, b.top); v.bottom = Math.min(v.bottom, b.bottom) }
    }
    if (cutBy) out.push('vazando da borda: ' + text.slice(0, 50))
    // A área que rola em que o texto está: texto rolado por baixo de um rodapé fixo (gaveta, modal) não é defeito.
    let scroller = null
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (/auto|scroll/.test(s.overflowY)) { scroller = a; break }
    }
    if (v.right - v.left > 0 && v.bottom - v.top > 0) boxes.push({ el, r: v, text, scroller })
  }
  const depthTo = (x, anc) => { let d = 0; for (let a = x; a && a !== anc; a = a.parentElement) d++; return d }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j]
      if (A.el === B.el || A.el.contains(B.el) || B.el.contains(A.el) || A.scroller !== B.scroller) continue
      const w = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left)
      const h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top)
      if (w <= 2 || h <= 2) continue
      // Só parentes próximos (o mesmo bloco): um diálogo por cima da tela não conta.
      let lca = A.el.parentElement
      while (lca && !lca.contains(B.el)) lca = lca.parentElement
      if (!lca || depthTo(A.el, lca) > 4 || depthTo(B.el, lca) > 4) continue
      out.push('sobrepostos: "' + A.text.slice(0, 30) + '" e "' + B.text.slice(0, 30) + '"')
    }
  }
  return out
})()`

/** Os passos que falham param o roteiro com um erro (nada de capturar a tela errada em silêncio). */
function strict(js: <T = unknown>(code: string, ms?: number) => Promise<T | undefined>) {
  const must = (what: string, ok: unknown) => {
    if (ok !== true) throw new Error(`passo falhou: ${what}`)
  }
  return {
    clickText: async (selector: string, text: string) =>
      must(`${selector} "${text}"`, await js(`(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}))
        if (!el) return false
        el.click()
        return true
      })()`)),
    clickLabel: async (label: string) =>
      must(`[aria-label="${label}"]`, await js(`(() => {
        const el = document.querySelector('[aria-label=${JSON.stringify(label)}]')
        if (!el) return false
        el.click()
        return true
      })()`)),
    expect: async (what: string, code: string) => must(what, await js(code))
  }
}

/** Nome da tela de uma captura (sem largura, menu fechado e movimento reduzido). */
const screenOf = (name: string) => name.replace(/-(1280|1040)(-fechado|-reduzido)?$/, '')

async function allScreens(win: BrowserWindow, dir: string, data: 'cheio' | 'vazio'): Promise<void> {
  const t = tools(win, dir)
  const { js, log, key, sidebar, each } = t
  const { clickText, clickLabel, expect } = strict(js)
  const audit: Record<string, string[]> = {}
  const hashes = new Map<string, string>()
  /** Captura, a auditoria a mais e o resumo do arquivo (para achar capturas repetidas no fim). */
  const shot = async (name: string, settle?: number) => {
    await t.shot(name, settle)
    const found = await js<string[]>(AUDIT2, 10000)
    audit[name] = found ?? ['auditoria falhou']
    if (found && found.length) log(name, '\n    ' + found.join('\n    '))
    const file = join(dir, `${name}.png`)
    if (!existsSync(file)) throw new Error(`captura não gravada: ${name}`)
    hashes.set(name, createHash('sha256').update(readFileSync(file)).digest('hex'))
  }
  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  if (data === 'cheio') log('dados:', JSON.stringify(await js(SEED, 240000)))
  const escape = async () => {
    key('Escape')
    await wait(500)
  }
  const nav = async (label: string) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 }) // tira o mouse de cima de uma linha
    await clickLabel(label)
    await wait(900)
  }
  /** Passa o mouse (eventos só para esta janela) sobre o primeiro elemento do seletor. */
  const hover = async (selector: string) => {
    const at = await js<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (at) win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y })
    await wait(300)
  }
  const todayIso = await js<string>(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)

  const pass = async (suffix: string, w: number) => {
    const name = (screen: string) => `c-16-${data === 'vazio' ? 'vazio-' : ''}${screen}-${w}${suffix}`
    await nav('Início')
    await shot(name('inicio'), 1400)
    await nav('Lançamentos')
    await shot(name('lancamentos'))
    if (data === 'vazio') {
      for (const [label, screen] of [['Calendário', 'calendario'], ['Contas', 'contas'], ['Cartões', 'cartoes'], ['Contas fixas', 'recorrentes']]) {
        await nav(label)
        await shot(name(screen))
      }
      return
    }
    await clickText('main button', 'Lançar')
    await shot(name('lancamentos-form'), 800)
    await escape()
    await clickLabel('Filtrar por tipo')
    await shot(name('lancamentos-filtro'), 600)
    await escape()
    await nav('Calendário')
    await shot(name('calendario'))
    await js(`document.querySelector('[role="grid"] [data-date="${todayIso}"]')?.click()`)
    await shot(name('calendario-dia'), 800)
    const rowHeight = (selector: string) => js<number>(`document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().height ?? -1`)
    const daySel = '[role="dialog"] section[aria-label="O que aconteceu neste dia"] li'
    const before = await rowHeight(daySel)
    await hover(daySel)
    await shot(name('calendario-dia-hover'), 500)
    const after = await rowHeight(daySel)
    log('altura da linha antes/durante o hover (dia):', before, after)
    if (before !== after) throw new Error(`a linha mudou de altura no hover: ${before} → ${after}`)
    // As transferências e pagamentos de fatura de hoje, no fim do painel.
    await expect('grupo das transferências no painel do dia', `(() => {
      const el = [...document.querySelectorAll('[role="dialog"] section')].find((s) => (s.getAttribute('aria-label') || '').startsWith('Transferências'))
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      return true
    })()`)
    await shot(name('calendario-dia-transferencias'), 500)
    await escape()
    await nav('Contas')
    await shot(name('contas'))
    await nav('Cartões')
    await expect('Cartões abre a lista', `!!document.querySelector('main h2 button') && !document.querySelector('main section[aria-label^="Fatura"]')`)
    await shot(name('cartoes'))
    await clickText('main button', 'Novo cartão')
    await shot(name('cartoes-form'), 800)
    await escape()
    await clickText('main h2 button', 'Roxinho')
    await shot(name('cartao-fatura'), 1200)
    await clickText('main section button', 'Pagar fatura')
    await shot(name('cartao-pagar'), 800)
    await escape()
    const invSel = 'main section[aria-label="Compras desta fatura"] li'
    const invBefore = await rowHeight(invSel)
    await hover(invSel)
    await shot(name('cartao-fatura-hover'), 500)
    const invAfter = await rowHeight(invSel)
    log('altura da linha antes/durante o hover (fatura):', invBefore, invAfter)
    if (invBefore !== invAfter) throw new Error(`a linha da fatura mudou de altura no hover: ${invBefore} → ${invAfter}`)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
    // Pagar a mais: a frase diz que a sobra já abate a fatura seguinte (as parcelas do celular).
    await js(`document.querySelector('main')?.closest('[class*="scroll"]')?.scrollTo(0, 0)`)
    await clickText('main section button', 'Pagar fatura')
    await wait(800)
    await t.fill('[role="dialog"] input[inputmode="decimal"]', '3.000,00')
    await wait(500)
    await expect('frase do pagamento a mais', `[...document.querySelectorAll('[role="dialog"] p')].some((p) => p.textContent.includes('já abate'))`)
    await shot(name('cartao-pagar-mais'), 500)
    await escape()
    await clickText('main button', 'Cartões')
    await wait(900)
    await clickText('main h2 button', 'Azul')
    await shot(name('cartao-credito'), 1200)
    await clickText('main button', 'Cartões')
    await wait(900)
    await clickText('main h2 button', 'Verde')
    await expect('"Crédito de" na fatura aberta do Verde', `[...document.querySelectorAll('main section')].some((s) => s.textContent.includes('Crédito de'))`)
    await shot(name('cartao-verde'), 1200)
    await nav('Contas fixas')
    await shot(name('recorrentes'), 1200)
    await clickText('main button', 'Nova conta fixa')
    await shot(name('recorrentes-form'), 800)
    await escape()
    await js(`[...document.querySelectorAll('main li button')].find((b) => b.textContent.trim() === 'Internet')?.click()`)
    await shot(name('recorrentes-detalhe'), 900)
    await js(`[...document.querySelectorAll('[role="dialog"] ul[aria-label="Ações"] button')].find((b) => b.textContent.trim().startsWith('Encerrar'))?.click()`)
    await shot(name('recorrentes-encerrar'), 800)
    await escape()
    await escape()
    await nav('Configurações')
    for (const tab of ['Categorias', 'Etiquetas', 'Preferências', 'Backup']) {
      await clickText('[role="radio"]', tab)
      await shot(name(`configuracoes-${tab.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}`), 800)
    }
  }

  for (const state of ['open', 'closed'] as const) {
    await sidebar(state)
    await each((w) => pass(state === 'open' ? '' : '-fechado', w))
  }
  if (data === 'cheio') {
    await js(`window.grao.settings.set('reduzirMovimento', 'true')`)
    await sidebar('open')
    await each((w) => pass('-reduzido', w))
    await reducedMotionCheck(win, dir)
    await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  }

  // Nenhuma captura de uma tela pode ser idêntica, byte a byte, à de outra tela (um passo que falhou e
  // capturou a tela de antes).
  const byHash = new Map<string, string[]>()
  for (const [name, hash] of hashes) byHash.set(hash, [...(byHash.get(hash) ?? []), name])
  const repeated = [...byHash.values()].filter((names) => new Set(names.map(screenOf)).size > 1)
  const problems = Object.entries(audit).filter(([, found]) => found.length > 0)
  writeFileSync(join(dir, `c-16-${data}-auditoria.json`), JSON.stringify({ repeated, problems: Object.fromEntries(problems) }, null, 2))
  log(`auditoria: ${hashes.size} capturas, ${repeated.length} grupos repetidos, ${problems.length} com achados`)
  if (repeated.length > 0) throw new Error(`capturas idênticas de telas diferentes: ${JSON.stringify(repeated)}`)
}

/**
 * Movimento reduzido, pelo comportamento e não pela foto: com a preferência ligada, lê na janela as durações
 * de transição e animação de CSS (zero) e, nas animações do Motion (gaveta, modal, troca de mês, menu, aviso),
 * que nada desliza nem desfoca: só a opacidade muda, e a largura do menu troca na hora.
 */
async function reducedMotionCheck(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, key } = tools(win, dir)
  const { clickText, clickLabel } = strict(js)
  const sample = (selector: string) => js<{ found: boolean; transform: string; filter: string; transition: string; animation: string }>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return { found: false }
    const cs = getComputedStyle(el)
    return { found: true, transform: cs.transform, filter: cs.filter, transition: cs.transitionDuration, animation: cs.animationDuration }
  })()`)
  type Sample = { found: boolean; transform: string; filter: string } | undefined
  /** Parado: a mesma posição logo depois de aparecer e um pouco depois (nada desliza), e sem desfoque. */
  const still = (a: Sample, b: Sample) => !!a && !!b && a.found && a.transform === b.transform && (a.filter === 'none' || a.filter === '')
  const twice = async (selector: string) => {
    const first = await sample(selector)
    await wait(250)
    return { first, later: await sample(selector) }
  }
  const report: Record<string, unknown> = {}
  report.root = await js(`document.documentElement.getAttribute('data-reduced-motion')`)
  report.css = await js(`(() => {
    const out = {}
    for (const sel of ['main [class*="row"]', 'nav [class*="item"]', 'button']) {
      const el = document.querySelector(sel)
      if (el) { const cs = getComputedStyle(el); out[sel] = [cs.transitionDuration, cs.animationDuration] }
    }
    return out
  })()`)
  // Gaveta (lançamento): logo depois de abrir, sem deslizar nem desfocar.
  await clickLabel('Lançamentos')
  await wait(600)
  await clickText('main button', 'Lançar')
  await wait(30)
  report.drawer = await twice('[role="dialog"]')
  key('Escape')
  await wait(400)
  // Modal (pagar fatura).
  await clickLabel('Cartões')
  await wait(600)
  await clickText('main h2 button', 'Roxinho')
  await wait(600)
  await clickText('main section button', 'Pagar fatura')
  await wait(30)
  report.modal = await twice('[role="dialog"]')
  key('Escape')
  await wait(400)
  // Troca de mês no calendário.
  await clickLabel('Calendário')
  await wait(600)
  await clickLabel('Próximo mês')
  await wait(30)
  report.month = await twice('[role="grid"] [role="rowgroup"]')
  await clickText('main button', 'Hoje')
  // Menu: a largura troca na hora.
  const width = () => js<number>(`document.querySelector('nav[aria-label="Menu"]').getBoundingClientRect().width`)
  const w0 = await width()
  await js(`document.querySelector('button[aria-expanded][aria-label$="menu"]').click()`)
  await wait(40)
  const w1 = await width()
  await wait(600)
  const w2 = await width()
  await js(`document.querySelector('button[aria-expanded][aria-label$="menu"]').click()`)
  await wait(400)
  report.sidebar = { antes: w0, logo: w1, depois: w2 }
  // Aviso (marcar como pago e desfazer): sem deslizar.
  await clickLabel('Lançamentos')
  await wait(800)
  const toast = await js<boolean>(`(() => { const b = document.querySelector('main button[aria-label="Marcar como pago"]'); if (!b) return false; b.click(); return true })()`)
  if (toast) {
    await wait(500)
    await js(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Confirmar')?.click()`)
    await wait(30)
    report.toast = await twice('[role="status"] > *')
    await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Desfazer')?.click()`)
    await wait(600)
  }
  const pair = (x: unknown): [Sample, Sample] => {
    const p = x as { first: Sample; later: Sample } | undefined
    return [p?.first, p?.later]
  }
  const ok = {
    root: report.root === 'true',
    drawer: still(...pair(report.drawer)),
    modal: still(...pair(report.modal)),
    month: still(...pair(report.month)),
    sidebar: w1 === w2 && w1 !== w0,
    toast: !toast || still(...pair(report.toast))
  }
  writeFileSync(join(dir, 'c-16-movimento-reduzido.json'), JSON.stringify({ ok, report }, null, 2))
  log('movimento reduzido:', JSON.stringify(ok))
  if (Object.values(ok).some((v) => !v)) throw new Error(`movimento reduzido: ${JSON.stringify({ ok, report })}`)
}

/** Teste de fumaça pela ponte, como as telas: o resultado vai para `c-16-fumaca.json`. */
async function smoke(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log } = tools(win, dir)
  const out = process.env['GRAO_SMOKE_OUT']
  if (!out) throw new Error('GRAO_SMOKE_OUT faltando')
  mkdirSync(out, { recursive: true })
  const backupFile = join(out, 'fumaca.grao')
  const csvFile = join(out, 'fumaca.csv')
  const result: Record<string, unknown> = {}
  const step = async (name: string, code: string) => {
    const value = await js(code, 30000)
    result[name] = value
    log(name, JSON.stringify(value))
    return value
  }
  const prelude = `const g = window.grao
    const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
    const pad = (n) => String(n).padStart(2, '0')
    const d = new Date()
    const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())`
  await step('criar', `(async () => { ${prelude}
    const cats = await g.categories.list()
    const cat = (name) => cats.find((c) => c.name === name && c.kind === 'despesa').id
    const conta = must(await g.accounts.create({ name: 'Corrente', type: 'corrente', initialBalanceCents: 500000 }), 'conta')
    const card = must(await g.cards.create({ name: 'Cartão', limitCents: 500000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null }), 'cartão')
    const compra = must(await g.transactions.create({ kind: 'despesa', status: 'pago', date: today, amountCents: 30000, accountId: null, cardId: card.id,
      destAccountId: null, categoryId: cat('Mercado'), description: 'Geladeira', notes: '', tags: [], installments: 3 }), 'compra')
    const fixa = must(await g.recurrences.create({ kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat('Internet e telefone'),
      description: 'Internet', notes: '', unit: 'mes', every: 1, startDate: today, endDate: null, auto: true, amountCents: 9990 }), 'conta fixa')
    const pago = must(await g.cards.pay({ cardId: card.id, invoiceId: compra.invoiceId, accountId: conta.id, amountCents: 10000, date: today }), 'pagamento')
    const all = (await g.transactions.list({ limit: 500 })).rows
    return { parcelas: all.filter((t) => t.installment).map((t) => t.installment.number + '/' + t.installment.count), contaFixa: fixa.id,
      pagamento: pago.amountCents, total: all.length }
  })().catch((e) => ({ error: String(e && e.message || e) }))`)

  answerDialogs({ save: backupFile })
  await step('exportar', `window.grao.backup.export()`)
  answerDialogs({ save: csvFile })
  await step('csv', `window.grao.backup.exportCsv()`)
  const csv = existsSync(csvFile) ? readFileSync(csvFile, 'utf8') : ''
  result['csvLinhas'] = csv.split('\r\n').filter(Boolean).length
  result['csvCabecalho'] = csv.split('\r\n')[0]
  result['csvParcelas'] = csv.split('\r\n').filter((l) => l.includes(' de 3;')).length
  result['backupBytes'] = existsSync(backupFile) ? statSync(backupFile).size : 0
  // Muda os dados e importa o backup de volta: a mudança some.
  await step('mudar', `(async () => { ${prelude}
    const conta = (await g.accounts.list())[0]
    const cats = await g.categories.list()
    must(await g.transactions.create({ kind: 'despesa', status: 'pago', date: today, amountCents: 100, accountId: conta.id, cardId: null, destAccountId: null,
      categoryId: cats.find((c) => c.kind === 'despesa').id, description: 'Depois do backup', notes: '', tags: [] }), 'depois')
    return (await g.transactions.list({ limit: 500 })).total
  })()`)
  answerDialogs({ open: backupFile })
  await step('escolher', `window.grao.backup.pick()`)
  const reloaded = new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()))
  await step('importar', `window.grao.backup.import(${JSON.stringify(backupFile)})`)
  await Promise.race([reloaded, wait(10000)])
  await wait(1500)
  await step('depois', `(async () => {
    const rows = (await window.grao.transactions.list({ limit: 500 })).rows
    return { total: rows.length, semMudanca: !rows.some((t) => t.description === 'Depois do backup'), contasFixas: (await window.grao.recurrences.list()).length }
  })()`)
  writeFileSync(join(dir, 'c-16-fumaca.json'), JSON.stringify(result, null, 2))
}
