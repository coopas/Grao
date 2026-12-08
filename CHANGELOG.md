# Mudanças

## 0.3.0 — 2026-12-08

O mesmo Grão da 0.2, reconstruído sobre o Tauri 2 (notas completas em [`docs/notas/v0.3.0.md`](docs/notas/v0.3.0.md)).

- Saiu o Electron; a tela continua em React e a camada de dados foi reescrita em Rust, conferida contra as
  respostas gravadas do 0.2 (`conformance/`) e por um teste diferencial.
- Instalador de 130,2 MB para 24,4 MB; portátil de 120,4 MB para 30,4 MB.
- Mesma pasta de dados, mesmos backups: o 0.3 abre os dados do 0.2 sem migração, e dá para voltar ao 0.2.
- Barra de título do sistema, com a cor do Grão no Windows 11.
- Conferência dos dados na abertura: um valor que o Grão não consegue representar leva à tela de recuperação.
- Diário de erros (`grao.log`) na pasta dos dados, sem dados financeiros nem caminhos completos.
- Linux só como AppImage por enquanto (o `.deb` está nos planos), feito pela construção automática e ainda não
  testado à mão.

## 0.2.0 — 2026-12-08

- Cartões de crédito, com fechamento, vencimento, limite e a fatura de cada mês (aberta, fechada, paga ou
  vencida).
- Compras no cartão, parcelas, estornos, mudar uma compra de fatura e o pagamento da fatura.
- Contas fixas (recorrências), geradas na data certa, inclusive transferências que se repetem.
- Calendário do mês, com o total de cada dia.
- Início e menu com cartões e contas fixas.
- Planilha CSV com cartão, fatura, parcela e conta fixa; backups da 0.1 importam na 0.2.

## 0.1.0 — 2026-12-07

- Contas, com saldo inicial, saldo do dia e patrimônio.
- Lançamentos (receitas, despesas e transferências), com filtros e lançamento rápido.
- Categorias e etiquetas.
- Tela inicial com o resumo do mês e gráficos.
- Backup `.grao`, cópias automáticas diárias e recuperação de um banco estragado.
- Instalador e versão portátil para Windows.
