// Os dados de demonstração das capturas: inventados, gravados pelos canais de verdade (os mesmos que a tela usa),
// num banco descartável. Quatro contas (duas com meta), dois cartões (um com a fatura paga e outro com uma fechada a
// pagar, os dois com a fatura aberta), duas compras parceladas, cinco contas fixas (uma delas um empréstimo em
// 3 vezes), duas pessoas que usam o cartão, quatro limites de categoria e uns quarenta e cinco lançamentos dos dois
// últimos meses.
// Nenhuma pessoa de verdade; lugares genéricos ("Mercado", "Farmácia").
//
// As datas são relativas ao "agora" parado das capturas: `dia(-2, 7)` é o dia 7 de dois meses antes.

/** `call(canal, ...args)` responde o que a promessa da ponte resolveria (ou lança com a mensagem da rejeição). */
export async function seed(call, now) {
  const [year, month, today] = now.slice(0, 10).split('-').map(Number)
  const pad = (n) => String(n).padStart(2, '0')
  /** O dia `d` do mês `offset` meses antes (ou depois) do mês de hoje. */
  const dia = (offset, d) => {
    const m = new Date(Date.UTC(year, month - 1 + offset, 1))
    return `${m.getUTCFullYear()}-${pad(m.getUTCMonth() + 1)}-${pad(d)}`
  }
  const reais = (v) => Math.round(v * 100)

  /** Os canais com envelope: o valor, ou erro com a mensagem. */
  const ok = async (channel, ...args) => {
    const r = await call(channel, ...args)
    if (!r || r.ok !== true) throw new Error(`${channel}: ${r?.error ?? JSON.stringify(r)}`)
    return r.value
  }

  // ---- Categorias (as que o app cria) ----
  const categories = await call('grao:categories.list')
  const cat = (name, kind = 'despesa') => {
    const c = categories.find((x) => x.name === name && x.kind === kind)
    if (!c) throw new Error(`categoria ${name} (${kind}) não existe`)
    return c.id
  }

  // ---- Contas ----
  const account = async (input) => ({ account: (await ok('grao:accounts.create', input)).id })
  const card = async (input) => ({ card: (await ok('grao:cards.create', input)).id })
  const corrente = await account({ name: 'Conta corrente', type: 'corrente', initialBalanceCents: reais(1280) })
  const poupanca = await account({ name: 'Poupança', type: 'poupanca', initialBalanceCents: reais(8000) })
  const carteira = await account({ name: 'Carteira', type: 'carteira', initialBalanceCents: reais(120) })
  const viagem = await account({ name: 'Viagem', type: 'poupanca', initialBalanceCents: reais(1500) })

  // ---- Metas (Planejar e Metas): a reserva na poupança e a viagem numa caixinha ----
  await ok('grao:goals.set', poupanca.account, { goalCents: reais(20000), goalDate: dia(12, 1), goalArt: 'metas/reserva', yieldBp: 85, saved: true })
  await ok('grao:goals.set', viagem.account, { goalCents: reais(6000), goalDate: dia(7, 1), goalArt: 'metas/viagem', saved: true })

  // ---- Limites do mês por categoria ----
  for (const [name, value] of [['Mercado', 1200], ['Restaurante', 300], ['Delivery', 150], ['Combustível', 250]]) {
    await ok('grao:budgets.set', cat(name), reais(value))
  }

  // ---- Pessoas que usam o cartão ----
  const ana = (await ok('grao:people.create', 'Ana')).id
  const marcos = (await ok('grao:people.create', 'Marcos')).id

  // ---- Cartões ----
  // Azul: fecha dia 25, vence dia 5 (as fechadas já pagas; a aberta acumula as compras do mês).
  // Verde: fecha dia 3, vence dia 12 (a última fechada ainda a pagar, as anteriores pagas).
  const azul = await card({
    name: 'Cartão Azul', limitCents: reais(8000), closingDay: 25, dueDay: 5, payAccountId: corrente.account, artKey: 'contas/corrente'
  })
  const verde = await card({
    name: 'Cartão Verde', limitCents: reais(3500), closingDay: 3, dueDay: 12, payAccountId: corrente.account, artKey: 'contas/carteira'
  })

  // ---- Lançamentos ----
  /** `where`: `{ account: id }` ou `{ card: id }` (contas e cartões têm ids próprios, que se repetem). */
  const tx = (date, description, value, where, category, tags = [], extra = {}) =>
    ok('grao:transactions.create', {
      kind: extra.kind ?? 'despesa',
      status: extra.status ?? 'pago',
      date,
      amountCents: reais(value),
      accountId: where.account ?? null,
      cardId: where.card ?? null,
      destAccountId: null,
      categoryId: category,
      description,
      notes: '',
      tags,
      ...(extra.person ? { personId: extra.person } : {}),
      ...(extra.installments ? { installments: extra.installments } : {})
    })
  const receita = (date, description, value, category, tags = []) =>
    tx(date, description, value, corrente, cat(category, 'receita'), tags, { kind: 'receita' })
  const transfer = (date, description, value, from, to) =>
    ok('grao:transactions.create', {
      kind: 'transferencia', status: 'pago', date, amountCents: reais(value), accountId: from.account, cardId: null,
      destAccountId: to.account, categoryId: null, description, notes: '', tags: []
    })

  const list = [
    // Dois meses atrás
    () => receita(dia(-2, 5), 'Salário', 5400, 'Salário'),
    () => transfer(dia(-2, 5), 'Guardar do mês', 2000, corrente, poupanca),
    () => tx(dia(-2, 7), 'Mercado', 389.4, azul, cat('Mercado'), ['casa']),
    () => tx(dia(-2, 9), 'Padaria', 18.5, carteira, cat('Mercado')),
    () => tx(dia(-2, 11), 'Posto de combustível', 220, verde, cat('Combustível')),
    () => tx(dia(-2, 14), 'Farmácia', 64.9, corrente, cat('Farmácia'), ['saúde']),
    () => tx(dia(-2, 17), 'Restaurante', 132, azul, cat('Restaurante'), ['fim de semana']),
    () => tx(dia(-2, 19), 'Corrida de app', 27.8, verde, cat('Transporte')),
    () => tx(dia(-2, 22), 'Mercado', 276.15, azul, cat('Mercado'), ['casa']),
    () => tx(dia(-2, 24), 'Cinema', 58, verde, cat('Lazer'), ['fim de semana']),
    () => tx(dia(-2, 27), 'Pedido de comida', 49.9, azul, cat('Delivery')),
    () => tx(dia(-2, 30), 'Conta de luz', 187.42, corrente, cat('Contas de casa'), ['casa']),
    // Mês passado
    () => transfer(dia(-1, 1), 'Saque', 200, corrente, carteira),
    () => tx(dia(-1, 2), 'Feira', 46, carteira, cat('Mercado'), ['casa']),
    () => receita(dia(-1, 5), 'Salário', 5400, 'Salário'),
    () => transfer(dia(-1, 5), 'Guardar do mês', 2000, corrente, poupanca),
    () => tx(dia(-1, 6), 'Mercado', 431.82, azul, cat('Mercado'), ['casa']),
    () => tx(dia(-1, 9), 'Posto de combustível', 210, verde, cat('Combustível')),
    () => tx(dia(-1, 12), 'Geladeira', 3299, azul, cat('Compras'), ['casa'], { installments: 10 }),
    () => tx(dia(-1, 13), 'Farmácia', 38.7, carteira, cat('Farmácia'), ['saúde']),
    () => tx(dia(-1, 15), 'Restaurante', 96.5, verde, cat('Restaurante'), ['fim de semana']),
    () => receita(dia(-1, 18), 'Projeto de design', 1200, 'Freelance', ['trabalho']),
    () => tx(dia(-1, 19), 'Corrida de app', 31.4, verde, cat('Transporte')),
    () => tx(dia(-1, 21), 'Mercado', 302.66, azul, cat('Mercado'), ['casa']),
    () => tx(dia(-1, 23), 'Presente de aniversário', 150, azul, cat('Presentes'), ['presente']),
    () => tx(dia(-1, 25), 'Conta de luz', 174.1, corrente, cat('Contas de casa'), ['casa']),
    () => tx(dia(-1, 26), 'Pedido de comida', 62.3, azul, cat('Delivery')),
    () => tx(dia(-1, 28), 'Livraria', 89.9, verde, cat('Educação')),
    () => tx(dia(-1, 29), 'Cabeleireiro', 70, carteira, cat('Cuidados pessoais')),
    // Este mês
    () => tx(dia(0, 1), 'Feira', 52, carteira, cat('Mercado'), ['casa']),
    () => tx(dia(0, 2), 'Posto de combustível', 230, verde, cat('Combustível')),
    () => tx(dia(0, 4), 'Mercado', 458.19, azul, cat('Mercado'), ['casa']),
    () => receita(dia(0, 5), 'Salário', 5400, 'Salário'),
    () => transfer(dia(0, 5), 'Guardar do mês', 2000, corrente, poupanca),
    () => tx(dia(0, 6), 'Restaurante', 148, azul, cat('Restaurante'), ['fim de semana']),
    () => tx(dia(0, 7), 'Farmácia', 72.35, corrente, cat('Farmácia'), ['saúde']),
    () => tx(dia(0, 8), 'Corrida de app', 24.6, verde, cat('Transporte')),
    () => tx(dia(0, 9), 'Padaria', 21.3, carteira, cat('Mercado')),
    // De outras pessoas, no cartão: o que a Ana gastou e pagou em parte, e o fone do Marcos em 4 vezes
    () => tx(dia(-1, 16), 'Tênis', 280, azul, cat('Roupas'), [], { person: ana }),
    () => tx(dia(0, 3), 'Farmácia', 46.8, azul, cat('Farmácia'), [], { person: ana }),
    () => tx(dia(-1, 20), 'Fone de ouvido', 360, verde, cat('Compras'), [], { installments: 4, person: marcos }),
    () => tx(dia(0, 6), 'Pix da Ana', 150, corrente, cat('Reembolso', 'receita'), [], { kind: 'receita', person: ana }),
    () => transfer(dia(0, 5), 'Guardar para a viagem', 400, corrente, viagem),
    () => tx(dia(0, Math.min(today, 28)), 'Café', 12, carteira, cat('Restaurante')),
    // Ainda a pagar
    () => tx(dia(0, 18), 'Dentista', 250, corrente, cat('Saúde'), ['saúde'], { status: 'pendente' })
  ]
  for (const [i, make] of list.entries()) {
    try {
      await make()
    } catch (error) {
      throw new Error(`lançamento ${i + 1} da lista: ${error.message}`)
    }
  }

  // ---- Contas fixas (começaram dois meses atrás) ----
  const fixed = (description, value, day, where, category, auto) =>
    ok('grao:recurrences.create', {
      kind: 'despesa', accountId: where.account ?? null, cardId: where.card ?? null, destAccountId: null,
      categoryId: cat(category), description, notes: '', unit: 'mes', every: 1, startDate: dia(-2, day), endDate: null,
      auto, amountCents: reais(value)
    })
  const aluguel = await fixed('Aluguel', 1850, 5, corrente, 'Aluguel', false)
  await fixed('Internet', 119.9, 15, corrente, 'Internet e telefone', true)
  const academia = await fixed('Academia', 99.9, Math.min(today, 28), corrente, 'Academia', false)
  await fixed('Streaming', 44.9, 20, azul, 'Assinaturas', true)

  // Um empréstimo em 3 vezes (conta fixa com prazo): a 1ª no mês passado (já paga), a 2ª neste mês, ainda pela
  // frente, e a 3ª no mês que vem. A data final é a da 3ª, como o formulário manda ("Até quando" → 3 vezes).
  const loanDay = Math.min(today + 12, 28)
  await ok('grao:recurrences.create', {
    kind: 'despesa', accountId: corrente.account, cardId: null, destAccountId: null, categoryId: cat('Outros'),
    description: 'Empréstimo', notes: '', unit: 'mes', every: 1, startDate: dia(-1, loanDay), endDate: dia(1, loanDay),
    auto: true, amountCents: reais(450)
  })

  // As cobranças que já venceram foram pagas na data; a da academia de hoje fica pendente.
  const { rows: pending } = await call('grao:transactions.list', { status: 'pendente', limit: 100 })
  for (const t of pending) {
    if (t.recurrence?.id !== aluguel.id && t.recurrence?.id !== academia.id) continue
    if (t.recurrence.id === academia.id && t.date === dia(0, Math.min(today, 28))) continue
    await ok('grao:transactions.update', t.id, {
      kind: t.kind, status: 'pago', date: t.date, amountCents: t.amountCents, accountId: t.accountId, cardId: t.cardId,
      destAccountId: t.destAccountId, categoryId: t.categoryId, description: t.description, notes: t.notes, tags: t.tags
    })
  }

  // ---- Faturas pagas (a fechada mais antiga primeiro, alguns dias antes do vencimento) ----
  const payClosed = async (cardId, keepLastDue) => {
    const invoices = await ok('grao:cards.invoices', cardId)
    const closed = invoices.filter((i) => i.state !== 'aberta' && i.closingDate < now.slice(0, 10) && i.purchasesCents > 0)
    const toPay = keepLastDue ? closed.slice(0, -1) : closed
    for (const inv of toPay) {
      const fresh = (await ok('grao:cards.invoices', cardId)).find((i) => i.id === inv.id)
      if (fresh.remainingCents <= 0) continue
      const due = new Date(`${fresh.dueDate}T12:00:00Z`)
      due.setUTCDate(due.getUTCDate() - 1)
      const date = due.toISOString().slice(0, 10)
      await ok('grao:cards.pay', { cardId, invoiceId: fresh.id, accountId: corrente.account, amountCents: fresh.remainingCents, date })
    }
  }
  await payClosed(azul.card, false)
  await payClosed(verde.card, true)

  // ---- Caixinhas: a reserva num CDB a 110% do CDI, uma aplicação travada até o vencimento e um saldo manual ----
  // A viagem e a poupança (que têm meta) ficam como contas guardadas comuns.
  const reserva = await ok('grao:investments.link', {
    name: 'Reserva de emergência',
    profile: { product: 'cdb', institution: 'Banco Exemplo', objective: 'Reserva', liquidity: 'diaria', cdiBp: 11000 },
    goalCents: reais(15000), goalDate: dia(10, 1), reserve: true, saved: true,
    lots: [{ acquiredOn: dia(-8, 6), costCents: reais(5000) }, { acquiredOn: dia(-3, 5), costCents: reais(1500) }]
  })
  const reforma = await ok('grao:investments.link', {
    name: 'Reforma da cozinha',
    profile: { product: 'rdb', institution: 'Outro Banco', objective: 'Casa', liquidity: 'vencimento', maturity: dia(14, 10), cdiBp: 12000 },
    goalCents: reais(8000), saved: true, reserve: false,
    lots: [{ acquiredOn: dia(-5, 10), costCents: reais(3000) }]
  })
  await ok('grao:investments.link', {
    name: 'Presente das crianças',
    profile: { product: 'manual', institution: 'Banco Exemplo', objective: 'Família', liquidity: 'diaria' },
    saved: true, reserve: false, verified: { date: dia(0, 1), basis: 'liquido', valueCents: reais(640) }
  })
  // As taxas que o app buscaria no Banco Central: aqui, um valor inventado para cada dia que falta (menos o último).
  const { rates } = await ok('grao:investments.overview')
  const br = (d) => d.split('-').reverse().join('/')
  const missing = rates.missingDates.slice(0, -1)
  await call('capturas:cdi', JSON.stringify(missing.map((d) => ({ data: br(d), valor: '13.65' }))), missing[0], missing.at(-1))
  await ok('grao:investments.contribute', { accountId: reserva.accountId, sourceAccountId: corrente.account, amountCents: reais(300), date: now.slice(0, 10) })
  await ok('grao:contributions.save', {
    accountId: reserva.accountId, sourceAccountId: corrente.account, day: 15, policy: 'antes',
    steps: [{ fromMonth: dia(0, 1).slice(0, 7), amountCents: reais(500) }, { fromMonth: dia(3, 1).slice(0, 7), amountCents: reais(700) }]
  })
  await ok('grao:contributions.save', {
    accountId: reforma.accountId, sourceAccountId: corrente.account, day: 20, policy: 'antes',
    steps: [{ fromMonth: dia(1, 1).slice(0, 7), amountCents: reais(250) }]
  })

  return { accounts: [corrente.account, poupanca.account, carteira.account, viagem.account], cards: [azul.card, verde.card] }
}
