// Roteiro da fumaça (só em build de depuração). O Rust o injeta a cada carga de página, com
// window.__GRAO_SMOKE_STAGE__ = número da carga, e espera `smoke_done` com o resultado.
//
// Pela ponte de verdade (`window.grao` → `invoke('grao_call')` → Rust → SQLite na pasta descartável), em dois
// estágios, porque a importação recarrega a página: o estágio 1 (carga 1) cria, paga, exporta, apaga e importa; o
// estágio 2 (carga 2) confere que a importação trouxe de volta o que foi apagado e que a tela Início mostra os
// números do cenário, lança um pela interface e chama `smoke_done`. O estado do estágio 1 passa para o 2 pelo
// `sessionStorage` (a recarga é na mesma aba). O passo `tela` é o único que anda pela interface: cliques e textos
// por eventos sintéticos do DOM (nenhuma entrada do sistema, nenhum foco de verdade).
//
// Cada passo avisa o Rust quando começa e quando acaba (`smoke_step`): se o vigia do tempo encerrar a fumaça, o
// resultado diz em que carga o roteiro rodou e em que passo parou.
//
// Esperas: nenhuma por tempo. Cada uma é por uma condição (o DOM, a resposta de um canal, a recarga), com limite e
// uma mensagem que diz o passo. Nada de `requestAnimationFrame` nem de animação: numa janela escondida eles podem
// não andar (a tela Início é conferida por textos fixos, não pelo número que rola).
//
// Datas: "hoje" é a data local (a mesma do relógio do Rust, `SystemClock`). Toda conferência vale em qualquer dia,
// inclusive nos dias 1, 29 a 31, no fechamento (10), no vencimento (20) e em 31 de dezembro (ver cada passo). Se a
// meia-noite passar no meio da fumaça, a falha começa com DAY_CHANGED e o `scripts/smoke.mjs` roda de novo uma vez.
//
// MUDAM JUNTOS: os passos 'recuperacao' a 'tela' estão refeitos em Rust, pelos mesmos canais e com as mesmas
// conferências, em `src-tauri/src/shell/smoke/tests.rs` (`run_script`, provado em vários dias com relógio parado). Um
// teste de lá falha se os nomes dos passos daqui e de lá não baterem.
;(async () => {
  if (window.__GRAO_SMOKE_RUNNING__) return
  window.__GRAO_SMOKE_RUNNING__ = true

  const STAGE = window.__GRAO_SMOKE_STAGE__
  const KEY = 'grao-smoke'
  const GENERIC = 'Algo deu errado. Nada foi alterado.'
  const DAY_CHANGED = 'a data mudou durante a fumaça: rode de novo'
  const SCREEN_DESCRIPTION = 'Lançamento pela tela'
  // Limites (generosos: a máquina pode estar carregada; o vigia do Rust, 120 s, vale acima de todos).
  const PAGE_MS = 20000
  const CALL_MS = 30000
  const RELOAD_MS = 30000
  const POLL_MS = 25

  const grao = window.grao
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args)
  /** Conta ao Rust por onde o roteiro anda (só diagnóstico: uma falha aqui não muda o resultado). */
  const report = (event) => invoke('smoke_step', { event: { stage: STAGE, ...event } }).catch(() => {})

  const pad = (n) => String(n).padStart(2, '0')
  const localToday = () => {
    const d = new Date()
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  /** Datas de calendário (texto, sem fuso): `n` dias depois; `n` meses depois, presa ao último dia do mês. */
  const isoOf = (t) => `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
  const plusDays = (d, n) => {
    const [y, m, day] = d.split('-').map(Number)
    return isoOf(new Date(Date.UTC(y, m - 1, day + n)))
  }
  const plusMonths = (d, n) => {
    const [y, m, day] = d.split('-').map(Number)
    const last = new Date(Date.UTC(y, m - 1 + n + 1, 0))
    return isoOf(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(day, last.getUTCDate()))))
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, POLL_MS))
  /** O texto como a pessoa lê (o espaço que não quebra dos valores vira espaço comum). */
  const plain = (el) => (el?.textContent ?? '').replace(/ /g, ' ')

  /** Espera `test()` ficar verdadeiro, no máximo `limitMs`; `test` pode lançar para falhar antes. */
  async function waitFor(what, test, limitMs) {
    const deadline = Date.now() + limitMs
    for (;;) {
      const value = test()
      if (value) return value
      if (Date.now() > deadline) throw new Error(`${what}: não aconteceu em ${limitMs / 1000} s`)
      await tick()
    }
  }

  /** A resposta de um canal, no máximo em `CALL_MS`. */
  function call(what, promise) {
    let timer
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: sem resposta em ${CALL_MS / 1000} s`)), CALL_MS)
    })
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
  }

  /** O valor de um envelope `{ ok: true, value }`; qualquer outra coisa reprova o passo. */
  async function ok(what, promise) {
    const r = await call(what, promise)
    if (!r || r.ok !== true) throw new Error(`${what} devolveu ${JSON.stringify(r)}`)
    return r.value
  }

  /** O motivo de uma rejeição (`null` se resolveu). */
  const rejection = (what, promise) => call(what, promise.then(() => null, (error) => error))

  function expect(condition, message) {
    if (!condition) throw new Error(message)
  }

  /** A página montou: `#root` tem filhos e o menu já diz "Início". */
  const pageReady = () =>
    waitFor(
      '#root com filhos e o texto "Início"',
      () => (document.getElementById('root')?.children.length ?? 0) > 0 && document.body.textContent.includes('Início'),
      PAGE_MS
    )

  /** As parcelas da compra no cartão, em ordem de parcela (a lista do cartão também traz o pagamento da fatura). */
  async function installments(cardId) {
    const list = await call('transactions.list({ cardId })', grao.transactions.list({ cardId }))
    const rows = list.rows.filter((t) => t.installment !== null).sort((a, b) => a.installment.number - b.installment.number)
    return { total: list.total, rows }
  }

  // --- A interface, por eventos sintéticos -------------------------------------------------------------------

  const outsideDialogs = (el) => !el.closest('[role="dialog"]')
  const buttonNamed = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
  /** A gaveta aberta com este título. */
  const dialogTitled = (title) => [...document.querySelectorAll('[role="dialog"]')].find((d) => d.querySelector('h2')?.textContent === title)
  /** O campo de um `<label for>` com este texto. */
  function fieldLabelled(root, text) {
    const label = [...root.querySelectorAll('label')].find((l) => l.textContent.trim() === text)
    return label ? document.getElementById(label.htmlFor) : null
  }
  /** O botão de um seletor (`Picker`) cujo rótulo externo tem este texto (`aria-labelledby="<rótulo> <valor>"`). */
  function pickerLabelled(root, text) {
    const label = [...root.querySelectorAll('span[id]')].find((s) => s.textContent.trim() === text)
    if (!label) return null
    return [...root.querySelectorAll('button[aria-haspopup="listbox"]')].find((b) => (b.getAttribute('aria-labelledby') ?? '').split(' ')[0] === label.id)
  }
  /** Escreve num campo controlado pelo React: o `value` pelo setter nativo e o evento `input` (o `onChange` do React). */
  function type(input, text) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  /** Erros de campo mostrados pelo formulário (o passo falha com eles, sem esperar o limite). */
  function formErrors(root) {
    const shown = [...root.querySelectorAll('[data-field-error]')].map((e) => e.textContent.trim())
    if (shown.length > 0) throw new Error(`o formulário recusou: ${shown.join(' | ')}`)
  }

  // --- O estado e os passos -----------------------------------------------------------------------------------

  let saved = null
  if (STAGE !== 1) {
    try {
      saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    } catch {
      saved = null
    }
  }
  const state = saved ?? { ok: false, today: localToday(), steps: [], created: {}, files: {} }
  state.stage = STAGE
  state.visibilityState = document.visibilityState
  const created = state.created
  const save = () => sessionStorage.setItem(KEY, JSON.stringify(state))

  let current = 'roteiro'
  /** Um passo: avisa o começo, roda `body` e o grava como feito (com o tempo dele e o que ele contar). */
  async function step(name, body) {
    current = name
    await report({ kind: 'start', name })
    const started = performance.now()
    const detail = await body()
    state.steps.push({ name, ok: true, ms: Math.round(performance.now() - started), ...(detail === undefined ? {} : { detail }) })
    save()
    await report({ kind: 'ok', name })
  }

  await report({ kind: 'script' })
  try {
    if (STAGE === 1) {
      await step('pagina', pageReady)

      await step('recuperacao', async () => {
        const status = await call('recovery.status', grao.recovery.status())
        expect(status === null, `recovery.status devolveu ${JSON.stringify(status)}`)
      })

      // O que é da casca, pelo caminho de verdade do Tauri: a barra de título (canal simples: resolve `null` ou
      // rejeita com a frase da guarda), um argumento que o Rust não lê (metade de um par substituto: a frase
      // genérica, nunca o texto do serde) e a faixa do topo no Windows (31 px da barra nativa + 5 px da página).
      await step('casca', async () => {
        const bar = await call("window.titleBar('normal')", grao.window.titleBar('normal'))
        expect(bar === null, `window.titleBar('normal') devolveu ${JSON.stringify(bar)}`)
        const refused = await rejection("window.titleBar('roxo')", grao.window.titleBar('roxo'))
        expect(
          refused instanceof Error && refused.message === 'Dados inválidos: faixa da janela.',
          `window.titleBar('roxo') devia rejeitar com a frase da guarda; veio ${String(refused)}`
        )
        const unreadable = await rejection(
          'argumento ilegível',
          invoke('grao_call', { channel: 'grao:accounts.list', args: '["\\ud800"]' })
        )
        expect(unreadable === GENERIC, `argumento ilegível devia rejeitar com a frase genérica; veio ${String(unreadable)}`)
        const band = document.documentElement.style.getPropertyValue('--titlebar-h')
        expect(!navigator.userAgent.includes('Windows') || band === '5px', `--titlebar-h = ${JSON.stringify(band)}, esperado "5px" no Windows`)
        return { titlebarH: band }
      })

      await step('conta', async () => {
        const before = await call('accounts.list', grao.accounts.list())
        expect(before.length === 0, `a pasta de dados devia começar vazia; accounts.list devolveu ${JSON.stringify(before)}`)
        const account = await ok(
          'accounts.create',
          grao.accounts.create({ name: 'Conta da fumaça', type: 'corrente', initialBalanceCents: 100000 })
        )
        created.accountId = account.id
        const after = await call('accounts.list', grao.accounts.list())
        expect(
          after.length === 1 && after[0].id === account.id && after[0].balanceCents === 100000,
          `accounts.list depois de criar devolveu ${JSON.stringify(after)}`
        )
        return { accountId: account.id }
      })

      await step('cartao', async () => {
        const card = await ok(
          'cards.create',
          grao.cards.create({ name: 'Cartão', limitCents: 500000, closingDay: 10, dueDay: 20, payAccountId: created.accountId, artKey: null })
        )
        created.cardId = card.id
        const list = await call('cards.list', grao.cards.list())
        const row = list.find((c) => c.id === card.id)
        expect(
          list.length === 1 && row && row.name === 'Cartão' && row.limitCents === 500000 && row.closingDay === 10 && row.dueDay === 20 &&
            row.payAccountId === created.accountId && row.archived === false,
          `cards.list devolveu ${JSON.stringify(list.map(({ id, name, limitCents, closingDay, dueDay, payAccountId, archived }) => ({ id, name, limitCents, closingDay, dueDay, payAccountId, archived })))}`
        )
        return { cardId: card.id }
      })

      // Compra de hoje: a parcela 1 cai sempre na fatura aberta hoje (antes do fechamento do mês → a deste mês, que
      // fecha depois de hoje; no dia do fechamento ou depois → a do mês seguinte, que também fecha depois de hoje).
      // As parcelas 2 e 3 caem nos meses seguintes (dia preso ao fim do mês, virada de ano inclusive); a conferência
      // só olha valores e números de parcela, que não dependem do dia.
      await step('compra', async () => {
        const categories = await call('categories.list', grao.categories.list())
        const category = categories.find((c) => c.kind === 'despesa')
        expect(category, `categories.list não tem categoria de despesa: ${JSON.stringify(categories)}`)
        created.categoryId = category.id
        await ok(
          'transactions.create',
          grao.transactions.create({
            kind: 'despesa', status: 'pago', date: state.today, amountCents: 10000,
            accountId: null, cardId: created.cardId, destAccountId: null, categoryId: category.id,
            description: 'Compra da fumaça', notes: '', tags: [], installments: 3
          })
        )
        const { total, rows } = await installments(created.cardId)
        expect(total === 3, `transactions.list({ cardId }).total = ${total}, esperado 3`)
        const amounts = rows.map((t) => t.amountCents)
        expect(JSON.stringify(amounts) === '[3334,3333,3333]', `parcelas = ${JSON.stringify(amounts)}, esperado [3334,3333,3333]`)
        expect(rows.every((t) => t.installment.count === 3), `parcelas sem "de 3": ${JSON.stringify(rows.map((t) => t.installment))}`)
        expect(rows[0].date === state.today, `a parcela 1 devia ser de hoje (${state.today}); veio ${rows[0].date}`)
        created.purchaseIds = rows.map((t) => t.id)
        created.invoiceId = rows[0].invoiceId
        return { purchaseIds: created.purchaseIds, invoiceId: created.invoiceId }
      })

      // Conta fixa mensal que começa hoje: a cobrança de hoje é lançada (paga) na criação, em qualquer dia (o dia 31
      // só prende as próximas ao fim do mês; aqui só existe a de hoje).
      await step('conta-fixa', async () => {
        const recurrence = await ok(
          'recurrences.create',
          grao.recurrences.create({
            kind: 'despesa', accountId: created.accountId, cardId: null, destAccountId: null, categoryId: created.categoryId,
            description: 'Conta fixa da fumaça', notes: '', unit: 'mes', every: 1, startDate: state.today, endDate: null,
            auto: true, amountCents: 9990
          })
        )
        created.recurrenceId = recurrence.id
        const list = await call('recurrences.list', grao.recurrences.list())
        expect(
          list.length === 1 && list[0].id === recurrence.id && list[0].state === 'ativa',
          `recurrences.list devolveu ${JSON.stringify(list.map((r) => ({ id: r.id, state: r.state })))}`
        )
        const charges = await call('transactions.list({ accountId })', grao.transactions.list({ accountId: created.accountId }))
        const charge = charges.rows.find((t) => t.recurrence?.id === recurrence.id)
        expect(
          charges.total === 1 && charge && charge.date === state.today && charge.status === 'pago' && charge.amountCents === 9990,
          `a cobrança de hoje paga não veio: ${JSON.stringify(charges)}`
        )
        created.chargeId = charge.id
        return { recurrenceId: recurrence.id, chargeId: charge.id }
      })

      // Conta fixa com prazo ("3 vezes"), todo mês a partir de amanhã, com a data final na 3ª cobrança (o que o
      // formulário manda): a agenda prevê exatamente as 3 (dia preso ao fim do mês, contado do início: 31/01 → 28/02 →
      // 31/03) e nenhuma 4ª. Começa amanhã: nada é cobrado hoje, e os números dos outros passos não mudam.
      await step('conta-prazo', async () => {
        const start = plusDays(state.today, 1)
        const dates = [0, 1, 2].map((k) => plusMonths(start, k))
        const term = await ok(
          'recurrences.create (3 vezes)',
          grao.recurrences.create({
            kind: 'despesa', accountId: created.accountId, cardId: null, destAccountId: null, categoryId: created.categoryId,
            description: 'Empréstimo da fumaça', notes: '', unit: 'mes', every: 1, startDate: start, endDate: dates[2],
            auto: false, amountCents: 50000
          })
        )
        created.termId = term.id
        const list = await call('recurrences.list', grao.recurrences.list())
        const row = list.find((r) => r.id === term.id)
        expect(
          row && row.state === 'ativa' && row.endDate === dates[2] && row.nextDate === dates[0],
          `a conta com prazo na lista: ${JSON.stringify(row)}`
        )
        const forecast = async (from, to) =>
          (await call('calendar.get', grao.calendar.get(from, to))).filter((i) => i.type === 'previsto' && i.recurrenceId === term.id).map((i) => i.date)
        // De amanhã a 102 dias depois (o calendário dá até 62 dias por pedido: dois pedidos), o que cobre a 4ª, que
        // cairia em até 92 dias.
        const seen = [...(await forecast(start, plusDays(start, 40))), ...(await forecast(plusDays(start, 41), plusDays(start, 102)))]
        expect(JSON.stringify(seen) === JSON.stringify(dates), `previstas ${JSON.stringify(seen)}, esperado só ${JSON.stringify(dates)}`)
        const charges = await call('transactions.list({ accountId })', grao.transactions.list({ accountId: created.accountId }))
        expect(charges.total === 1, `a conta com prazo cobrou antes do dia: ${JSON.stringify(charges.rows.map((t) => t.description))}`)
        return { termId: term.id, dates }
      })

      // A fatura da parcela 1 é a aberta hoje (ver `compra`). O pagamento de hoje abate a dívida mais antiga, que é
      // essa parcela (3334 contados hoje): a prévia soma 3334 sem sobra. Devido = só a fatura aberta (as parcelas 2 e
      // 3 são comprometido), em qualquer dia: as contas caem de 90010 (100000 − 9990) para 86676, o devido nos
      // cartões de 3334 para 0, e o patrimônio fica em 86676 antes e depois de pagar.
      await step('fatura', async () => {
        const invoices = await ok('cards.invoices', grao.cards.invoices(created.cardId))
        const invoice = invoices.find((i) => i.id === created.invoiceId)
        expect(invoice, `cards.invoices não tem a fatura ${created.invoiceId} da parcela 1`)
        expect(invoice.state === 'aberta', `a fatura da parcela 1 devia estar aberta; está ${invoice.state}`)
        const preview = await ok('cards.previewPayment', grao.cards.previewPayment(created.cardId, 3334, state.today))
        const moved = preview.movements.reduce((sum, m) => sum + m.cents, 0)
        expect(moved === 3334 && preview.unallocatedCents === 0, `cards.previewPayment devolveu ${JSON.stringify(preview)}`)
        const numbers = (d) => ({ totalCents: d.totalCents, accountsCents: d.accountsCents, cardsOwedCents: d.cardsOwedCents })
        const before = numbers(await call('dashboard.get', grao.dashboard.get('mes', state.today)))
        const payment = await ok(
          'cards.pay',
          grao.cards.pay({ cardId: created.cardId, invoiceId: created.invoiceId, accountId: created.accountId, amountCents: 3334, date: state.today })
        )
        created.paymentId = payment.id
        const after = numbers(await call('dashboard.get', grao.dashboard.get('mes', state.today)))
        const want = {
          before: { totalCents: 86676, accountsCents: 90010, cardsOwedCents: 3334 },
          after: { totalCents: 86676, accountsCents: 86676, cardsOwedCents: 0 }
        }
        expect(
          JSON.stringify({ before, after }) === JSON.stringify(want),
          `dashboard antes ${JSON.stringify(before)}, depois ${JSON.stringify(after)}; esperado ${JSON.stringify(want)}`
        )
        return { paymentId: payment.id, after }
      })

      await step('exportar', async () => {
        const backup = await ok('backup.export', grao.backup.export())
        const csv = await ok('backup.exportCsv', grao.backup.exportCsv())
        expect(backup.path.endsWith('.grao') && csv.path.endsWith('.csv'), `caminhos exportados: ${backup.path}, ${csv.path}`)
        state.files = { backup: backup.path, csv: csv.path }
        return state.files
      })

      // Apaga a parcela 3 (a lista do cartão fica com 2 parcelas e o pagamento).
      await step('apagar', async () => {
        const removedId = created.purchaseIds[2]
        const removed = await ok('transactions.remove', grao.transactions.remove(removedId))
        expect(removed.id === removedId, `transactions.remove devolveu ${JSON.stringify(removed)}`)
        const { total, rows } = await installments(created.cardId)
        expect(rows.length === 2 && total === 3, `depois de apagar: ${rows.length} parcelas, total ${total}; esperado 2 parcelas e total 3`)
        created.removedId = removedId
      })

      // O backup exportado tem 5 lançamentos (3 parcelas, a cobrança e o pagamento). Depois do `ok` a casca
      // recarrega a página (250 ms depois): o estado vai para o `sessionStorage` antes, e o estágio 2 confere.
      await step('importar', async () => {
        const picked = await call('backup.pick', grao.backup.pick())
        expect(picked && picked.path === state.files.backup, `backup.pick devolveu ${JSON.stringify(picked)}`)
        expect(
          picked.result.ok === true && picked.result.info.transactions === 5 && picked.result.info.accounts === 1,
          `backup.pick: ${JSON.stringify(picked.result)}`
        )
        state.importing = true
        save()
        await ok('backup.import', grao.backup.import(picked.path))
      })
      current = 'importar'
      await waitFor('a página recarregar depois de importar', () => false, RELOAD_MS)
    } else if (STAGE === 2) {
      current = 'depois'
      expect(saved && saved.importing === true, `a página recarregou sem o estado do estágio 1: ${JSON.stringify(saved)}`)
      // A recarga pode chegar antes de o estágio 1 gravar o passo: ela mesma é a prova de que a importação deu certo.
      if (state.steps[state.steps.length - 1]?.name !== 'importar') state.steps.push({ name: 'importar', ok: true, detail: 'confirmado pela recarga' })

      // A tela Início mostra os números do banco importado (textos fixos, não o número que rola): contas 100000 −
      // 9990 − 3334 = 86676, cartões 0 devido e 6666 comprometidos (parcelas 2 e 3), em qualquer dia.
      await step('depois', async () => {
        await pageReady()
        await waitFor(
          'a tela Início mostrar "Contas R$ 866,76" e "Comprometido em parcelas futuras: R$ 66,66"',
          () => {
            const text = plain(document.getElementById('root'))
            return text.includes('Contas R$ 866,76') && text.includes('Comprometido em parcelas futuras: R$ 66,66')
          },
          PAGE_MS
        )
        const { total, rows } = await installments(created.cardId)
        const ids = rows.map((t) => t.id)
        expect(
          total === 4 && JSON.stringify(ids) === JSON.stringify(created.purchaseIds),
          `depois de importar: parcelas ${JSON.stringify(ids)} (total ${total}); esperado ${JSON.stringify(created.purchaseIds)} e total 4`
        )
        const accounts = await call('accounts.list', grao.accounts.list())
        expect(
          accounts.length === 1 && accounts[0].name === 'Conta da fumaça' && accounts[0].balanceCents === 86676,
          `accounts.list depois de importar: ${JSON.stringify(accounts)}`
        )
        const copies = await call('backup.otherCopies', grao.backup.otherCopies())
        expect(copies === 1, `backup.otherCopies = ${copies}, esperado 1 (a cópia de antes de importar)`)
      })
      // Pela interface, depois da recarga (antes dela o cache da tela ainda não sabe das contas criadas pela ponte: o
      // formulário mostraria "Crie uma conta primeiro"): Lançamentos no menu, "Lançar", valor, descrição, categoria (a primeira da lista), "Lançar"
      // do formulário; espera a linha na lista e a lê de volta pela ponte (o Rust a procura no banco pelo id).
      // "Onde" fica o padrão (a única conta), a data a de hoje e a situação "Pago".
      await step('tela', async () => {
        const nav = document.querySelector('button[aria-label="Lançamentos"]')
        expect(nav, 'o menu não tem o botão "Lançamentos"')
        nav.click()
        const launch = await waitFor(
          'a tela Lançamentos abrir com o botão "Lançar"',
          () => nav.getAttribute('aria-current') === 'page' && [...document.querySelectorAll('button')].find((b) => outsideDialogs(b) && b.textContent.trim() === 'Lançar'),
          PAGE_MS
        )
        launch.click()
        const dialog = await waitFor('a gaveta "Novo lançamento" abrir', () => dialogTitled('Novo lançamento')?.querySelector('form') && dialogTitled('Novo lançamento'), PAGE_MS).catch((error) => {
          const dialogs = [...document.querySelectorAll('[role="dialog"]')].map((d) => d.querySelector('h2')?.textContent ?? plain(d).slice(0, 80))
          throw new Error(`${error.message} (botão clicado: ${launch.outerHTML.slice(0, 200)}; diálogos: ${JSON.stringify(dialogs)})`)
        })
        const amount = fieldLabelled(dialog, 'Valor')
        const description = fieldLabelled(dialog, 'Descrição')
        expect(amount && description, 'o formulário não tem os campos "Valor" e "Descrição"')
        type(amount, '12,34')
        type(description, SCREEN_DESCRIPTION)
        const where = pickerLabelled(dialog, 'Onde')
        expect(where, 'o formulário não tem o seletor "Onde"')
        await waitFor('"Onde" ficar na conta da fumaça', () => where.textContent.includes('Conta da fumaça'), PAGE_MS)
        const category = pickerLabelled(dialog, 'Categoria')
        expect(category, 'o formulário não tem o seletor "Categoria"')
        category.click()
        const option = await waitFor(
          'a lista de categorias abrir',
          () => category.parentElement.querySelector('[role="listbox"] [role="option"]'),
          PAGE_MS
        )
        const categoryName = option.textContent.trim()
        // Os textos da opção (o nome da categoria e, se houver, a dica): a categoria gravada tem de ser esta.
        const optionTexts = [...option.querySelectorAll('span')].map((span) => span.textContent.trim())
        option.click()
        await waitFor(`a categoria "${categoryName}" ficar escolhida`, () => category.textContent.includes(categoryName), PAGE_MS)
        const submit = dialog.querySelector('button[type="submit"]') ?? document.querySelector(`button[type="submit"][form="${dialog.querySelector('form').id}"]`)
        expect(submit, 'o formulário não tem o botão de enviar')
        await waitFor('o botão "Lançar" do formulário ficar ativo', () => !submit.disabled, PAGE_MS)
        submit.click()
        await waitFor(
          `a linha "${SCREEN_DESCRIPTION}" aparecer na lista`,
          () => {
            formErrors(dialog)
            return [...document.querySelectorAll('section[aria-label]')].some((s) => outsideDialogs(s) && s.textContent.includes(SCREEN_DESCRIPTION))
          },
          PAGE_MS
        )
        const found = await call('transactions.list({ search })', grao.transactions.list({ search: SCREEN_DESCRIPTION }))
        const row = found.rows[0]
        expect(
          found.total === 1 && row.amountCents === 1234 && row.kind === 'despesa' && row.status === 'pago' && row.date === state.today &&
            row.accountId === created.accountId && row.cardId === null && row.categoryId !== null,
          `o lançamento da tela, lido pela ponte: ${JSON.stringify(found)}`
        )
        const categories = await call('categories.list()', grao.categories.list())
        const saved = categories.find((c) => c.id === row.categoryId)
        expect(
          saved && optionTexts.includes(saved.name),
          `a categoria gravada (${JSON.stringify(saved)}) não é a escolhida no formulário (${JSON.stringify(optionTexts)})`
        )
        created.screenTxId = row.id
        return { screenTxId: row.id, category: categoryName }
      })

      state.ok = true
    } else {
      throw new Error(`carga de página inesperada (${STAGE}): só a importação devia recarregar`)
    }
  } catch (error) {
    state.ok = false
    const message = error instanceof Error ? error.message : String(error)
    // Um dia virado explica qualquer conta que não bate: a falha diz isso primeiro (e a fumaça roda de novo).
    const today = localToday()
    state.error = today === state.today ? message : `${DAY_CHANGED} (${state.today} → ${today}): ${message}`
    const failed = { name: current, ok: false, error: state.error }
    if (state.steps[state.steps.length - 1]?.name === current) state.steps[state.steps.length - 1] = failed
    else state.steps.push(failed)
    await report({ kind: 'fail', name: current, error: state.error })
  }
  if (state.ok && localToday() !== state.today) {
    state.ok = false
    state.error = `${DAY_CHANGED} (${state.today} → ${localToday()})`
    state.steps.push({ name: 'data', ok: false, error: state.error })
  }
  // `importing` só servia à passagem entre os estágios.
  delete state.importing
  try {
    await invoke('smoke_done', { result: state })
  } catch (error) {
    // `final`: o Rust encerra a fumaça na hora (código 1) em vez de esperar o vigia do tempo.
    await report({ kind: 'fail', name: 'smoke_done (envio)', error: String(error), final: true })
  }
})().catch((error) => {
  // Um erro fora dos passos (nem `report` existe aqui): só o console; o vigia do Rust encerra.
  console.error('fumaça: o roteiro caiu fora dos passos', error)
})
