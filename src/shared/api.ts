import type { ISODate, PeriodKind } from './dates'
import type {
  Account, AccountPlan, Budget, Card, CardInput, CardPatch, CardPosition, Category, InvoiceState, InvoiceView, MonthKey, PaymentInput, Person,
  InstallmentPlan, MonthFlow, PersonSummary, PersonUsage, PlanPatch, Recurrence,
  RecurrenceInput, RecurrenceMove, RecurrencePatch, RecurrenceRemoval, RecurrenceView, Transaction, TransactionInput, TxFilter, TxKind,
  YieldEntry
} from './types'
import type {
  ChangeRateInput, Checked, CheckInput, ContributeInput, ContributionPlan, CurveRange, EditInvestInput, GoalInput, GoalSimulation, Horizon,
  InvestAlert, InvestCurve, InvestDetail, InvestOverview, LinkInput, LinkPreview, MonthAmountInput, MonthSummary, Moved, PlanInput, PlanView,
  Position, PurchaseInput, PurchaseSimulation, RatesStatus, ReconcileInput, RedeemInput, RefreshOutcome, SettleInput, SimulateInput, Simulation,
  Verified
} from './invest'
import type { spendingByCategory } from '../core/summary'
import type { PaymentPreview } from '../core/cards'
export type { PaymentPreview }
import type { AutoBackup, PickResult, RecoveryStatus } from './backup'

/** Cartão com a posição de hoje, a fatura aberta e a fatura a pagar. */
export interface CardSummary extends Card {
  /** Arquivado: devido, comprometido e disponível zerados (não entra no saldo total). */
  position: CardPosition
  /** A fatura aberta hoje (a do mês de `position.openMonth`); `null` em cartão arquivado. */
  current: InvoiceView | null
  /**
   * A fechada mais recente, enquanto há o que pagar por ela (`dueCents` > 0: o total dela já traz o resto das
   * anteriores, que ficam `rolledOver`, descontados os pagamentos feitos na aberta); `null` se não há, ou em
   * cartão arquivado. A tela mostra `due.dueCents` como "falta pagar".
   */
  due: InvoiceView | null
  /**
   * Crédito do cartão: abatimentos (até hoje) que a regra não usou em fatura nenhuma — a soma de
   * `unallocatedCents` das faturas. Tela: "Crédito no cartão R$ Y". 0 em cartão arquivado.
   */
  unallocatedCents: number
  /**
   * Adiantado: a parte dos abatimentos que a regra já aplicou em faturas futuras (parcelas e compras que ainda
   * não são devidas). Tela: "Adiantado R$ X". Com devido < 0: −devido = `unallocatedCents` + `advanceCents`.
   * 0 em cartão arquivado.
   */
  advanceCents: number
}
/** Uma fatura possível para uma compra (anterior, a da regra ou a seguinte), com as datas. */
export interface InvoiceChoice { closeMonth: MonthKey; closingDate: ISODate; dueDate: ISODate }
/** Item de "Próximas contas" e do calendário. */
export type AgendaItem =
  | {
      type: 'lancamento'; date: ISODate; tx: Transaction
      /** O valor do item: `tx.amountCents`. */
      amountCents: number
    }
  | {
      type: 'previsto'; date: ISODate; recurrenceId: number; kind: TxKind; description: string; amountCents: number
      accountId: number | null; cardId: number | null; destAccountId: number | null; categoryId: number | null
      /** Lançada sozinha no dia (automática, ou no cartão); senão vira um pendente. */
      auto: boolean
    }
  | {
      type: 'fatura'; date: ISODate; cardId: number; cardName: string; invoiceId: number
      /**
       * O que pagar por este item: na fechada a pagar e na aberta, o `dueCents` (as duas somam o devido do
       * cartão); numa futura (só no calendário), as compras dela ainda não quitadas; numa paga, 0.
       */
      amountCents: number
      state: InvoiceState
    }
