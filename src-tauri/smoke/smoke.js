// Roteiro da fumaça (só em build de depuração). O Rust o injeta a cada carga de página, com
// window.__GRAO_SMOKE_STAGE__ = número da carga, e espera `smoke_done` com o resultado.
//
// Tudo pela ponte de verdade (`window.grao` → `invoke('grao_call')` → Rust → SQLite na pasta descartável), em
// dois estágios, porque a importação recarrega a página: o estágio 1 (carga 1) cria, paga, exporta, apaga e
// importa; o estágio 2 (carga 2) confere que a importação trouxe de volta o que foi apagado e chama `smoke_done`.
// O estado do estágio 1 passa para o 2 pelo `sessionStorage` (a recarga é na mesma aba).
//
// Esperas: nenhuma por tempo. Cada uma é por uma condição (o DOM, a resposta de um canal, a recarga), com limite e
// uma mensagem que diz o passo. Nada de `requestAnimationFrame` nem de animação: numa janela escondida eles podem
// não andar.
//
// Datas: "hoje" é a data local (a mesma do relógio do Rust, `SystemClock`). Toda conferência vale em qualquer dia,
// inclusive nos dias 29 a 31, no dia do fechamento (10) e em 31 de dezembro (ver cada passo). Se a meia-noite passar
// no meio da fumaça, ela falha dizendo isso, em vez de conferir contas de dois dias diferentes.
;(async () => {
  if (window.__GRAO_SMOKE_RUNNING__) return
  window.__GRAO_SMOKE_RUNNING__ = true

  const STAGE = window.__GRAO_SMOKE_STAGE__
  const KEY = 'grao-smoke'
  // Limites (generosos: a máquina pode estar carregada; o vigia do Rust, 120 s, vale acima de todos).
  const PAGE_MS = 20000
  const CALL_MS = 30000
  const RELOAD_MS = 30000
  const POLL_MS = 25

  const grao = window.grao
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args)

  const pad = (n) => String(n).padStart(2, '0')
  const localToday = () => {
    const d = new Date()
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, POLL_MS))

  /** Espera `test()` ficar verdadeiro, no máximo `limitMs`. */
  async function waitFor(what, test, limitMs) {
    const deadline = Date.now() + limitMs
    for (;;) {
      if (test()) return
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

  let saved = null
  if (STAGE !== 1) {
    try {
      saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    } catch {
      saved = null
    }
  }
  const state = saved ?? { ok: false, today: localToday(), raf: false, steps: [], created: {}, files: {} }
  state.stage = STAGE
  state.visibilityState = document.visibilityState
  const created = state.created
  const save = () => sessionStorage.setItem(KEY, JSON.stringify(state))

  let current = 'roteiro'
  /** Um passo: roda `body` e o grava como feito (com o tempo dele e o que ele contar). */
  async function step(name, body) {
    current = name
    const started = performance.now()
    const detail = await body()
    state.steps.push({ name, ok: true, ms: Math.round(performance.now() - started), ...(detail === undefined ? {} : { detail }) })
    save()
  }

  try {
    if (STAGE === 1) {
      await step('pagina', pageReady)

      await step('recuperacao', async () => {
        const status = await call('recovery.status', grao.recovery.status())
        expect(status === null, `recovery.status devolveu ${JSON.stringify(status)}`)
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

      // A fatura da parcela 1 é a aberta hoje (ver `compra`). O pagamento de hoje abate a dívida mais antiga, que é
      // essa parcela (3334 contados hoje): a prévia soma 3334 sem sobra. Devido = só a fatura aberta (as parcelas 2 e
      // 3 são comprometido), então o patrimônio é 100000 − 9990 − 3334 = 86676 antes e depois de pagar, em qualquer dia.
      await step('fatura', async () => {
        const invoices = await ok('cards.invoices', grao.cards.invoices(created.cardId))
        const invoice = invoices.find((i) => i.id === created.invoiceId)
        expect(invoice, `cards.invoices não tem a fatura ${created.invoiceId} da parcela 1`)
        expect(invoice.state === 'aberta', `a fatura da parcela 1 devia estar aberta; está ${invoice.state}`)
        const preview = await ok('cards.previewPayment', grao.cards.previewPayment(created.cardId, 3334, state.today))
        const moved = preview.movements.reduce((sum, m) => sum + m.cents, 0)
        expect(moved === 3334 && preview.unallocatedCents === 0, `cards.previewPayment devolveu ${JSON.stringify(preview)}`)
        const before = (await call('dashboard.get', grao.dashboard.get('mes', state.today))).totalCents
        const payment = await ok(
          'cards.pay',
          grao.cards.pay({ cardId: created.cardId, invoiceId: created.invoiceId, accountId: created.accountId, amountCents: 3334, date: state.today })
        )
        created.paymentId = payment.id
        const after = (await call('dashboard.get', grao.dashboard.get('mes', state.today))).totalCents
        expect(before === 86676 && after === before, `dashboard.totalCents antes ${before}, depois ${after}; esperado 86676 nos dois`)
        return { paymentId: payment.id, totalCents: after }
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

      // O backup exportado tem 5 lançamentos (3 parcelas, a cobrança e o pagamento). Depois do `ok` a casca recarrega
      // a página (250 ms depois): o estado vai para o `sessionStorage` antes, e o estágio 2 confere o resultado.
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

      await step('depois', async () => {
        await pageReady()
        const { total, rows } = await installments(created.cardId)
        const ids = rows.map((t) => t.id)
        expect(
          total === 4 && JSON.stringify(ids) === JSON.stringify(created.purchaseIds),
          `depois de importar: parcelas ${JSON.stringify(ids)} (total ${total}); esperado ${JSON.stringify(created.purchaseIds)} e total 4`
        )
        const accounts = await call('accounts.list', grao.accounts.list())
        expect(
          accounts.length === 1 && accounts[0].name === 'Conta da fumaça',
          `accounts.list depois de importar: ${JSON.stringify(accounts)}`
        )
        const copies = await call('backup.otherCopies', grao.backup.otherCopies())
        expect(copies === 1, `backup.otherCopies = ${copies}, esperado 1 (a cópia de antes de importar)`)
        expect(localToday() === state.today, `a data mudou durante a fumaça (${state.today} → ${localToday()}): rode de novo`)
      })
      state.ok = true
    } else {
      throw new Error(`carga de página inesperada (${STAGE}): só a importação devia recarregar`)
    }
  } catch (error) {
    state.ok = false
    state.error = error instanceof Error ? error.message : String(error)
    const failed = { name: current, ok: false, error: state.error }
    if (state.steps[state.steps.length - 1]?.name === current) state.steps[state.steps.length - 1] = failed
    else state.steps.push(failed)
  }
  // `importing` só servia à passagem entre os estágios.
  delete state.importing
  await invoke('smoke_done', { result: state })
})()
