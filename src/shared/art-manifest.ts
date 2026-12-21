// Manifesto das artes do app. Cada chave `pasta/nome` aponta para o arquivo
// em `assets/art/`. Os nomes têm de ser exatamente estes.
// Arquivo ausente não é erro: quem exibe a arte mostra um substituto.

export const ART_KEYS = [
  // logo (2)
  'logo/app-icon',
  'logo/simbolo',

  // nino: folha de referência e 12 poses (13)
  'nino/referencia',
  'nino/parado',
  'nino/acenando',
  'nino/feliz',
  'nino/comemorando',
  'nino/pensando',
  'nino/alerta',
  'nino/preocupado',
  'nino/apontando',
  'nino/dormindo',
  'nino/lupa',
  'nino/guardando',
  'nino/piscando',

  // categorias de despesa (24)
  'categorias/mercado',
  'categorias/restaurante',
  'categorias/delivery',
  'categorias/transporte',
  'categorias/combustivel',
  'categorias/carro',
  'categorias/moradia',
  'categorias/aluguel',
  'categorias/contas-de-casa',
  'categorias/internet-telefone',
  'categorias/saude',
  'categorias/farmacia',
  'categorias/educacao',
  'categorias/lazer',
  'categorias/viagem',
  'categorias/assinaturas',
  'categorias/compras',
  'categorias/roupas',
  'categorias/pets',
  'categorias/presentes',
  'categorias/cuidados-pessoais',
  'categorias/academia',
  'categorias/impostos-taxas',
  'categorias/outros-despesa',

  // categorias de receita (8)
  'categorias/salario',
  'categorias/freelance',
  'categorias/rendimentos',
  'categorias/presente-recebido',
  'categorias/reembolso',
  'categorias/venda',
  'categorias/aluguel-recebido',
  'categorias/outros-receita',

  // contas (5)
  'contas/corrente',
  'contas/poupanca',
  'contas/dinheiro',
  'contas/carteira',
  'contas/investimento',

  // metas (10)
  'metas/viagem',
  'metas/casa',
  'metas/carro',
  'metas/reserva',
  'metas/estudos',
  'metas/eletronico',
  'metas/casamento',
  'metas/bebe',
  'metas/aposentadoria',
  'metas/outro',

  // telas vazias (6)
  'vazios/sem-lancamentos',
  'vazios/sem-contas',
  'vazios/sem-cartoes',
  'vazios/sem-metas',
  'vazios/sem-relatorio',
  'vazios/busca-vazia',
] as const;

export type ArtKey = (typeof ART_KEYS)[number];

/** O logo de um banco de `bank-list.json`, baixado pelo dono (não é arquivo de `assets/art/`). */
export type BankArtKey = `bancos/${string}`;

/** O que o `Art` mostra: uma arte do app ou o logo de um banco. */
export type ArtName = ArtKey | BankArtKey;

/** Caminho de cada arte, relativo a `assets/art/`. */
export const ART: Record<ArtKey, string> = Object.fromEntries(
  ART_KEYS.map((key) => [key, `${key}.png`]),
) as Record<ArtKey, string>;