/** Fechamento de uma fatura no calendário. */
export interface ClosingItem {
  type: 'fechamento'; date: ISODate; cardId: number; cardName: string; invoiceId: number
  /**
   * Quanto a fatura tem até agora enquanto está aberta ou é futura (o mesmo valor do item de vencimento
   * dela): as compras dela ainda não quitadas, já descontados os abatimentos (estornos e pagamentos) — sem o
   * saldo que veio da fechada e, na aberta, sem as compras com data depois de hoje. Null depois que fechou (o
   * valor fica no vencimento).
   */
  soFarCents: number | null
  /** `soFarCents`, ou 0 depois de fechada. */
  amountCents: number
}
/**
 * O dia inteiro somado (só no calendário com `{ days: true }`, e só até hoje): todos os lançamentos pagos do
 * dia que não são transferência nem pagamento de fatura, de todas as contas e cartões, arquivados inclusive
 * (a mesma regra de Entradas e Saídas). Inclui os pagos que também vêm como item (cobranças de conta fixa):
 * é o total do dia, e a tela não soma os itens por cima. Um por dia com movimento.
 * Num mês que já passou, a soma dos dias é exatamente Entradas e Saídas do mês; no mês de hoje, não (os
 * lançamentos pagos com data depois de hoje ainda não aconteceram e não têm total de dia).
 */
export interface DayItem {
  type: 'dia'; date: ISODate
  /**
   * Despesas na data, em conta e compras no cartão, menos os estornos no cartão da data (o estorno abate o gasto,
   * nunca é recebido). Pode ser negativo: num dia em que os estornos passam das compras, a tela diz
   * "Estornos + R$ X".
   */
  spentCents: number
  /** Receitas em conta na data. */
  receivedCents: number
  count: number
  /** O gasto do dia (`spentCents`), para quem lê todo item pelo mesmo campo. */
  amountCents: number
}
/**
 * As verificações de "Verificar dados": `sobras-de-contas-fixas`, lançamentos que ficaram de contas fixas excluídas
 * (até a 0.7.0 os pagos sempre ficavam), a apagar; `contas-fixas-paradas`, contas fixas com as cobranças em espera
 * porque o relógio voltou, a fazer voltar a cobrar.
 */
export type RepairKey = 'sobras-de-contas-fixas' | 'contas-fixas-paradas'

export interface RepairItem {
  /** O lançamento (sobras) ou a conta fixa (paradas). */
  id: number
  label: string
  kind: TxKind
  /** Só nos lançamentos. */
  date: ISODate | null
  amountCents: number
}

export interface RepairFinding {
  key: RepairKey
  items: RepairItem[]
}

export interface RepairFix {
  key: RepairKey
  ids: number[]
}

export interface RepairOutcome {
  fixed: { key: RepairKey; count: number }[]
  /** Os lançamentos apagados, para `repair.undo`. */
  removed: Transaction[]
}

/** O total de um dia (`transactions.daySums`): os campos de `DayItem` sem o tipo. */
export type DaySum = Pick<DayItem, 'date' | 'spentCents' | 'receivedCents' | 'count'>
export type CalendarItem = AgendaItem | ClosingItem
/** O que o calendário devolve com `{ days: true }`: os itens e o total de cada dia. */
export type CalendarEntry = CalendarItem | DayItem
/** Recorrência com o total do mês corrente: o que já foi cobrado nele mais o que ainda cai nele. */
export interface RecurrenceSummary extends RecurrenceView {
  monthCents: number
  /** "Precisa de atenção" (controle das cobranças inválido ou depois de hoje): parada, motivo em `pausedReason`; sai com `repair`. */
  attention: boolean
}

