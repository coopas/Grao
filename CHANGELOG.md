# Mudanças

## 0.10.0

Caixinhas, renda fixa pelo CDI e "Meu mês" (notas completas em [`docs/notas/v0.10.0.md`](docs/notas/v0.10.0.md)).

- Tela Investimentos: caixinhas com saldo manual, CDB e RDB por percentual do CDI, com bruto, IOF, imposto de renda e
  líquido estimados por aplicação, o que dá para resgatar hoje, gráfico, conferência com o extrato e histórico.
- Aportes e resgates ligados aos lançamentos: planejados, parciais, a caminho, a conciliar e revertidos. Um pedido
  repetido não grava duas vezes.
- "Meu mês" no Início: contas do mês, aporte e livre para gastar, com a conta de cada número. Simuladores de meta, de
  resgate e de compra.
- As taxas do CDI vêm do Banco Central, só com uma caixinha que as use; dá para desligar.
- Usar com IA: 10 ferramentas novas (44 ao todo).
- Banco de dados na versão 6. Backups das versões anteriores continuam entrando.

## 0.9.0

Segundo plano e uso com IA (notas completas em [`docs/notas/v0.9.0.md`](docs/notas/v0.9.0.md)).

- Segundo plano, no Windows: fechar a janela deixa o Grão no ícone perto do relógio (na primeira vez, um aviso
  explica). Configurações › Preferências › Segundo plano liga "Abrir com o Windows" (desligado por padrão) e desliga
  "Continuar em segundo plano ao fechar".
- Usar com IA: Configurações › IA deixa um programa de IA do computador (Claude Code, Claude Desktop e outros que
  falam MCP) usar o Grão. Vem desligado e, ligado, começa em "Só consultar"; "Consultar e alterar" libera lançar,
  editar e excluir, com prévia e confirmação nas exclusões. São 34 ferramentas: visão geral, busca, análise de
  gastos, calendário, faturas, contas fixas, pessoas, planejamento, simulação de compra, cadastros e correções. O que
  a IA consulta vai para a empresa dela.
- Uma cópia dos dados antes da primeira alteração da IA no dia, em Configurações › Backup.
- Uma atualização deixada para "Depois" é instalada ao sair do Grão, e não mais com o Windows desligando.

## 0.8.0

Logos dos bancos e parcelas na fatura aberta (notas completas em [`docs/notas/v0.8.0.md`](docs/notas/v0.8.0.md)).

- Configurações › Bancos baixa os logos de 85 bancos (do repositório Bancos-em-SVG) para este computador; a conta
  ganha o campo "Banco (opcional)" e o cartão, "Ou o logo do banco". O logo aparece onde aparecia a imagem da conta
  ou do cartão; sem ele, a imagem de sempre. Os logos não vão para o backup.
- A 2ª parcela em diante de uma compra parcelada conta na fatura aberta desde que ela abre (antes esperava o dia da
  compra no mês).
- Banco de dados na versão 5 (`accounts.bank`).

## 0.7.2

Sobra no mês no Calendário (notas completas em [`docs/notas/v0.7.2.md`](docs/notas/v0.7.2.md)).

- O resumo do Calendário traz, ao lado de "A pagar no mês" e "A receber", a diferença dos dois: "Sobra no mês" ou,
  em vermelho, "Falta no mês". Na janela estreita e no celular os três números ficam um degrau menores.

## 0.7.1

Verificar dados (notas completas em [`docs/notas/v0.7.1.md`](docs/notas/v0.7.1.md)).

- Configurações › Preferências › "Verificar dados": procura o que erros de versões antigas deixaram gravado, mostra
  item por item e corrige os marcados, com Desfazer. Por enquanto: lançamentos pagos que ficaram de contas fixas
  excluídas até a 0.7.0 (apagar) e contas fixas paradas porque o relógio voltou (voltar a cobrar). Correções de
  erros futuros entram no mesmo botão.

## 0.7.0

Dinheiro guardado, excluir conta fixa com tudo e quatro contas corrigidas (notas completas em
[`docs/notas/v0.7.0.md`](docs/notas/v0.7.0.md)).

- Dinheiro guardado: a conta marcada (Contas › Nova conta ou Editar › "Dinheiro guardado (caixinha)") fica fora do
  saldo total, da evolução, do previsto e das entradas e saídas; o Início mostra o guardado à parte.
- Excluir conta fixa: "Apagar tudo" apaga também os lançamentos pagos dela, e o saldo volta ao de antes dela (antes
  só os pendentes podiam sair). Desfazer devolve tudo.
- Correções: o lançamento pago com data de amanhã ao fim do mês entra no "a pagar"/"a receber" e no previsto; a
  fatura aberta que vence no mês conta as compras dela com data depois de hoje; em Pessoas, a receita pendente não
  conta como pagamento; "se as pessoas pagarem" não soma duas vezes o que já está em "a receber".
- O banco vai para a versão 4 (uma coluna nova; o do 0.6 migra sozinho, com cópia antes). Um backup feito aqui é
  recusado pelo 0.6.

## 0.6.1

O Grão no celular revisto, tela por tela (notas completas em [`docs/notas/v0.6.1.md`](docs/notas/v0.6.1.md)).

