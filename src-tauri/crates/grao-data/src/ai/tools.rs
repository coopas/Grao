//! O catálogo: o nome, o que faz, o risco e o formato dos argumentos de cada ferramenta que a IA vê.

use super::schema::{
    between, boolean, date, integer, list, money, month, nullable, object, one_of, optional,
    percent, required, text, Field,
};
use serde_json::Value;

/// O que uma ferramenta pode fazer com os dados.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Só lê.
    Read,
    /// Grava na primeira chamada.
    Write,
    /// Mostra a prévia primeiro e só grava com o código dela.
    Confirm,
}

pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    pub about: &'static str,
    pub kind: Kind,
    fields: fn() -> Vec<Field>,
}

/// O campo com o código da prévia, nas ferramentas de [`Kind::Confirm`].
pub const CODE: &str = "confirmationCode";

impl Tool {
    /// O JSON Schema dos argumentos.
    pub fn schema(&self) -> Value {
        let mut fields = (self.fields)();
        if self.kind == Kind::Confirm {
            fields.push(optional(
                CODE,
                text("O código da prévia. Deixe de fora na primeira chamada; envie só depois de a pessoa confirmar"),
            ));
        }
        object(fields)
    }

    /// O que a IA lê sobre a ferramenta.
    pub fn description(&self) -> String {
        match self.kind {
            Kind::Confirm => format!(
                "{} A primeira chamada não grava: devolve o que seria afetado e um código válido por 5 minutos. Mostre a prévia à pessoa e só repita a chamada, com os mesmos argumentos e o código, depois que ela confirmar.",
                self.about
            ),
            _ => self.about.to_string(),
        }
    }
}

pub fn find(name: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.name == name)
}

const KINDS: [&str; 3] = ["despesa", "receita", "transferencia"];
const STATUS: [&str; 2] = ["pago", "pendente"];
const UNITS: [&str; 4] = ["dia", "semana", "mes", "ano"];
const ACCOUNT_TYPES: [&str; 5] = [
    "corrente",
    "poupanca",
    "dinheiro",
    "carteira",
    "investimento",
];
/// As ações de `salvar_conta_fixa`.
pub const BILL_ACTIONS: [&str; 9] = [
    "criar",
    "editar",
    "pausar",
    "retomar",
    "encerrar",
    "mudar_valor",
    "mudar_dia",
    "repetir_lancamento",
    "voltar_a_cobrar",
];
/// O que `listar_cadastros` sabe listar.
pub const RECORDS: [&str; 6] = [
    "contas",
    "cartoes",
    "categorias",
    "etiquetas",
    "pessoas",
    "bancos",
];
/// Por onde `analisar_gastos` agrupa.
pub const GROUPS: [&str; 7] = [
    "categoria",
    "subcategoria",
    "mes",
    "conta",
    "cartao",
    "pessoa",
    "etiqueta",
];

fn tags() -> Value {
    list("Etiquetas", text("Nome da etiqueta"), 0, 20)
}

/// Os campos de um lançamento que podem ser trocados.
fn entry_changes() -> Vec<Field> {
    vec![
        optional("kind", one_of("Tipo", &KINDS)),
        optional("status", one_of("Situação", &STATUS)),
        optional("date", date("Data")),
        optional("amountReais", money("Valor, sempre positivo")),
        optional(
            "accountId",
            nullable(integer("Conta (null quando é no cartão)")),
        ),
        optional(
            "cardId",
            nullable(integer("Cartão (null quando é na conta)")),
        ),
        optional(
            "destAccountId",
            nullable(integer("Conta de destino, só em transferência")),
        ),
        optional(
            "categoryId",
            nullable(integer("Categoria, do mesmo tipo do lançamento")),
        ),
        optional("description", text("Descrição, até 140 caracteres")),
        optional("notes", text("Observações")),
        optional("tags", tags()),
        optional(
            "personId",
            nullable(integer(
                "De quem é (null: da própria pessoa que usa o Grão)",
            )),
        ),
    ]
}