export interface Dashboard {
  /** Contas − devido nos cartões ativos. */
  totalCents: number
  /** Entradas: receitas pagas em conta no período (o estorno no cartão não é entrada). */
  incomeCents: number
  /** Saídas: despesas pagas no período menos os estornos no cartão com data nele; pode ficar abaixo de zero. */
  expenseCents: number
  accountsCents: number
  /** Faturas fechadas não pagas + a aberta (cartões ativos). */
  cardsOwedCents: number
  /** Parcelas de faturas futuras; abaixo de zero (estorno futuro) vem como está, a tela mostra zero. */
  cardsCommittedCents: number
  /** Até 6: vencidos primeiro, depois por data; pendentes até hoje + 30 (não os de contas arquivadas), previstas e faturas a pagar. */
  agenda: AgendaItem[]
  /**
   * Ainda a pagar até o fim do mês de hoje: despesas pendentes até o fim do mês (vencidas de meses anteriores
   * inclusive; não as de contas arquivadas), despesas previstas em conta de amanhã ao fim do mês e o saldo
   * das faturas que vencem no mês (não pagas, sem as que passaram o resto adiante). Sem receitas,
   * transferências e cobranças futuras no cartão.
   */
  monthToPayCents: number
  /**
   * Parte de `monthToPayCents` vencida antes do mês de hoje (não aparece na grade do mês): despesas pendentes
   * com data antes do dia 1 e o `dueCents` da fatura a pagar que venceu antes do dia 1.
   */
  overdueBeforeMonthCents: number
  /**
   * Ainda a receber até o fim do mês de hoje: receitas pendentes até o fim do mês (vencidas de meses anteriores
   * inclusive; não as de contas arquivadas) e receitas previstas de recorrências em conta, de amanhã ao fim do
   * mês. Sem transferências e sem estornos no cartão (abatem a fatura).
   */
  monthToReceiveCents: number
  /** Parte de `monthToReceiveCents` com data antes do dia 1 do mês (receitas pendentes atrasadas). */
  receiveOverdueBeforeMonthCents: number
  /** Gasto por categoria (despesas menos estornos no cartão); uma categoria só com estorno vem abaixo de zero. */
  byCategory: ReturnType<typeof spendingByCategory>
  netWorth: { month: string; cents: number }[]      // 6 meses
  recent: Transaction[]                             // 6 últimos pagos
  pendingCount: number                              // todos os pendentes (contador do menu)
  /**
   * Saldo das contas marcadas como dinheiro guardado (caixinhas): fica fora de `accountsCents`, do total, da
   * evolução e das entradas e saídas. Ausente: nenhuma conta guardada (ou saldo zero).
   */
  savedCents?: number
  /** `savedCents` com o rendimento estimado das caixinhas do CDI (bruto). Ausente: nenhuma caixinha rende pelo CDI. */
  savedEstimatedCents?: number
  /**
   * O que já está em "a receber" vindo de cada pessoa (receitas pendentes e previstas com a pessoa até o fim do mês):
   * o "se as pessoas pagarem" desconta isto do que ela deve. Ausente: nada.
   */
  peopleExpected?: { personId: number; cents: number }[]
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; codes?: string[] }

/**
 * Chaves de configuração aceitas (lista fechada). `metaEconomia`: quanto guardar por mês, em centavos (texto). `tema`: 'sistema' (o padrão), 'claro' ou 'escuro'. `ultimoOnde`: o último "Onde" do formulário de lançamento,
 * 'conta:<id>' ou 'cartao:<id>'; `ultimaConta` continua com o id da última conta (as transferências).
 * `ocultarValores`: 'sim' esconde os valores de Investimentos e do "Meu mês". `margemProtegida` e `gastoEssencial`: centavos (texto).
 * `horizonteLivre`: 'mes' (o padrão) ou 'proxima-renda'. `avisosInvestimentos` e `atualizarCdi`: 'nao' desliga.
 */
export const SETTING_KEYS = [
  'ultimaConta', 'ultimoOnde', 'periodoInicio', 'reduzirMovimento', 'tema', 'metaEconomia',
  'ocultarValores', 'margemProtegida', 'horizonteLivre', 'gastoEssencial', 'avisosInvestimentos', 'atualizarCdi'
] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

/** `bank`: o id de um banco de `bank-list.json`; `null` (ou ausente) = sem banco. Fora da lista: erro `banco`. */
export type AccountInput = Omit<Account, 'id' | 'archived' | 'bank'> & { bank?: string | null }
/** `bank: null` tira o banco; ausente não mexe. */
export type AccountPatch = Partial<Omit<Account, 'id' | 'bank'>> & { bank?: string | null }
export type CategoryInput = Omit<Category, 'id' | 'archived'>
export type CategoryPatch = Partial<Omit<Category, 'id' | 'kind'>>

/** O estado do servidor local para o celular. */
export interface LanStatus {
  /** Ligado nas configurações (liga sozinho ao abrir o app). */
  enabled: boolean
  /** Escutando agora. */
  running: boolean
  port: number
  /** `ip:porta` deste PC na rede local, com o servidor ligado. */
  address: string | null
  /** O endereço do pareamento, com o token (o mesmo do QR). */
  url: string | null
  /** O QR do endereço, em SVG. */
  qrSvg: string | null
  /** Os celulares conectados agora (`since` em segundos unix). */
  clients: { ip: string; since: number }[]
  /** O que deu errado na última tentativa de ligar. */
  error: string | null
}

/** O segundo plano (Configurações › Preferências › Segundo plano). */
export interface BackgroundStatus {
  /** Há o ícone perto do relógio (só no Windows): sem ele, fechar encerra o app e nada disto aparece. */
  supported: boolean
  /** "Continuar em segundo plano ao fechar". */
  keep: boolean
  /** "Abrir com o Windows", como está no Windows. `blocked`: desativado no Gerenciador de Tarefas. */
  autostart: 'on' | 'off' | 'blocked' | 'unavailable'
}