- Barra de baixo com cinco lugares e o nome de cada um à vista: Início, Lançamentos, o "Lançar" no meio (o botão
  principal do app, ao alcance do polegar, em todas as telas), Cartões e "Mais", uma folha com as outras telas nos
  grupos do menu do PC. Antes, os dez ícones rolavam de lado e só a tela aberta tinha nome.
- Gavetas e janelas viram uma folha que sobe de baixo, com a alça (arrastar para baixo fecha), acima do teclado e
  da área segura do aparelho; ao abrir, o teclado não sobe sozinho. Os atalhos de teclado saem do rodapé.
- Toque e leitura: botões, opções e filtros com alvo de 44 px; campos com fonte de 16 px (o iPhone não dá zoom ao
  tocar num campo); os avisos e o aviso de versão ficam acima da barra; cartões com menos respiro.
- Lançamentos: o mês e a busca na largura toda, a lista de cada filtro embaixo deles, a categoria e a pessoa
  inteiras (a linha quebra em vez de cortar em "Com…"). Calendário: em cada dia o número e as marcas, sem texto
  partido; o dia tocado abre o painel com tudo. Planejar: o nome da categoria inteiro. Contas e Cartões: cartões
  mais baixos. Contas fixas: o nome nunca some atrás do selo. Gráfico de barras: nomes com reticências.
- Correções: "sobram R$" (era "r$") no previsto com as pessoas pagando; "De outras pessoas" alinhado na lista de
  compras da fatura.
- `npm run capturas -- --revisao <pasta>` captura todas as telas e os formulários no celular (dois tamanhos, os
  dois temas); a semente de demonstração ganha pessoas, metas, limites e mais um parcelamento.

## 0.6.0

Pessoas, planejamento, metas e atualização automática (notas completas em [`docs/notas/v0.6.0.md`](docs/notas/v0.6.0.md)).

- Pessoas: "De quem é" na despesa (em conta ou no cartão, a parcelada em todas as parcelas) e na conta fixa; a tela
  Pessoas com o mês de cada uma (neste mês, falta pagar ou crédito, a vir, total), os itens e "Registrar
  pagamento"; filtro e selo em Lançamentos, a parte de outras pessoas na fatura e a coluna `pessoa` na planilha.
- Planejar: orçamento por categoria (e "Orçamento do mês" no Início), meta de economia do mês e reserva de
  emergência (quantos meses de gastos ela cobre).
- Metas: meta com valor, data e ilustração em qualquer conta, "Guardar" e "Retirar", rendimento estimado e
  "Lançar rendimento do mês" (uma vez por conta e mês).
- Conta fixa mensal no N-ésimo dia útil ou no último dia útil, sem os feriados bancários nacionais.
- Início: "Previsto para o fim do mês" e "Evolução" (a sobra dos últimos 6 meses). Cartões: parcelamentos em
  andamento, com quanto se libera quando cada um terminar.
- Os dados ganham a versão 3 do banco (só tabelas novas; o banco da 0.5 migra sozinho ao abrir, com uma cópia
  antes). Um backup da 0.5 importa aqui; um backup feito aqui é recusado pela 0.5.
- Atualização automática pelo GitHub: o app instalado (o instalador do Windows e o AppImage do Linux) procura uma
  versão nova ao abrir e a cada 6 horas, baixa sozinho e avisa "pronto para instalar"; reinicia na hora ou instala
  ao fechar, sempre depois da cópia do dia e com o banco fechado. O portátil só avisa e abre a página da versão.
  Desliga em Configurações › Preferências › Atualizações. Quem está na 0.5.0 ou antes instala esta versão à mão
  uma vez.
- O lançamento assina o instalador e o AppImage para o atualizador e publica o `latest.json` junto.

## 0.5.0

Tema escuro e o Grão no celular (notas completas em [`docs/notas/v0.5.0.md`](docs/notas/v0.5.0.md)).

- Tema escuro em Configurações › Preferências: Sistema (acompanha o Windows), Claro ou Escuro.
- Modo celular (Configurações › Celular, desligado por padrão): o computador serve o Grão na rede local e o
  celular, pareado por QR, lê e grava nos dados do computador ao vivo, sem servidor de terceiros.
- Tela estreita com barra de navegação embaixo e "Adicionar à tela inicial".
- A janela preta do WebView2 volta sozinha (recarrega ou reinicia o app), com a queda anotada no `grao.log`.

## 0.4.0

Conta fixa com prazo (notas completas em [`docs/notas/v0.4.0.md`](docs/notas/v0.4.0.md)).

- "Até quando" na conta fixa nova e na edição: sem fim (como antes), um número de vezes ou até uma data, com as
  datas e o total antes de salvar.
- "2 de 3" na lista das contas fixas (com o selo "Termina em …"), no detalhe (o que falta e quanto, sem as pagas
  antes do dia), nas Próximas contas, no painel do dia do calendário e nas linhas de lançamento; a que terminou diz
  quando ("Terminou em 10 de março (3 de 3)").
- Mudar o dia de uma conta com prazo mantém o número de cobranças que faltam; um limite de data (Encerrar, ou
  "Até uma data" fora do dia de cobrança) continua sendo data.
- Os dados e os backups não mudam: um backup do 0.4 importa no 0.3.
- Testes reorganizados por camada (mapa em [`tests/LEIAME.md`](tests/LEIAME.md)); nomes do tempo do Electron
  atualizados.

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