fn new_entry() -> Value {
    object(vec![
        required(
            "kind",
            one_of("Tipo. Estorno no cartão é \"receita\" com cardId", &KINDS),
        ),
        required("date", date("Data da compra ou do movimento")),
        required(
            "amountReais",
            money("Valor, sempre positivo; em compra parcelada, o total"),
        ),
        optional(
            "status",
            one_of(
                "Situação. Ausente: \"pago\" até hoje e no cartão, \"pendente\" em data futura",
                &STATUS,
            ),
        ),
        optional(
            "accountId",
            nullable(integer(
                "Conta de onde sai ou onde entra. Use accountId ou cardId, nunca os dois",
            )),
        ),
        optional(
            "cardId",
            nullable(integer("Cartão da compra ou do estorno")),
        ),
        optional(
            "destAccountId",
            nullable(integer("Conta de destino, só em transferência")),
        ),
        optional(
            "categoryId",
            nullable(integer(
                "Categoria, do mesmo tipo do lançamento. Obrigatória em despesa e receita; transferência não tem",
            )),
        ),
        optional("description", text("Descrição, até 140 caracteres")),
        optional("notes", text("Observações")),
        optional("tags", tags()),
        optional(
            "installments",
            between("Parcelas, só em compra no cartão", 1, 24),
        ),
        optional(
            "invoiceMonth",
            nullable(month(
                "Fatura escolhida, só no cartão; ausente: a regra do fechamento",
            )),
        ),
        optional(
            "personId",
            nullable(integer(
                "De quem é a despesa, ou quem está pagando na receita",
            )),
        ),
    ])
}

fn request_id() -> Field {
    optional(
        "requestId",
        text("Um identificador único deste pedido, escolhido por você. Se a resposta se perder, repita a chamada com o mesmo: em 24 horas ela não grava de novo"),
    )
}

fn accept_duplicates() -> Field {
    optional(
        "acceptDuplicates",
        boolean("Grava mesmo havendo um lançamento parecido. Use só depois de a pessoa dizer que não é repetido"),
    )
}

fn item_id(about: &str) -> Field {
    required("id", integer(about))
}