/** O acesso de uma IA aos dados deste computador (Configurações › IA). */
export interface AiStatus {
  /** Ligado nas configurações (liga sozinho ao abrir o app). */
  enabled: boolean
  /** "Consultar e alterar"; falso, "Só consultar". */
  write: boolean
  /** Atendendo agora. */
  running: boolean
  /** O endereço para programas que conectam por HTTP, só neste computador. */
  url: string
  /** A chave desse endereço. */
  key: string
  /** O executável do Grão, para o programa da IA abrir. */
  command: string
  /** Com o Grão fechado, a IA consegue abri-lo (só no Windows). */
  opensApp: boolean
  /** O último pedido atendido, em segundos unix. */
  lastAccess: number | null
  /** A falha ao abrir a porta, se houve. */
  error: string | null
}

/** O estado da atualização automática (Configurações › Preferências e o aviso na tela). */
export interface UpdateStatus {
  /** A versão deste app. */
  current: string
  /**
   * `install`: o app instalado (o instalador do Windows ou o AppImage), que baixa e instala sozinho. `notify`: o
   * portátil, que só avisa e abre a página da versão. `off`: o app de desenvolvimento, que nunca procura.
   */
  mode: 'install' | 'notify' | 'off'
  /** "Atualizar automaticamente": procura sozinho ao abrir e a cada 6 horas. */
  auto: boolean
  state: 'idle' | 'checking' | 'downloading' | 'ready' | 'available' | 'up-to-date' | 'error'
  /** A versão nova (baixando, pronta ou disponível). */
  version: string | null
  /** Quando terminou a última procura (segundos unix). */
  checkedAt: number | null
}

/** O resultado de `banks.download`. */
export interface BankDownload {
  saved: number
  failed: string[]
}

