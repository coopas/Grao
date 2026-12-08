import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayLocal } from '../shared/dates'
import { openDb } from './db/connection'
import { tools } from './dev-shots-cartoes'
import { DB_FILE } from './startup'

// Contas fixas (Tarefa 13), só em desenvolvimento e numa janela escondida:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-recorrentes GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// Captura o vazio; semeia pela ponte só as contas e o cartão; pela tela de verdade cria uma conta fixa na conta
// que espera confirmação, uma automática, uma no cartão e outras; muda um valor a partir de uma data futura,
// pausa e retoma uma, pausa outra, muda o dia de uma, encerra uma; arquiva a conta de uma (pausa pelo motivo)
// e põe uma em "precisa de atenção" (relógio voltado: o controle das cobranças depois de hoje, gravado direto
// no banco descartável). Captura a lista, os formulários, os diálogos, a atenção e as encerradas nos dois
// tamanhos (`c-13-*.png`) e grava o que a api leu depois (`c-13-verificacao.json`) para conferir à mão.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const nubank = must(await g.accounts.create({ name: 'Nubank', type: 'corrente', initialBalanceCents: 742000 }), 'nubank')
  must(await g.accounts.create({ name: 'Reserva', type: 'poupanca', initialBalanceCents: 1850000 }), 'reserva')
  must(await g.cards.create({ name: 'Roxinho', limitCents: 800000, closingDay: 3, dueDay: 15, payAccountId: nubank.id, artKey: 'contas/carteira' }), 'roxinho')
  return 'ok'
})().catch((e) => ({ error: String(e && e.message || e) }))`

/** O que conferir à mão: as contas fixas, os lançamentos que elas criaram e a fatura do cartão. */
const READ = `(async () => {
  const g = window.grao
  const list = await g.recurrences.list()
  const tx = await g.transactions.list({ limit: 500 })
  const cards = await g.cards.list()
  const invoices = cards.length ? await g.cards.invoices(cards[0].id) : null
  return {
    recurrences: list.map((r) => ({ id: r.id, description: r.description, state: r.state, attention: r.attention, auto: r.auto,
      accountId: r.accountId, cardId: r.cardId, startDate: r.startDate, endDate: r.endDate, paused: r.paused,
      generatedThrough: r.generatedThrough, amounts: r.amounts, currentAmountCents: r.currentAmountCents,
      nextDate: r.nextDate, monthCents: r.monthCents, pausedReason: r.pausedReason })),
    transactions: tx.rows.filter((t) => t.recurrence).map((t) => ({ id: t.id, description: t.description, date: t.date,
      status: t.status, amountCents: t.amountCents, accountId: t.accountId, cardId: t.cardId, invoiceId: t.invoiceId, recurrence: t.recurrence })),
    invoices: invoices && invoices.ok ? invoices.value.map((v) => ({ id: v.id, closeMonth: v.closeMonth, dueDate: v.dueDate,
      purchasesCents: v.purchasesCents, state: v.state })) : invoices
  }
})().catch((e) => ({ error: String(e && e.message || e) }))`

export async function recorrentesScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, fill, fillLabel, key, shot, sidebar, each } = tools(win, dir)
  const blur = () => js(`document.activeElement?.blur()`)
  const bottom = () => js(`[...document.querySelectorAll('[data-dialog-body]')].forEach((b) => { b.scrollTop = 99999 })`)
  const top = () => js(`[...document.querySelectorAll('[data-dialog-body]')].forEach((b) => { b.scrollTop = 0 })`)
  /** Botão da janela do topo (a última aberta) com o texto exato. */
  const clickTop = (text: string) =>
    js(`(() => {
      const d = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].pop()
      const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)})
      if (b) b.click()
      return !!b
    })()`)
  const picker = async (index: number, option: string) => {
    await js(`[...document.querySelectorAll('[role="dialog"]')].pop()?.querySelectorAll('button[aria-haspopup="listbox"]')[${index}]?.click()`)
    await wait(300)
    await clickText('[role="option"]', option)
    await wait(300)
  }
  const go = async () => {
    await clickLabel('Início')
    await wait(500)
    await clickLabel('Contas fixas')
    await wait(1000)
  }
  const newBill = async () => {
    await clickText('main button', 'Nova conta fixa')
    await wait(800)
  }
  const fillBill = async (b: { amount: string; name: string; where: string; category: string; day: string; auto?: boolean; start?: string }) => {
    await fill('[role="dialog"] input[inputmode="decimal"]', b.amount)
    await fillLabel('Descrição', b.name)
    await picker(0, b.where)
    await picker(1, b.category)
    await fillLabel('Dia da cobrança', b.day)
    if (b.start) await fillLabel('Primeira cobrança', b.start)
    if (b.auto) await clickText('[role="dialog"] button[role="switch"]', 'Lançar automaticamente')
    await blur()
  }
  const create = async () => {
    await clickTop('Criar conta fixa')
    await wait(1400)
  }
  const openBill = async (name: string) => {
    await js(`[...document.querySelectorAll('main li button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})?.click()`)
    await wait(900)
  }
  const action = async (label: string) => {
    await js(`[...document.querySelectorAll('[role="dialog"] ul[aria-label="Ações"] button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))?.click()`)
    await wait(800)
  }
  const closeAll = async () => {
    for (let i = 0; i < 3; i++) {
      key('Escape')
      await wait(450)
    }
  }
  const today = todayLocal()
  const plus = (days: number) => {
    const d = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) + days)
    return todayLocal(d)
  }

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  await sidebar('open')
  await each(async (w) => {
    await go()
    await shot(`c-13-vazio-${w}`, 1000)
  })

  log('dados:', JSON.stringify(await js(SEED, 20000)))
  await sidebar('open')
  await go()

  // Os formulários (sem salvar), nos dois tamanhos: na conta, e no cartão.
  await each(async (w) => {
    await go()
    await newBill()
    await fillBill({ amount: '99,90', name: 'Internet', where: 'Nubank', category: 'Internet e telefone', day: '13' })
    await top()
    await shot(`c-13-form-conta-${w}`, 700)
    await bottom()
    await shot(`c-13-form-conta-fim-${w}`, 600)
    await closeAll()
    await newBill()
    await fillBill({ amount: '55,90', name: 'Streaming', where: 'Roxinho', category: 'Assinaturas', day: '20' })
    await bottom()
    await shot(`c-13-form-cartao-${w}`, 700)
    await closeAll()
  })

  // Pela tela, de verdade: as contas fixas.
  const lastMonth13 = todayLocal(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 13))
  const lastMonth15 = todayLocal(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 15))
  const lastMonth25 = todayLocal(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 25))
  const bills = [
    // Começa no mês passado: já tem uma cobrança feita (pendente), e "mudar o dia" encerra e cria outra.
    { amount: '99,90', name: 'Internet', where: 'Nubank', category: 'Internet e telefone', day: '13', start: lastMonth13 },
    { amount: '119,00', name: 'Academia', where: 'Nubank', category: 'Academia', day: '5', auto: true },
    { amount: '55,90', name: 'Streaming', where: 'Roxinho', category: 'Assinaturas', day: '20' },
    { amount: '49,90', name: 'Celular', where: 'Nubank', category: 'Internet e telefone', day: '22', auto: true },
    { amount: '89,00', name: 'Curso de inglês', where: 'Nubank', category: 'Educação', day: '15', start: lastMonth15 },
    { amount: '64,30', name: 'Seguro do celular', where: 'Reserva', category: 'Outros', day: '28', auto: true },
    // Dia 25, cobrada no mês passado: mudar para o dia 5 (que já passou neste mês) pergunta o que fazer com este mês.
    { amount: '1.450,00', name: 'Aluguel', where: 'Nubank', category: 'Aluguel', day: '25', start: lastMonth25, auto: true },
    { amount: '180,00', name: 'Água e luz', where: 'Nubank', category: 'Contas de casa', day: String(Number(today.slice(8, 10))) }
  ]
  for (const b of bills) {
    await newBill()
    await fillBill(b)
    await create()
  }

  // Valor novo no streaming, a partir de uma data no futuro (o diálogo nos dois tamanhos; grava no fim).
  const future = plus(70)
  await each(async (w) => {
    await go()
    await openBill('Streaming')
    await action('Mudar o valor')
    await fillLabel('A partir de', future)
    await js(`(() => { const d = [...document.querySelectorAll('[role="dialog"]')].pop(); const i = d.querySelector('input[inputmode="decimal"]'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '62,90'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await blur()
    await shot(`c-13-valor-${w}`, 700)
    if (w === 1040) {
      await clickTop('Mudar o valor')
      await wait(1200)
    }
    await closeAll()
  })

  // Pausar (o diálogo nos dois tamanhos), pausar e retomar a academia; o celular fica pausado.
  await each(async (w) => {
    await go()
    await openBill('Academia')
    await action('Pausar')
    await shot(`c-13-pausar-${w}`, 700)
    await closeAll()
  })
  await go()
  await openBill('Academia')
  await action('Pausar')
  await clickTop('Pausar')
  await wait(1200)
  await closeAll()
  await each(async (w) => {
    await go()
    await openBill('Academia')
    await action('Retomar')
    await shot(`c-13-retomar-${w}`, 700)
    if (w === 1040) {
      await clickTop('Retomar')
      await wait(1200)
    }
    await closeAll()
  })
  await go()
  await openBill('Celular')
  await action('Pausar')
  await clickTop('Pausar')
  await wait(1200)
  await closeAll()

  // Mudar o dia: a internet passa do dia 13 para o 20 (o formulário com a frase nos dois tamanhos).
  await each(async (w) => {
    await go()
    await openBill('Internet')
    await action('Mudar o dia ou onde cobra')
    await fillLabel('Dia da cobrança', '20')
    await blur()
    await js(`[...document.querySelectorAll('[data-dialog-body]')].pop()?.scrollTo(0, 99999)`)
    await shot(`c-13-mudar-dia-${w}`, 700)
    if (w === 1040) {
      await clickTop('Salvar')
      await wait(1600)
    }
    await closeAll()
  })

  // Mudar o dia do aluguel, do 25 para o 5: o dia 5 deste mês já passou e este mês ainda não foi cobrado.
  // As duas saídas, nos dois tamanhos; grava a padrão ("cobrar este mês também").
  await each(async (w) => {
    await go()
    await openBill('Aluguel')
    await action('Mudar o dia ou onde cobra')
    await fillLabel('Dia da cobrança', '5')
    await blur()
    await js(`[...document.querySelectorAll('[role="dialog"] [role="radiogroup"]')].pop()?.scrollIntoView({ block: 'center' })`)
    await shot(`c-13-mudar-escolha-${w}`, 700)
    if (w === 1040) {
      await clickTop('Salvar')
      await wait(1600)
    }
    await closeAll()
  })

  // Encerrar o curso (sem cobranças a partir de hoje: fica encerrada já), nos dois tamanhos; grava no fim.
  await each(async (w) => {
    await go()
    await openBill('Curso de inglês')
    await action('Encerrar')
    await fillLabel('Sem cobranças a partir de', today)
    await blur()
    await shot(`c-13-encerrar-${w}`, 700)
    if (w === 1040) {
      await clickTop('Encerrar')
      await wait(1200)
    }
    await closeAll()
  })

  // A conta Reserva arquivada (o seguro pausa pelo motivo) e "precisa de atenção" na água e luz.
  log('arquivar:', JSON.stringify(await js(`(async () => { const a = (await window.grao.accounts.list()).find((x) => x.name === 'Reserva'); return window.grao.accounts.update(a.id, { archived: true }) })()`)))
  const db = openDb(join(app.getPath('userData'), DB_FILE))
  try {
    db.run(`UPDATE recurrences SET generated_through = ? WHERE description = 'Água e luz'`, plus(6))
  } finally {
    db.close()
  }

  await sidebar('open')
  await each(async (w) => {
    await go()
    await shot(`c-13-lista-${w}`, 1400)
    await js(`document.querySelector('main [aria-controls="contas-fixas-encerradas"]')?.scrollIntoView({ block: 'end' })`)
    await clickText('main button', 'Encerradas')
    await wait(700)
    await js(`document.querySelector('#contas-fixas-encerradas')?.scrollIntoView({ block: 'end' })`)
    await shot(`c-13-encerradas-${w}`, 700)
    await clickText('main button', 'Encerradas')
    await openBill('Água e luz')
    await shot(`c-13-atencao-${w}`, 900)
    await action('Voltar a cobrar')
    await closeAll()
    await openBill('Streaming')
    await shot(`c-13-detalhe-${w}`, 900)
    // O fim do detalhe (as ações): o topo da gaveta (título e fechar) continua fixo.
    await js(`[...document.querySelectorAll('[data-dialog-body]')].pop()?.scrollTo(0, 99999)`)
    await shot(`c-13-detalhe-fim-${w}`, 700)
    await closeAll()
  })
  await sidebar('closed')
  await each(async (w) => {
    await go()
    await shot(`c-13-lista-fechado-${w}`, 1400)
  })
  await sidebar('open')

  const read = await js(READ, 15000)
  writeFileSync(join(dir, 'c-13-verificacao.json'), JSON.stringify({ today, future, read }, null, 2), 'utf8')
  log('verificação gravada')

  // Lançamentos e a fatura do cartão, onde a tela disse que as cobranças entrariam.
  await each(async (w) => {
    await clickLabel('Lançamentos')
    await wait(1400)
    await shot(`c-13-lancamentos-${w}`, 800)
  })
}