pub const TOOLS: [Tool; 34] = [
    Tool {
        name: "visao_geral",
        title: "Visão geral",
        about: "Situação financeira num período: saldo total, dinheiro nas contas, devido nos cartões, dinheiro guardado, entradas e saídas, gasto por categoria, o que falta pagar e receber no mês, próximas contas e evolução do patrimônio. Comece por aqui.",
        kind: Kind::Read,
        fields: || vec![
            optional("period", one_of("O período das entradas, saídas e categorias. Ausente: mes", &["dia", "semana", "mes"])),
            optional("date", date("Uma data dentro do período. Ausente: hoje")),
        ],
    },
    Tool {
        name: "listar_cadastros",
        title: "Contas, cartões, categorias, etiquetas e pessoas",
        about: "Os cadastros com os ids que as outras ferramentas pedem, e o saldo de cada conta. \"bancos\" lista os ids aceitos em salvar_conta.",
        kind: Kind::Read,
        fields: || vec![
            optional("include", list("O que listar. Ausente: tudo menos os bancos", one_of("Cadastro", &RECORDS), 1, 6)),
            optional("archived", boolean("Inclui os arquivados. Ausente: não")),
        ],
    },
    Tool {
        name: "buscar_lancamentos",
        title: "Buscar lançamentos",
        about: "Lançamentos que casam com os filtros, do mais recente para o mais antigo, com os totais de todos os que casam (não só da página).",
        kind: Kind::Read,
        fields: || vec![
            optional("from", date("Data inicial")),
            optional("to", date("Data final")),
            optional("kind", one_of("Tipo", &KINDS)),
            optional("status", one_of("Situação", &STATUS)),
            optional("accountId", integer("Conta (origem ou destino)")),
            optional("cardId", integer("Cartão (compras, estornos e pagamentos da fatura)")),
            optional("invoiceId", integer("Fatura")),
            optional("categoryId", integer("Categoria, com as subcategorias dela")),
            optional("personId", integer("Pessoa")),
            optional("tag", text("Etiqueta")),
            optional("search", text("Texto da descrição ou das observações")),
            optional("limit", between("Quantos por página. Ausente: 50", 1, 200)),
            optional("offset", between("Quantos pular", 0, 10_000_000)),
        ],
    },
    Tool {
        name: "analisar_gastos",
        title: "Analisar gastos",
        about: "Soma entradas e saídas pagas de um período por categoria, subcategoria, mês, conta, cartão, pessoa ou etiqueta, com comparação opcional com outro período. Transferências e contas de dinheiro guardado ficam de fora e o estorno no cartão abate o gasto, como na tela Início.",
        kind: Kind::Read,
        fields: || vec![
            required("from", date("Início do período")),
            required("to", date("Fim do período")),
            required("groupBy", one_of("Como agrupar. Por etiqueta, um lançamento com duas etiquetas conta nas duas", &GROUPS)),
            optional("compareFrom", date("Início do período de comparação (junto com compareTo)")),
            optional("compareTo", date("Fim do período de comparação")),
            optional("categoryId", integer("Só esta categoria, com as subcategorias")),
            optional("accountId", integer("Só esta conta")),
            optional("cardId", integer("Só este cartão")),
            optional("personId", integer("Só esta pessoa")),
            optional("tag", text("Só esta etiqueta")),
        ],
    },
    Tool {
        name: "calendario",
        title: "Calendário",
        about: "Contas a vencer, contas fixas previstas, fechamentos e vencimentos de fatura e o total de cada dia num intervalo de até 62 dias.",
        kind: Kind::Read,
        fields: || vec![
            required("from", date("Início")),
            required("to", date("Fim, até 62 dias depois")),
        ],
    },
    Tool {
        name: "cartoes_e_faturas",
        title: "Cartões e faturas",
        about: "Limite, disponível, fatura aberta e fatura a pagar de cada cartão, e as compras parceladas em andamento. Com cardId, traz também todas as faturas dele, com os ids para pagar.",
        kind: Kind::Read,
        fields: || vec![optional("cardId", integer("Cartão para ver todas as faturas"))],
    },
    Tool {
        name: "contas_fixas",
        title: "Contas fixas",
        about: "As contas fixas (o que se repete): valor atual, frequência, próxima cobrança, total no mês e situação.",
        kind: Kind::Read,
        fields: Vec::new,
    },
    Tool {
        name: "pessoas",
        title: "Pessoas",
        about: "Quanto cada pessoa gastou, pagou e ainda deve num mês, e o que ainda vai vencer dela.",
        kind: Kind::Read,
        fields: || vec![optional("month", month("Mês. Ausente: o atual"))],
    },
    Tool {
        name: "planejamento",
        title: "Planejamento",
        about: "Limites por categoria com o que já foi gasto no mês, metas e rendimento das contas, meta de economia e entradas e saídas dos últimos meses.",
        kind: Kind::Read,
        fields: || vec![
            optional("month", month("Mês. Ausente: o atual")),
            optional("months", between("Quantos meses de entradas e saídas, terminando em month. Ausente: 6", 1, 24)),
        ],
    },
    Tool {
        name: "simular_compra",
        title: "Simular uma compra",
        about: "O que uma compra mudaria, à vista ou parcelada, sem gravar nada: saldo total, a pagar no mês, limite disponível e as faturas afetadas, antes e depois.",
        kind: Kind::Read,
        fields: || vec![
            required("amountReais", money("Valor total")),
            optional("cardId", integer("Cartão. Use cardId ou accountId")),
            optional("accountId", integer("Conta")),
            optional("installments", between("Parcelas, só no cartão", 1, 24)),
            optional("date", date("Data da compra. Ausente: hoje")),
        ],
    },
    Tool {
        name: "prever_pagamento_fatura",
        title: "Prever o pagamento de uma fatura",
        about: "Quais faturas um pagamento abateria, em ordem, e o crédito que sobraria. Não grava.",
        kind: Kind::Read,
        fields: || vec![
            required("cardId", integer("Cartão")),
            required("amountReais", money("Valor do pagamento")),
            optional("date", date("Data do pagamento, até hoje. Ausente: hoje")),
        ],
    },
    Tool {
        name: "verificar_dados",
        title: "Verificar dados",
        about: "Procura problemas conhecidos: lançamentos que sobraram de contas fixas excluídas e contas fixas paradas. Para corrigir, use corrigir_dados.",
        kind: Kind::Read,
        fields: Vec::new,
    },
    Tool {
        name: "lancar",
        title: "Lançar",
        about: "Cria de 1 a 200 lançamentos (receita, despesa, transferência, compra parcelada ou estorno). Grava todos ou nenhum. Se já houver um lançamento de mesmo valor, tipo e conta ou cartão a até um dia de diferença, nada é gravado e a resposta mostra os parecidos. Para o que se repete todo mês use salvar_conta_fixa; para pagar fatura, pagar_fatura.",
        kind: Kind::Write,
        fields: || vec![
            required("items", list("Os lançamentos", new_entry(), 1, 200)),
            accept_duplicates(),
            request_id(),
        ],
    },
    Tool {
        name: "alterar_lancamento",
        title: "Alterar um lançamento",
        about: "Muda só os campos informados de um lançamento. Numa compra parcelada, muda só aquela parcela; para as seguintes também, use alterar_parcelas.",
        kind: Kind::Write,
        fields: || {
            let mut changes = entry_changes();
            changes.push(optional("invoiceMonth", nullable(month("Outra fatura, só em compra à vista no cartão"))));
            vec![item_id("Lançamento"), required("changes", object(changes))]
        },
    },
    Tool {
        name: "mover_para_fatura",
        title: "Mover para outra fatura",
        about: "Leva uma compra do cartão para a fatura anterior ou a seguinte. Numa compra parcelada, move todas as parcelas.",
        kind: Kind::Write,
        fields: || vec![
            item_id("Lançamento"),
            required("direction", one_of("Para onde", &["anterior", "seguinte"])),
        ],
    },
    Tool {
        name: "pagar_fatura",
        title: "Pagar fatura",
        about: "Registra o pagamento, total ou parcial, de uma fatura do cartão. Veja o id da fatura em cartoes_e_faturas. Só registra no Grão: não paga nada no banco.",
        kind: Kind::Write,
        fields: || vec![
            required("cardId", integer("Cartão")),
            required("invoiceId", integer("Fatura")),
            required("accountId", integer("Conta de onde sai o dinheiro")),
            required("amountReais", money("Valor pago")),
            optional("date", date("Data do pagamento, até hoje. Ausente: hoje")),
            accept_duplicates(),
            request_id(),
        ],
    },
    Tool {
        name: "salvar_conta",
        title: "Criar ou editar conta",
        about: "Sem id, cria uma conta (name e type obrigatórios). Com id, muda só o informado. Contas não são excluídas, só arquivadas.",
        kind: Kind::Write,
        fields: || vec![
            optional("id", integer("Conta a editar")),
            optional("name", text("Nome, até 60 caracteres")),
            optional("type", one_of("Tipo", &ACCOUNT_TYPES)),
            optional("initialBalanceReais", money("Saldo inicial, pode ser negativo")),
            optional("bank", nullable(text("Id do banco (veja listar_cadastros com include [\"bancos\"])"))),
            optional("archived", boolean("Arquiva ou desarquiva, só com id")),
        ],
    },
    Tool {
        name: "salvar_cartao",
        title: "Criar ou editar cartão",
        about: "Sem id, cria um cartão (name, limitReais, closingDay e dueDay obrigatórios). Com id, muda só o informado. Cartões não são excluídos, só arquivados.",
        kind: Kind::Write,
        fields: || vec![
            optional("id", integer("Cartão a editar")),
            optional("name", text("Nome, até 60 caracteres")),
            optional("limitReais", money("Limite")),
            optional("closingDay", between("Dia do fechamento", 1, 31)),
            optional("dueDay", between("Dia do vencimento", 1, 31)),
            optional("payAccountId", nullable(integer("Conta que costuma pagar a fatura"))),
            optional("artKey", nullable(text("Ilustração: \"bancos/<id do banco>\", ou null"))),
            optional("archived", boolean("Arquiva ou desarquiva, só com id")),
        ],
    },
    Tool {
        name: "salvar_categoria",
        title: "Criar ou editar categoria",
        about: "Sem id, cria uma categoria (name e kind obrigatórios) ou uma subcategoria (com parentId). Com id, muda só o informado.",
        kind: Kind::Write,
        fields: || vec![
            optional("id", integer("Categoria a editar")),
            optional("name", text("Nome, até 60 caracteres")),
            optional("kind", one_of("Tipo, só ao criar", &["despesa", "receita"])),
            optional("parentId", nullable(integer("Categoria principal, para uma subcategoria"))),
            optional("archived", boolean("Arquiva (com as subcategorias) ou desarquiva, só com id")),
        ],
    },
    Tool {
        name: "salvar_pessoa",
        title: "Criar ou renomear pessoa",
        about: "Sem id, cria uma pessoa que usa o cartão ou deve algo. Com id, troca o nome.",
        kind: Kind::Write,
        fields: || vec![
            optional("id", integer("Pessoa a renomear")),
            required("name", text("Nome, até 60 caracteres")),
        ],
    },
    Tool {
        name: "renomear_etiqueta",
        title: "Renomear etiqueta",
        about: "Troca o nome de uma etiqueta em todos os lançamentos. Se o nome novo já existe, use juntar_etiquetas.",
        kind: Kind::Write,
        fields: || vec![
            required("name", text("Nome atual")),
            required("newName", text("Nome novo, até 40 caracteres")),
        ],
    },
    Tool {
        name: "salvar_conta_fixa",
        title: "Criar ou mudar conta fixa",
        about: "Contas fixas são o que se repete (aluguel, assinatura, salário). action: criar (kind, description, amountReais, unit e startDate); editar, pausar, retomar e voltar_a_cobrar (id); encerrar (id e lastDate, a última cobrança; null reativa); mudar_valor (id, amountReais e startDate, a partir de quando vale); mudar_dia (id e startDate, a primeira cobrança no dia novo, com accountId ou cardId se mudar onde cobra: a antiga para e uma nova continua); repetir_lancamento (transactionId, para repetir um lançamento que já existe todo mês).",
        kind: Kind::Write,
        fields: || vec![
            required("action", one_of("O que fazer", &BILL_ACTIONS)),
            optional("id", integer("Conta fixa, em tudo menos criar e repetir_lancamento")),
            optional("transactionId", integer("Lançamento a repetir")),
            optional("kind", one_of("Tipo", &KINDS)),
            optional("description", text("Nome, até 60 caracteres")),
            optional("notes", text("Observações")),
            optional("amountReais", money("Valor de cada cobrança")),
            optional("accountId", nullable(integer("Conta. Use accountId ou cardId"))),
            optional("cardId", nullable(integer("Cartão"))),
            optional("destAccountId", nullable(integer("Conta de destino, só em transferência"))),
            optional("categoryId", nullable(integer("Categoria (obrigatória ao criar despesa ou receita)"))),
            optional("personId", nullable(integer("De quem é"))),
            optional("unit", one_of("Frequência", &UNITS)),
            optional("every", between("A cada quantas unidades. Ausente ao criar: 1", 1, 99)),
            optional("businessDay", nullable(integer("Só no mensal: cobra no N-ésimo dia útil (1 a 20) ou no último (-1)"))),
            optional("startDate", date("Primeira cobrança, ou a data a partir da qual a mudança vale")),
            optional("endDate", nullable(date("Última cobrança possível (null: sem fim)"))),
            optional("lastDate", nullable(date("Em encerrar, a última cobrança"))),
            optional("auto", boolean("Lança como pago sozinho no dia; senão entra como pendente. Ausente ao criar: não")),
        ],
    },
    Tool {
        name: "quitar_conta_fixa",
        title: "Pagar uma conta fixa antes do dia",
        about: "Marca como paga uma cobrança futura de uma conta fixa que ainda não foi lançada. Uma cobrança já lançada como pendente se paga com alterar_lancamento (status \"pago\").",
        kind: Kind::Write,
        fields: || vec![
            item_id("Conta fixa"),
            required("occurrenceDate", date("A data da cobrança")),
            required("accountId", integer("Conta de onde saiu o dinheiro")),
            optional("date", date("Data do pagamento, até hoje. Ausente: hoje")),
        ],
    },
    Tool {
        name: "definir_planejamento",
        title: "Definir planejamento",
        about: "Muda o limite mensal de categorias, a meta e o rendimento de contas e a meta de economia do mês. Muda só o informado; null limpa.",
        kind: Kind::Write,
        fields: || vec![
            optional("budgets", list("Limites por categoria principal de despesa", object(vec![
                required("categoryId", integer("Categoria")),
                required("limitReais", nullable(money("Limite mensal"))),
            ]), 1, 100)),
            optional("accounts", list("Planos das contas", object(vec![
                required("accountId", integer("Conta")),
                optional("goalReais", nullable(money("Meta"))),
                optional("goalDate", nullable(date("Data da meta"))),
                optional("goalArt", nullable(one_of("Ilustração da meta", &crate::repo::goals::GOAL_ART_KEYS))),
                optional("yieldPercent", nullable(percent("Rendimento estimado ao mês"))),
                optional("reserve", nullable(boolean("Conta na reserva de emergência (null: pelo tipo da conta)"))),
                optional("saved", boolean("Dinheiro guardado: fica fora do saldo total e das entradas e saídas")),
            ]), 1, 100)),
            optional("monthlySavingsReais", nullable(money("Quanto guardar por mês"))),
        ],
    },
    Tool {
        name: "lancar_rendimento",
        title: "Lançar rendimento",
        about: "Lança o rendimento de um mês numa conta, pela porcentagem definida no planejamento dela.",
        kind: Kind::Write,
        fields: || vec![
            required("accountId", integer("Conta")),
            required("month", month("Mês, até o atual")),
        ],
    },
    Tool {
        name: "desfazer",
        title: "Desfazer a última exclusão",
        about: "Traz de volta o que a última exclusão feita pela IA apagou (lançamentos, conta fixa ou correção de dados), enquanto o Grão não for fechado. Categoria, etiqueta e pessoa não voltam por aqui.",
        kind: Kind::Write,
        fields: Vec::new,
    },
    Tool {
        name: "alterar_parcelas",
        title: "Alterar esta parcela e as próximas",
        about: "Muda valor, descrição, categoria, observações e etiquetas de uma parcela e das seguintes.",
        kind: Kind::Confirm,
        fields: || vec![
            item_id("A primeira parcela a mudar"),
            required("changes", object(vec![
                optional("amountReais", money("Valor de cada parcela")),
                optional("description", text("Descrição")),
                optional("categoryId", nullable(integer("Categoria"))),
                optional("notes", text("Observações")),
                optional("tags", tags()),
                optional("personId", nullable(integer("De quem é"))),
            ])),
        ],
    },
    Tool {
        name: "excluir_lancamentos",
        title: "Excluir lançamentos",
        about: "Exclui de 1 a 200 lançamentos. Dá para voltar com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![
            required("ids", list("Os lançamentos", integer("Id"), 1, 200)),
            optional("withNextInstallments", boolean("Com um só id de compra parcelada: exclui essa parcela e as seguintes")),
        ],
    },
    Tool {
        name: "excluir_conta_fixa",
        title: "Excluir conta fixa",
        about: "Exclui uma conta fixa. Os lançamentos que ela gerou ficam, a não ser que se peça para apagar. Para só parar de cobrar, use salvar_conta_fixa com encerrar. Dá para voltar com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![
            item_id("Conta fixa"),
            optional("deletePending", boolean("Apaga também os lançamentos pendentes dela. Ausente: não")),
            optional("deletePaid", boolean("Apaga também os lançamentos pagos dela. Ausente: não")),
        ],
    },
    Tool {
        name: "excluir_categoria",
        title: "Excluir categoria",
        about: "Exclui uma categoria. Se ela tem lançamentos, subcategorias ou contas fixas, moveToId diz qual categoria os recebe. Não volta com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![
            item_id("Categoria"),
            optional("moveToId", integer("Categoria que recebe os itens")),
        ],
    },
    Tool {
        name: "excluir_etiqueta",
        title: "Excluir etiqueta",
        about: "Tira uma etiqueta de todos os lançamentos (os lançamentos ficam). Não volta com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![required("name", text("Etiqueta"))],
    },
    Tool {
        name: "juntar_etiquetas",
        title: "Juntar etiquetas",
        about: "Passa tudo o que tem a etiqueta name para a etiqueta intoName, e name deixa de existir. Não volta com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![
            required("name", text("Etiqueta que deixa de existir")),
            required("intoName", text("Etiqueta que fica")),
        ],
    },
    Tool {
        name: "excluir_pessoa",
        title: "Excluir pessoa",
        about: "Exclui uma pessoa. As despesas dela passam a ser de quem usa o Grão. Não volta com desfazer.",
        kind: Kind::Confirm,
        fields: || vec![
            item_id("Pessoa"),
            optional("deletePayments", boolean("Apaga também os pagamentos que ela fez. Ausente: não")),
        ],
    },
    Tool {
        name: "corrigir_dados",
        title: "Corrigir dados",
        about: "Corrige o que verificar_dados achou: apaga sobras de contas fixas excluídas ou faz contas fixas paradas voltarem a cobrar.",
        kind: Kind::Confirm,
        fields: || vec![required("fixes", list("As correções", object(vec![
            required("key", one_of("A verificação", &crate::repo::maintenance::CHECKS)),
            required("ids", list("Os itens", integer("Id"), 1, 5000)),
        ]), 1, 2))],
    },
];