export interface GraoApi {
  accounts: {
    list(): Promise<(Account & { balanceCents: number })[]>
    create(i: AccountInput): Promise<Result<Account>>
    update(id: number, patch: AccountPatch): Promise<Result<Account>>
  }
  categories: {
    list(): Promise<Category[]>
    create(i: CategoryInput): Promise<Result<Category>>
    update(id: number, patch: CategoryPatch): Promise<Result<Category>>
    /** Arquiva com as subcategorias, ou restaura (com a mãe arquivada, se for subcategoria), numa transação só. */
    setArchived(id: number, archived: boolean): Promise<Result<void>>
    /** Quantos lançamentos, subcategorias e contas fixas (encerradas inclusive) a exclusão teria de mover. */
    usage(id: number): Promise<Result<{ transactions: number; children: number; recurrences: number }>>
    /** Com `moveToId`, move lançamentos, subcategorias e contas fixas para ela na mesma transação. */
    remove(id: number, moveToId?: number): Promise<Result<void>>
  }
  transactions: {
    list(f?: TxFilter): Promise<{ rows: Transaction[]; total: number }>
    create(i: TransactionInput): Promise<Result<Transaction>>
    update(id: number, i: TransactionInput): Promise<Result<Transaction>>
    remove(id: number): Promise<Result<Transaction>>
    /**
     * Põe de volta um lançamento devolvido por `remove` ("Desfazer"), aceitando a conta, o cartão ou a categoria
     * arquivada que ele já tinha. Chamar duas vezes com a mesma linha é seguro enquanto ela voltou com o mesmo
     * id; se o id já estava ocupado e ela voltou com outro, uma segunda chamada a duplicaria: a tela desliga o
     * "Desfazer" depois de usá-lo.
     */
    restore(t: Transaction): Promise<Result<Transaction>>
    /** "Esta e as próximas" parcelas: valor, descrição, categoria, observação e etiquetas. */
    updateGroup(id: number, i: TransactionInput): Promise<Result<Transaction[]>>
    /** Exclui a parcela e as seguintes; devolve o que apagou (para `restoreMany`). */
    removeGroup(id: number): Promise<Result<Transaction[]>>
    /** Desfaz `removeGroup` (até 24 linhas); mesmo cuidado de `restore`: usar uma vez por ação. */
    restoreMany(rows: Transaction[]): Promise<Result<Transaction[]>>
    /**
     * O total de cada dia de `from` a `to` (até CALENDAR_SPAN_MAX dias), com os mesmos números de `DayItem` (pagos,
     * sem transferências; o estorno no cartão abate o gasto), também nos dias depois de hoje. Um por dia com
     * movimento. Para o cabeçalho dos dias da lista sem filtro: o total do dia inteiro, mesmo com o dia cortado
     * entre duas páginas.
     */
    daySums(from: ISODate, to: ISODate): Promise<DaySum[]>
    /** Para a fatura anterior (-1) ou seguinte (1); parcela move o grupo inteiro. Devolve as linhas movidas. */
    move(id: number, direction: -1 | 1): Promise<Result<Transaction[]>>
  }
  cards: {
    /** Todos, arquivados inclusive, com posição e faturas de hoje. */
    list(): Promise<CardSummary[]>
    create(i: CardInput): Promise<Result<Card>>
    update(id: number, patch: CardPatch): Promise<Result<Card>>
    /** Faturas do cartão em ordem de fechamento, com saldo anterior, restante e estado de hoje. */
    invoices(cardId: number): Promise<Result<InvoiceView[]>>
    /** Fatura em que uma compra nessa data cai (`rule`) e as três escolhas: anterior, regra e seguinte. */
    choices(cardId: number, date: ISODate): Promise<Result<{ rule: MonthKey; options: InvoiceChoice[] }>>
    /**
     * Para onde iria um pagamento de `cents` na data `date` (até hoje), pela regra das faturas: as faturas que
     * ele abateria, em ordem, e o crédito que sobraria. Só leitura (o modal de pagar formata isto).
     */
    previewPayment(cardId: number, cents: number, date: ISODate): Promise<Result<PaymentPreview>>
    /** Pagamento (data até hoje, conta ativa); pode ser parcial, adiantado e repetido. */
    pay(p: PaymentInput): Promise<Result<Transaction>>
    /** As compras parceladas ainda em andamento, das que terminam antes para as que terminam depois. */
    installments(): Promise<InstallmentPlan[]>
  }
  recurrences: {
    list(): Promise<RecurrenceSummary[]>
    create(i: RecurrenceInput): Promise<Result<Recurrence>>
    update(id: number, p: RecurrencePatch): Promise<Result<Recurrence>>
    setPaused(id: number, paused: boolean): Promise<Result<Recurrence>>
    /** Última cobrança em `lastDate`; `null` reativa. */
    end(id: number, lastDate: ISODate | null): Promise<Result<Recurrence>>
    /** Valor novo a partir de `fromDate` (depois da última cobrança; senão `valor-data`); cobranças já feitas nunca mudam. */
    changeAmount(id: number, fromDate: ISODate, amountCents: number): Promise<Result<Recurrence>>
    /**
     * "Mudar o dia ou onde cobra", numa transação: encerra a antiga em `plan.lastDate`, cria a nova (com a data
     * final da antiga) e passa para ela as mudanças de valor. Qualquer recusa deixa as duas como estavam. A antiga
     * já parada em `lastDate` ou antes → código `encerrada` (um segundo envio nunca cria outra nova).
     */
    move(id: number, plan: RecurrenceMove): Promise<Result<Recurrence>>
    /** Tira do estado "precisa de atenção": volta a cobrar de hoje em diante, sem o período desconhecido. */
    repair(id: number): Promise<Result<Recurrence>>
    /** Paga antes do dia uma ocorrência ainda não lançada. */
    settle(id: number, occurrence: ISODate, pay: { date: ISODate; accountId: number }): Promise<Result<Transaction>>
    /** "Repetir todo mês" a partir de um lançamento. */
    fromTransaction(txId: number, auto: boolean): Promise<Result<Recurrence>>
    /**
     * Exclui; com `removeUnpaid`, apaga também os pendentes dela; com `removePaid`, também os pagos (o saldo volta a
     * ser o de antes dela). Devolve tudo para `restore`.
     */
    remove(id: number, removeUnpaid: boolean, removePaid?: boolean): Promise<Result<RecurrenceRemoval>>
    /** Desfaz `remove`. Repetir com o mesmo pacote é seguro (a recorrência volta pelo id, sem duplicar), mas a tela usa uma vez só. */
    restore(r: RecurrenceRemoval): Promise<Result<Recurrence>>
  }
  /** Limite mensal por categoria (o gasto do mês é o de `dashboard.byCategory` no mês). */
  budgets: {
    /** Os limites, por categoria. */
    list(): Promise<Budget[]>
    /**
     * Põe o limite (centavos, de 1 a MAX_CENTS) ou tira (`null`). Só categoria principal de despesa e ativa: senão o
     * código `orcamento`. Uma categoria que vira subcategoria perde o limite.
     */
    set(categoryId: number, limitCents: number | null): Promise<Result<Budget | null>>
  }
  /** Metas e caixinhas: o plano de cada conta e o rendimento do mês. */
  goals: {
    /** Os planos (só as contas que têm algum). */
    list(): Promise<AccountPlan[]>
    /** Muda o plano (códigos `valor`, `data`, `arte`, `rendimento`); tudo vazio apaga. */
    set(accountId: number, patch: PlanPatch): Promise<Result<AccountPlan>>
    /** Os rendimentos já lançados, do mês mais recente para o mais antigo. */
    yields(): Promise<YieldEntry[]>
    /**
     * Lança o rendimento do mês (até o de hoje): uma receita (Rendimentos) de saldo no fim do mês anterior × taxa,
     * uma só por conta e mês. Já lançado: o código `rendimento-lancado`, com a frase que diz quando.
     */
    launchYield(accountId: number, month: MonthKey): Promise<Result<Transaction>>
  }
  /**
   * "Verificar dados" (Configurações › Preferências): o que erros de versões antigas deixaram gravado. Os saldos são
   * sempre calculados na hora; o que se corrige aqui são os dados. Cada verificação tem uma chave fixa.
   */
  repair: {
    /** Roda todas as verificações sem mudar nada; só as que acharam alguma coisa. */
    check(): Promise<Result<RepairFinding[]>>
    /** Corrige os itens escolhidos, tudo ou nada; item que já não precisa de correção é pulado. */
    apply(fixes: RepairFix[]): Promise<Result<RepairOutcome>>
    /** "Desfazer": põe de volta os lançamentos que `apply` apagou (usar uma vez). */
    undo(removed: Transaction[]): Promise<Result<Transaction[]>>
  }
  /** Caixinhas e investimentos. O Grão só registra: nenhum dinheiro é movimentado. */
  investments: {
    overview(): Promise<Result<InvestOverview>>
    /** `page` dos movimentos, a partir de 0. */
    detail(accountId: number, page?: number): Promise<Result<InvestDetail>>
    /** `null`: todas as caixinhas. */
    curve(accountId: number | null, range: CurveRange): Promise<Result<InvestCurve>>
    /** O que `link` faria, sem gravar. */
    previewLink(i: LinkInput): Promise<Result<LinkPreview>>
    link(i: LinkInput): Promise<Result<Position>>
    edit(i: EditInvestInput): Promise<Result<Position>>
    /** Passa do CDI para o saldo manual, com o saldo do extrato (ou o estimado). */
    toManual(accountId: number, verified?: Verified | null): Promise<Result<Position>>
    unlink(accountId: number): Promise<Result<void>>
    setClosed(accountId: number, closed: boolean): Promise<Result<Position>>
    contribute(i: ContributeInput): Promise<Result<Moved>>
    simulate(i: SimulateInput): Promise<Result<Simulation>>
    redeem(i: RedeemInput): Promise<Result<Moved>>
    /** O resgate a caminho caiu na conta. */
    settle(i: SettleInput): Promise<Result<Moved>>
    reconcile(i: ReconcileInput): Promise<Result<Moved>>
    revert(eventId: number, reason: string, expectedVersion?: number | null): Promise<Result<Moved>>
    check(i: CheckInput): Promise<Result<Checked>>
    changeRate(i: ChangeRateInput): Promise<Result<Position>>
    simulateGoal(i: GoalInput): Promise<Result<GoalSimulation>>
    alerts(): Promise<Result<InvestAlert[]>>
    dismissAlert(key: string): Promise<Result<void>>
  }
  /** Os planos de aporte. */
  contributions: {
    list(accountId: number, month: MonthKey, count: number): Promise<Result<PlanView>>
    save(i: PlanInput): Promise<Result<ContributionPlan>>
    setMonth(i: MonthAmountInput): Promise<Result<ContributionPlan>>
    /** O que falta no mês passa para o seguinte. */
    postpone(accountId: number, month: MonthKey): Promise<Result<ContributionPlan>>
    remove(accountId: number): Promise<Result<void>>
  }
  /** "Meu mês": contas, aportes e o livre para gastar. */
  month: {
    /** Sem `horizon`: o guardado em `horizonteLivre`. */
    summary(horizon?: Horizon): Promise<Result<MonthSummary>>
    simulatePurchase(i: PurchaseInput): Promise<Result<PurchaseSimulation>>
  }
  /** As taxas do CDI (Banco Central, série 4389). */
  rates: {
    status(): Promise<Result<RatesStatus>>
    list(from: ISODate, to: ISODate): Promise<Result<{ date: ISODate; annualPct: string; revision: number }[]>>
    /** Busca o que falta na internet. Só no PC (o celular recebe a recusa). */
    refresh(): Promise<RefreshOutcome>
  }
  /** O planejamento do mês. */
  planning: {
    /** Entradas e saídas de `count` meses (1 a 24) até o mês `end`, do mais antigo para o mais recente. */
    months(end: MonthKey, count: number): Promise<MonthFlow[]>
  }
  /** Quem usa o meu cartão ou me deve algo. */
  people: {
    /** Por nome. */
    list(): Promise<Person[]>
    /** As contas de cada pessoa no mês (na ordem de `list`). */
    summary(month: MonthKey): Promise<PersonSummary[]>
    /** Nome de 1 a 60 caracteres; um nome que já existe (sem diferenciar maiúsculas) dá o código `existe`. */
    create(name: string): Promise<Result<Person>>
    rename(id: number, name: string): Promise<Result<Person>>
    usage(id: number): Promise<Result<PersonUsage>>
    /**
     * Apaga a pessoa: o que ela gastou e as contas fixas dela voltam a ser meus. Com `removePayments`, os pagamentos
     * dela (receitas) são apagados junto; sem, ficam como receitas comuns.
     */
    remove(id: number, removePayments: boolean): Promise<Result<{ removedPayments: number }>>
  }
  /** Itens de cada dia de `from` a `to` (até CALENDAR_SPAN_MAX dias), em ordem de data. */
  calendar: {
    get(from: ISODate, to: ISODate): Promise<CalendarItem[]>
    /** Com `days: true`, também o total de cada dia até hoje (`DayItem`). */
    get(from: ISODate, to: ISODate, options: { days?: boolean }): Promise<CalendarEntry[]>
  }
  /** Avisos da casca. */
  events: {
    /** O dia virou (com o app aberto) e as cobranças do dia novo já foram geradas. Devolve o "parar de ouvir". */
    onDayChange(listener: (today: ISODate) => void): () => void
    /**
     * Os dados mudaram por outro lado (o celular, pelo servidor local; ou, no celular, o PC): a tela relê. `tables`
     * são as tabelas mudadas, ou `null` quando não dá para saber (relê tudo). Devolve o "parar de ouvir".
     */
    onDataChange(listener: (tables: string[] | null) => void): () => void
  }
  tags: {
    list(): Promise<string[]>
    /** Etiquetas em uso, com quantos lançamentos cada uma tem. */
    listWithUsage(): Promise<{ name: string; count: number }[]>
    /** Renomeia em todos os lançamentos. Nome de outra etiqueta: código `existe`, a não ser com `merge` (junta as duas). */
    rename(name: string, newName: string, merge?: boolean): Promise<Result<{ merged: boolean }>>
    /** Tira a etiqueta de todos os lançamentos; devolve quantos eram. */
    remove(name: string): Promise<Result<{ count: number }>>
  }
  dashboard: { get(kind: PeriodKind, ref: ISODate): Promise<Dashboard> }
  settings: { get(key: SettingKey): Promise<string | null>; set(key: SettingKey, value: string): Promise<void> }
  backup: {
    /** Diálogo de salvar e cópia do banco; `null` se a pessoa cancelar. */
    export(): Promise<Result<{ path: string }> | null>
    /** Diálogo de abrir e conferência do arquivo; `null` se a pessoa cancelar. */
    pick(): Promise<{ path: string; result: PickResult } | null>
    /** Só aceita o caminho devolvido pelo último `pick`. Depois do sucesso a janela recarrega. */
    import(path: string): Promise<Result<void>>
    exportCsv(): Promise<Result<{ path: string }> | null>
    listAuto(): Promise<AutoBackup[]>
    /** Só aceita um caminho de `listAuto`. Depois do sucesso a janela recarrega. */
    restoreAuto(path: string): Promise<Result<void>>
    /** Quantas cópias guardadas além das automáticas (de antes de importar, restaurar ou atualizar). */
    otherCopies(): Promise<number>
    /** Pasta dos dados (onde ficam o banco e as cópias). */
    folder(): Promise<string>
    openFolder(): Promise<void>
  }
  /**
   * Os logos dos bancos (Configurações › Bancos), baixados do Bancos-em-SVG para a pasta de dados. `available` e
   * `logo` valem também no celular; `download` e `remove` só no PC (o celular recebe a recusa).
   */
  banks: {
    /** Os ids da lista (`src/shared/bank-list.json`) cujo logo está baixado. */
    available(): Promise<string[]>
    /** O texto do SVG do banco, ou null se não está baixado (ou o arquivo não passou na conferência). */
    logo(id: string): Promise<string | null>
    /** Baixa (de novo) todos os logos: quantos foram gravados e os ids que falharam. */
    download(): Promise<BankDownload>
    /** Apaga os logos baixados. */
    remove(): Promise<void>
  }
  /** O servidor local para o celular (Configurações › Celular). Só no PC. */
  lan: {
    status(): Promise<LanStatus>
    setEnabled(enabled: boolean): Promise<LanStatus>
    /** Um token novo: o QR antigo deixa de valer e os celulares conectados saem. */
    rotateToken(): Promise<LanStatus>
  }
  /**
   * A atualização automática pelo GitHub. Só no PC: a ponte do celular não tem este grupo (a tela não mostra nada
   * de atualização lá).
   */
  update?: {
    status(): Promise<UpdateStatus>
    /** Procura agora, em segundo plano: devolve o estado na hora ("procurando") e o resto chega por `onChange`. */
    check(): Promise<UpdateStatus>
    /** Fecha o app (cópia do dia e banco fechado), instala a versão baixada e abre de novo. */
    install(): Promise<void>
    setAuto(auto: boolean): Promise<UpdateStatus>
    /** Abre a página da versão nova no navegador (o portátil baixa por lá). */
    openPage(): Promise<void>
    /** O estado mudou (achou, baixou, falhou…). Devolve o "parar de ouvir". */
    onChange(listener: (status: UpdateStatus) => void): () => void
  }
  /** O ícone perto do relógio e a abertura com o Windows. Só no PC: a ponte do celular não tem este grupo. */
  background?: {
    /** Também diz à casca que esta página sabe mostrar o aviso de `onCloseNotice`. */
    status(): Promise<BackgroundStatus>
    setKeep(keep: boolean): Promise<BackgroundStatus>
    setAutostart(on: boolean): Promise<BackgroundStatus>
    /** Esconde a janela (o app segue no ícone) e não mostra mais o aviso. */
    hide(): Promise<void>
    /** Encerra o app de verdade. */
    quit(): Promise<void>
    /** A pessoa fechou a janela pela primeira vez: explique o ícone. Devolve o "parar de ouvir". */
    onCloseNotice(listener: () => void): () => void
  }
  /** O acesso de uma IA aos dados. Só no PC: a ponte do celular não tem este grupo. */
  ai?: {
    status(): Promise<AiStatus>
    setEnabled(on: boolean): Promise<AiStatus>
    /** Verdadeiro: a IA também altera. */
    setWrite(on: boolean): Promise<AiStatus>
    /** Uma chave nova: a antiga deixa de valer na hora. */
    rotateKey(): Promise<AiStatus>
  }
  log: {
    /** Manda um erro da página para o `grao.log` (uma linha, cortada no Rust). */
    report(text: string): Promise<void>
  }
  window: {
    /** Escurece a faixa dos controles nativos junto com o fundo de gaveta e modal. */
    titleBar(state: 'normal' | 'scrim' | 'scrim-reduced', theme?: 'light' | 'dark'): Promise<void>
  }
  /** Tela de recuperação: funciona sem banco aberto. */
  recovery: {
    /** `null` com o banco aberto normalmente. */
    status(): Promise<RecoveryStatus | null>
    /** Abre de novo (depois de fechar o programa que usava o arquivo, por exemplo). `null`: abriu, a janela recarrega. */
    retry(): Promise<RecoveryStatus | null>
    /** Só aceita um caminho de `status().copies`. */
    restore(path: string): Promise<Result<void>>
    /** Diálogo de abrir um backup .grao, como em Configurações › Backup. */
    pick(): Promise<{ path: string; result: PickResult } | null>
    /** Só aceita o caminho devolvido pelo último `pick`. */
    importBackup(path: string): Promise<Result<void>>
    /** Guarda o arquivo danificado de lado e abre um banco vazio. */
    startFresh(): Promise<Result<void>>
    openFolder(): Promise<void>
  }
}
