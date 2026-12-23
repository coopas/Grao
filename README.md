# Grão

[![CI](https://img.shields.io/github/actions/workflow/status/coopas/Grao/ci.yml?branch=main&label=CI)](https://github.com/coopas/Grao/actions/workflows/ci.yml)
[![Última versão](https://img.shields.io/github/v/release/coopas/Grao?label=vers%C3%A3o)](https://github.com/coopas/Grao/releases/latest)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)](LICENSE)

Finanças pessoais no seu computador, sem conta e sem nuvem. O Grão guarda as suas contas,
lançamentos, cartões de crédito com faturas e parcelas, contas fixas e o calendário do mês num arquivo do seu
próprio computador, mostra o resumo do mês na tela inicial e faz cópias de segurança sozinho. É um programa
para Windows e Linux, em português, feito com [Tauri 2](https://v2.tauri.app) (tela em React, dados em Rust e
SQLite).

| | | |
| --- | --- | --- |
| ![Tela inicial com o resumo do mês, as contas e o que vence](docs/imagens/inicio.png) | ![Lista de lançamentos com filtros](docs/imagens/lancamentos.png) | ![Cartões de crédito com a fatura aberta](docs/imagens/cartoes.png) |
| ![Calendário do mês com o total de cada dia](docs/imagens/calendario.png) | ![Contas fixas com a próxima cobrança de cada uma](docs/imagens/contas-fixas.png) | |

Capturas da interface com dados de demonstração.

## Baixar

Os arquivos ficam na página da [última versão](https://github.com/coopas/Grao/releases/latest):

| Sistema | Arquivo | Para quem |
| --- | --- | --- |
| Windows 10 e 11 | `Grao-<versão>-instalador.exe` | a maioria: instala só para o seu usuário (sem senha de administrador), com atalho no menu Iniciar e, se quiser, na área de trabalho |
| Windows 10 e 11 | `Grao-<versão>-portatil.exe` | quem não quer instalar: um arquivo só, que abre direto |
| Linux (x86-64) | `Grao-<versão>-linux-x86_64.AppImage` | a maioria das distribuições: dê permissão de execução (`chmod +x`) e abra |

Junto vai o `SHA256SUMS.txt`, com a soma SHA-256 de cada arquivo, para conferir o download. Os arquivos `.sig` e
o `latest.json` são da atualização automática (veja abaixo); não é preciso baixá-los.

- **Atualização automática.** O Grão instalado (o instalador do Windows e o AppImage do Linux) se atualiza
  sozinho a partir da versão que vem depois da 0.5.0: procura uma versão nova ao abrir e a cada 6 horas, baixa
  em segundo plano e avisa "pronto para instalar"; você reinicia na hora ou ele instala quando você sair do Grão.
  **Quem está na 0.5.0 ou antes precisa baixar e instalar a próxima versão à mão uma vez** (por cima da que já
  está, sem desinstalar: os dados ficam). Dali em diante, ela chega sozinha. O portátil não se atualiza sozinho:
  ele avisa que há versão nova e abre a página para baixar. Para desligar, veja "Tudo local", logo abaixo.
- **Aviso do Windows na primeira vez.** O Grão não é assinado digitalmente (a assinatura custa um certificado
  pago). Na primeira vez que abrir o instalador ou o portátil, o Windows pode mostrar "O Windows protegeu o
  computador" (SmartScreen). Clique em **Mais informações** e depois em **Executar assim mesmo**.
- **WebView2.** O Grão usa o WebView2 Runtime da Microsoft, que já vem no Windows 11. No Windows 10 ele pode
  faltar: o instalador baixa e instala o WebView2 (sem internet nesse caso, ele para antes de copiar o Grão,
  com a mensagem "Falha ao instalar WebView2! O programa não pode executar sem ele."; rode de novo com
  internet). O portátil não instala nada: sem o WebView2, ele não abre (o Grão foi feito para avisar isso numa
  caixa em português, mas essa caixa ainda não foi vista numa máquina sem WebView2).
- **Linux.** Por enquanto só o AppImage, que sai da construção automática do GitHub (Ubuntu 22.04) e **ainda não
  foi testado à mão** por ninguém; um pacote `.deb` está nos planos. O AppImage tem cerca de 100 MB porque leva
  junto o WebKitGTK (o motor da tela). Se algo não funcionar, abra uma issue. Em algumas distribuições o AppImage
  só abre com o pacote da FUSE 2 instalado (`libfuse2`). Feche outros programas que abram o `grao.db` antes de
  importar um backup: no Windows o Grão recusa a troca dos dados nesse caso; no Linux ela acontece mesmo assim.
- **macOS.** Ainda não há versão para macOS.

## O que o Grão faz

- **Contas:** corrente, poupança, dinheiro, carteira e investimento, com saldo inicial e saldo do dia;
  arquivar uma conta tira ela da tela sem apagar o histórico. Uma conta marcada como **dinheiro guardado**
  (caixinha) fica fora do saldo total, do previsto e das entradas e saídas: o Início mostra o guardado à parte.
- **Lançamentos:** receitas, despesas e transferências, com categoria, etiquetas, observação e situação
  (pago ou pendente); filtros por período, conta, cartão, categoria, tipo, situação, etiqueta e busca;
  lançamento rápido; desfazer depois de apagar.
- **Cartões de crédito:** fechamento e vencimento de cada cartão, a fatura de cada mês (aberta, fechada, paga
  ou vencida), pagamento da fatura de outra conta, estornos, mudar uma compra de fatura e o limite usado.
- **Parcelas:** compra parcelada no cartão, com cada parcela na fatura do mês dela.
- **Contas fixas:** o que se repete (aluguel, assinatura, salário, transferência para a poupança), gerado na
  data certa, com pausa, mudança de valor e de dia; com prazo ("Até quando": um número de vezes ou até uma
  data), um empréstimo ou um parcelamento no boleto fica só os meses dele e cada cobrança mostra qual é ("2 de 3").
  Excluir uma conta fixa deixa escolher: manter o que ela lançou, apagar os pendentes ou apagar tudo (o saldo volta
  ao de antes dela).
  A mensal pode cobrar num dia útil: o 5º dia útil (comum no salário) ou o último dia útil do mês, sem os fins de
  semana e os feriados bancários nacionais (Carnaval, Sexta-feira Santa e Corpus Christi inclusive).
- **Pessoas:** quem usa o seu cartão ou te deve algo. Uma despesa (em conta ou no cartão, a compra parcelada com
  todas as parcelas) e uma conta fixa podem ser "De quem é" de uma pessoa; a tela Pessoas mostra, mês a mês, o que
  cada uma gastou, quanto falta pagar (ou o crédito dela), o que vem nas parcelas futuras e o total, e registra o
  pagamento dela (uma receita, Reembolso). Lançamentos filtram por pessoa; a fatura diz quanto é de outras pessoas.
- **Planejar:** orçamento por categoria (um limite por mês, com a barra e "passou R$ X"), meta de economia do mês
  (entradas menos saídas contra quanto quer guardar) e reserva de emergência (o saldo das contas marcadas, por
  padrão poupança e investimento, e quantos meses de gastos ele cobre).
- **Metas:** qualquer conta (uma poupança, uma caixinha) pode ter uma meta com valor, data e ilustração: o Grão
  mostra quanto falta e quanto guardar por mês até a data. "Guardar" e "Retirar" são transferências; com um
  rendimento estimado (% ao mês), "Lançar rendimento do mês" lança a receita uma vez por mês.
- **Investimentos (caixinhas):** o dinheiro guardado num lugar só. Uma caixinha pode ter saldo manual (você confere
  com o banco) ou ser um **CDB ou RDB que rende um percentual do CDI**: o Grão estima o bruto, o IOF, o imposto de
  renda e o líquido de cada aplicação, diz o que dá para resgatar hoje e o que está bloqueado, e simula um resgate
  antes de você pedir. Aporte e resgate registram o que você já fez no banco; o Grão nunca movimenta dinheiro. O que
  falta saber (a data de uma aplicação, uma taxa) aparece como falta, não como zero. Os números são estimativas: o
  valor certo é o do extrato.
- **Meu mês:** no Início, três números: as contas do mês, o aporte planejado e o **livre para gastar** (o saldo das
  contas do dia a dia menos o que ainda vence, o aporte que falta e a margem que você quiser proteger). Tocar em cada
  um mostra a conta. Uma simulação de compra diz quanto o livre e a meta mudam.
- **Calendário:** o mês com o total de cada dia, o que vence e o que entra.
- **Início:** o resumo do mês, as contas, o que está para pagar e para receber, o previsto para o fim do mês
  ("Sobram R$ X" ou "Faltam R$ X", com a conta aberta), o orçamento do mês (só as categorias com limite) e a
  evolução da sobra dos últimos 6 meses. Em Cartões, os parcelamentos em andamento: a parcela de hoje, o que
  falta, a última e quanto se libera quando cada um terminar.
- **Backup:** um arquivo `.grao` com todos os dados, para guardar ou levar para outro computador; cópias
  automáticas diárias; planilha CSV dos lançamentos para abrir no Excel.
- **Segundo plano (Windows):** fechar a janela deixa o Grão no ícone perto do relógio; clique nele para abrir de
  novo, ou com o botão direito › **Sair** para encerrar. Em Configurações › Preferências › Segundo plano dá para
  desligar isso e para ligar **Abrir com o Windows** (abre só no ícone; vem desligado).
- **Tema escuro:** Configurações › Preferências › Tema: Sistema (acompanha o claro ou escuro do Windows),
  Claro ou Escuro.
- **No celular:** Configurações › Celular liga um servidor na rede local; o celular lê o QR e abre o Grão no
  navegador, usando os dados deste computador ao vivo (veja [Usar no celular](#usar-no-celular)).
- **Com IA:** Configurações › IA deixa um programa de IA do seu computador (como o Claude) consultar os seus dados
  e, se você liberar, lançar e editar (veja [Usar com IA](#usar-com-ia)). Vem desligado.

**Tudo local.** Os dados ficam só no seu computador e o Grão não os envia pela internet: ele não tem conta, nuvem,
propaganda nem telemetria. A exceção é escolha sua: se você ligar o acesso da IA, o que ela consultar vai para a
empresa dela (veja [Usar com IA](#usar-com-ia)). A página do app só conversa com o próprio app (a política de segurança da página, em
`src/renderer/index.html`, só permite `connect-src 'self'` e o canal local do Tauri). O que vai à
rede:

- **A taxa do CDI** (só se alguma caixinha rende pelo CDI). Uns segundos depois de abrir o app, e depois a cada 4
  horas, o lado em Rust pede ao Banco Central (`https://api.bcb.gov.br`, série 4389) as taxas dos dias que faltam.
  O pedido leva o número da série e as datas de começo e fim, e o nome e a versão do Grão; nenhum valor, nome ou
  conta. A data de começo é a mais antiga em que falta taxa, perto da sua primeira aplicação. Sem internet, o cálculo
  para na última taxa recebida e a tela diz até que dia ele vai. Para desligar: Configurações › Preferências ›
  **Buscar o CDI pela internet**.
- **A procura de atualização**, no GitHub do Grão (Configurações › Preferências › Atualizações). Uns segundos depois de abrir o app,
  e depois a cada 6 horas com ele aberto, o lado em Rust baixa um arquivo pequeno,
  `https://github.com/coopas/Grao/releases/latest/download/latest.json`, que diz qual é a última versão. Se ela
  for mais nova, o app instalado baixa o instalador dela do mesmo lugar e confere a assinatura antes de usar (um
  arquivo que não foi assinado pela chave do Grão é recusado). Nada é enviado além do pedido do arquivo: nenhum
  dado seu, nenhum identificador. O GitHub vê o pedido como vê o de qualquer download (o endereço de rede e o nome
  do componente que pediu, `tauri-plugin-updater`). Sem internet, nada acontece: a falha fica só no `grao.log`.
- **Para desligar:** desligue **Atualizar automaticamente** em Configurações › Preferências › Atualizações. Aí o
  Grão só procura quando você aperta **Procurar atualizações agora**.
- **O portátil** procura do mesmo jeito, mas não baixa nada sozinho: avisa e, se você quiser, abre a página da
  versão nova no navegador.
- **A instalação no Windows sem o WebView2:** o instalador baixa o WebView2 da Microsoft.

O Grão só abre uma porta se você ligar: a do modo celular (Configurações › Celular), que atende só a rede local, e a
do acesso da IA (Configurações › IA), que atende só o próprio computador. As duas vêm desligadas.

## Usar no celular

1. No computador, abra **Configurações › Celular** e ligue **Abrir o Grão no celular**. Na primeira vez, o
   Windows pode perguntar se o Grão pode usar a rede: permita em **redes privadas**.
2. Com o celular na mesma rede Wi-Fi, leia o QR com a câmera e toque no endereço. O Grão abre no navegador;
   para usar como app, escolha "Adicionar à tela inicial".
3. O celular trabalha direto nos dados do computador: o que você lança num aparece no outro. O computador
   precisa estar com o Grão aberto.

No celular, a barra de baixo leva ao Início, aos Lançamentos e aos Cartões; o botão do meio lança de qualquer
tela, e "Mais" abre as outras telas. Os formulários sobem de baixo, como uma folha.

| | | |
| --- | --- | --- |
| ![Início no celular, com o saldo, os cartões e a barra de baixo](docs/imagens/celular/inicio.png) | ![Lançamentos no celular, com o mês, a busca e os filtros](docs/imagens/celular/lancamentos.png) | ![Calendário no celular, com as marcas de cada dia](docs/imagens/celular/calendario.png) |

Como funciona, e o que protege:

- **Sem intermediário.** O computador serve a página e um WebSocket na porta 47800 (ou outra livre), só para
  endereços da rede local (10.x, 172.16–31.x, 192.168.x). Nada passa por servidor de terceiros, VPS ou internet.
- **Pareamento.** O QR leva uma chave aleatória de 32 bytes, só deste computador; sem ela, o celular não entra
  (5 tentativas erradas bloqueiam o aparelho por um minuto). **Gerar novo QR** troca a chave e desconecta todos.
  A chave fica em `lan.json`, na pasta dos dados, fora do banco: ela não vai para os backups.
- **Sem criptografia.** A conexão é `http`/`ws` comum: na mesma rede, alguém com as ferramentas certas poderia
  ler o tráfego. Use só em redes de confiança (a de casa) e desligue quando não estiver usando.
- **Pelo celular não dá** para fazer backup, importar, restaurar nem mexer no modo celular: isso é do computador.
- **Conferência dos dados.** Depois de cada gravação, de qualquer lado, o computador calcula o SHA-256 de cada
  tabela e avisa os celulares do que mudou. Cada celular guarda o instante e o digest da última vez em que ficou
  atualizado: ao reconectar (e a cada minuto, e ao voltar para a tela), confere com o computador e relê o que
  precisar. O computador guarda os instantes das mudanças dos últimos 30 dias em `sincronizacao.json`, na pasta
  dos dados; um celular que ficou fora mais tempo que isso relê tudo.

## Usar com IA

O Grão fala [MCP](https://modelcontextprotocol.io), o protocolo com que programas de IA usam outros programas. Dá para
pedir, em português: "quanto gastei com mercado este mês, comparado com o passado?", "se eu comprar isto em 10 vezes,
como ficam as faturas?", "lança estas compras".

1. Em **Configurações › IA**, ligue **Permitir que uma IA use o Grão** e escolha **Só consultar** (o padrão) ou
   **Consultar e alterar**.
2. **Claude Code:** copie o comando da tela e rode uma vez no terminal. É este, com o caminho do seu Grão:
   `claude mcp add --scope user grao "C:\...\grao.exe" mcp`.
   **Claude Desktop:** copie a configuração da tela para o arquivo que ele abre em Configurações › Desenvolvedor ›
   Editar configuração.
   Outros programas podem usar o endereço e a chave que a tela mostra (MCP por HTTP, só neste computador).
3. No Windows, se o Grão estiver fechado, a IA o abre só no ícone perto do relógio. No Linux, deixe o Grão aberto.

Reconecte o Grão na IA depois de mudar o que ela pode fazer e depois de uma atualização do Grão, que derruba a
conexão. Se mudar o portátil de pasta, conecte de novo: o caminho é outro.

O que saber antes de ligar:

- **Privacidade.** O que a IA consulta (valores, descrições, nomes) vai para a empresa dela pela internet. O Grão não
  controla o que acontece lá.
- **Investimentos.** A IA consulta as caixinhas, o mês e o CDI, simula resgate, compra e meta e, em **Consultar e
  alterar**, salva o plano e registra aportes e resgates já feitos. Mudar o contrato de uma caixinha (percentual,
  vencimento, vínculo com a conta) é só na tela.
- **Só consultar** não muda os dados. As cobranças de contas fixas que venceram entram, como ao abrir uma tela.
- **Consultar e alterar.** Antes da primeira alteração do dia o Grão guarda uma cópia (`backups/antes-ia-*.db`; ficam
  as 7 mais recentes), que aparece em Configurações › Backup. Vários lançamentos num pedido entram todos ou nenhum, e
  um parecido com outro que já existe é recusado até você dizer que não é repetido.
- **Excluir** mostra antes o que vai sair e pede confirmação. Se o programa de IA sabe perguntar, a pergunta aparece
  para você; se não sabe, o Grão depende de a IA mostrar a prévia e esperar o seu sim. Prefira **Só consultar** num
  programa em que você não confia.
- **Desfazer** traz de volta a última exclusão de lançamentos ou de conta fixa feita pela IA, até o Grão fechar.
  Categoria, etiqueta e pessoa excluídas só voltam pela cópia.
- **Fora do alcance da IA:** backup, importação, restauração, atualização, o modo celular e o próprio acesso da IA.
- **A chave** fica em `ia.json`, na pasta dos dados, e não vai para os backups. **Gerar nova chave** troca na hora.

## Onde ficam os dados

Os dados ficam no arquivo `grao.db`, na pasta de dados do Grão (a mesma desde a versão 0.1):

| Sistema | Pasta |
| --- | --- |
| Windows | `C:\Users\<seu usuário>\AppData\Roaming\grao\` (`%APPDATA%\grao`) |
| Linux | `$XDG_CONFIG_HOME/grao/` (normalmente `~/.config/grao/`) |

Essa pasta é a mesma para o app instalado e para o portátil. Para abri-la pelo app: **Configurações › Backup ›
Abrir a pasta**. Dentro dela: `grao.db` (com `grao.db-wal` e `grao.db-shm` enquanto o app está aberto), a pasta
`backups/` e, se algum dia o Grão precisou recuperar o banco, arquivos `anterior-….db` e `corrompido-….db`.
Nada disso deve ser apagado à mão. Com o modo celular, também `lan.json` (a chave do QR) e
`sincronizacao.json` (o registro das mudanças); apagar os dois só desfaz o pareamento. Se você mexeu no
interruptor das atualizações, `atualizacao.json` guarda a escolha (apagar volta ao padrão, ligado). `segundo-plano.json` guarda
as escolhas do segundo plano e `ia.json`, as do acesso da IA (com a chave dele); "Abrir com o Windows" fica no próprio Windows, e o desinstalador a remove.

O arquivo `grao.log` (e o anterior, `grao.log.1`) é o diário de erros do app: data, hora e o que deu errado,
sem nenhum dado financeiro, nome ou descrição; um caminho de arquivo aparece só pelo nome do arquivo (ou como
`<dados>\…` dentro da pasta dos dados), nunca com a sua pasta de usuário. Ele pode ser apagado a qualquer
hora. Se for relatar um problema, mande-o junto.

Desinstalar o Grão não apaga essa pasta. No Windows, o desinstalador tem uma caixa "Remover dados do
programa": ela apaga só `%APPDATA%\app.grao.desktop` e `%LOCALAPPDATA%\app.grao.desktop` (a memória do
WebView2), nunca a pasta `grao` com os seus dados.

## Backup

- **Exportar:** Configurações › Backup › Exportar backup. Gera um arquivo `.grao` com todos os seus dados.
  Guarde num lugar seguro (pendrive, nuvem).
- **Importar:** Configurações › Backup › Importar backup. Antes de substituir, o Grão guarda uma cópia dos
  dados atuais (`backups/pre-importacao-*.db`; ficam as 7 mais recentes). Um backup de uma versão anterior do
  Grão é atualizado ao importar; um backup feito numa versão mais nova é recusado (atualize o app para
  abri-lo). O backup leva também as pessoas, os limites do orçamento, as metas e os rendimentos lançados; um backup
  de antes deles importa sem nada disso, e um backup feito com eles é recusado por um Grão mais antigo (versão mais
  nova). Do backup só entram os dados: eles são copiados para um banco novo, com as regras desta versão; um
  backup com dados que essas regras não aceitam é recusado inteiro, sem mudar nada.
- **Cópias automáticas:** uma por dia, na pasta `backups` ao lado do `grao.db`: feita ao abrir o app, conferida
  de hora em hora com ele aberto e ao sair, se a do dia estiver faltando. O Grão mantém as 7 mais recentes.
- **Antes da IA:** se uma IA altera os dados, uma cópia de antes da primeira alteração do dia
  (`backups/antes-ia-*.db`; ficam as 7 mais recentes). Aparece na mesma lista, marcada.
- **Planilha:** Configurações › Backup › Exportar CSV gera os lançamentos para abrir no Excel (separador `;`,
  vírgula decimal, datas dd/mm/aaaa, despesas com sinal de menos). Colunas, nesta ordem: `data`, `tipo`,
  `situacao`, `descricao`, `categoria`, `conta`, `conta_destino`, `valor`, `etiquetas`, `observacao` e, desde a
  versão com cartões, no fim:
  - `cartao`: o cartão da compra ou do estorno, ou o cartão que recebe o pagamento da fatura (a conta que paga
    fica em `conta`);
  - `fatura`: o mês (mm/aaaa) da fatura do lançamento;
  - `parcela`: a parcela, como `2 de 3` (escrito assim para o Excel não ler como data);
  - `total_parcelas_restantes`: a soma das parcelas da compra que ainda existem (parcelas apagadas não
    entram);
  - `fatura_movida`: `sim` quando a compra foi mudada de fatura à mão;
  - `conta_fixa`: o nome da conta fixa que gerou o lançamento;
  - `pessoa` (desde a versão com pessoas): de quem é o lançamento, ou de quem é o pagamento recebido.

**Levar para outro computador.** Os dados não viajam com o programa (nem com o portátil): cada computador tem a
sua pasta de dados. Exporte um backup no computador de origem, leve o `.grao` (pendrive, nuvem, e-mail) e, no
outro computador, use **Importar backup**. Os dados que estavam ali são guardados numa cópia antes de serem
substituídos.

## Quem vem do 0.2

A 0.3.0 é o mesmo Grão da 0.2 (mesmas telas, mesmos dados, mesmos backups) com a casca trocada: saiu o
Electron, entrou o Tauri 2, e a parte que grava os dados foi reescrita em Rust. O programa ficou bem menor
(medido no Windows):

| | 0.2.0 | 0.3.0 |
| --- | --- | --- |
| Instalador | 130,2 MB | 24,4 MB |
| Portátil | 120,4 MB | 30,4 MB |
| Pasta instalada | 334,3 MB | cerca de 30,5 MB (o `grao.exe` e o desinstalador) |

Dos 30,4 MB do executável, 21,5 MB são as artes em PNG, que vão dentro dele. A pasta de dados não muda de
tamanho: é o mesmo banco.

No Windows, o 0.2 e o 0.3 são dois programas diferentes: o instalador do 0.3 não remove nem atualiza o 0.2. Os
dois usam a mesma pasta de dados. Para trocar:

1. Feche o Grão 0.2.
2. Desinstale o 0.2 pelo Windows (Configurações › Aplicativos › Grão › Desinstalar). A pasta de dados fica:
   desinstalar não apaga os seus dados.
3. Instale o 0.3 e abra. Os seus dados aparecem como estavam, sem pergunta e sem passo de migração.

Desinstale o 0.2 **antes** de instalar o 0.3: os dois criam atalhos com o mesmo nome ("Grão"), e desinstalar o
0.2 depois apagaria os atalhos que o 0.3 acabou de criar (o app continua instalado; basta reinstalar o 0.3 para
refazê-los).

**Não use os dois ao mesmo tempo.** Cada versão só impede uma segunda cópia dela mesma; um 0.2 e um 0.3 abertos
juntos gravariam no mesmo banco sem saber um do outro. O mesmo vale para o portátil do 0.2.

Backups `.grao` feitos no 0.1 ou no 0.2 importam no 0.3, e um backup feito no 0.3 importa no 0.2.

**Voltar para o 0.2** depois de usar o 0.3 funciona com a mesma pasta de dados: o banco continua na mesma versão
(`user_version` 2, o mesmo esquema), o 0.3 não cria preferência nova e, ao fechar, grava tudo no `grao.db` e
apaga o `grao.db-wal`. **Feche o 0.3 antes** de abrir o 0.2.

**Diferenças que dá para notar:**

- No Windows a barra de título agora é a do sistema, pintada com a cor do fundo do Grão no Windows 11. No
  Windows 10 (e no Linux) ela fica com a cor do sistema.
- O menu lateral abre aberto na primeira vez (a preferência de aberto/fechado do 0.2 não vem junto).
- No Linux, um erro ao abrir o app só vai para o `grao.log` (a caixa de aviso com a frase em português é só do
  Windows).
- Ao importar, um arquivo escolhido cujo nome termina em ponto ou espaço é recusado como ilegível; ao exportar
  a planilha, uma pasta de destino cujo nome termina em ponto ou espaço é recusada. O diálogo do Windows não
  produz esses nomes.

## Quando algo dá errado

**"Há dados que o Grão não consegue ler".** Se o `grao.db` foi mexido fora do app e ficou com um valor que o
Grão não consegue representar (por exemplo, um valor em centavos que não é inteiro, ou bytes soltos numa
descrição), o Grão não abre os dados: mostra a tela de recuperação dizendo a tabela e as linhas. O arquivo não é
apagado nem mudado. Dali dá para restaurar uma cópia mais antiga (as cópias feitas depois que o valor entrou têm
o mesmo valor e são recusadas com uma frase que diz isso), importar um backup ou começar do zero (o arquivo
atual fica guardado na pasta dos dados como `anterior-….db`). O 0.2 abria esses arquivos e mostrava o valor
estranho; o 0.3 recusa em vez de adivinhar.

**Banco estragado.** Se o `grao.db` não abre, o Grão mostra a mesma tela de recuperação, com as cópias
automáticas guardadas para escolher.

**Restos do Electron (Windows, quem veio do 0.2).** O 0.2 guardava na pasta de dados também a memória do
Chromium que vinha com ele. O 0.3 não usa nada disso e não apaga nada. Com o Grão fechado, estas pastas e
arquivos podem ser apagados: `Cache`, `Code Cache`, `GPUCache`, `DawnCache`, `DawnGraphiteCache`,
`DawnWebGPUCache`, `Local Storage`, `Session Storage`, `Shared Dictionary`, `blob_storage`, `Network`,
`Crashpad`, `Local State`, `Preferences`, `SharedStorage` e `Network Persistent State` (nem todos existem em
todo computador). Não apague `grao.db`, `grao.db-wal`, `grao.db-shm`, `backups/` nem os
`anterior-…`/`corrompido-…`.

## Para quem desenvolve

### Requisitos

- **Node 24** (ou mais novo) e npm.
- **Rust estável** (pelo [rustup](https://rustup.rs)). Não precisa estar no PATH: os scripts do projeto
  procuram o `cargo` em `%USERPROFILE%\.cargo\bin` (ou `~/.cargo/bin`, ou em `CARGO_HOME`).
- Por sistema (o que a [página de pré-requisitos do Tauri 2](https://v2.tauri.app/start/prerequisites/) pede):
  - **Windows:** Build Tools para Visual Studio com a carga "Desenvolvimento para desktop com C++" (MSVC e o
    Windows SDK) e o WebView2 Runtime (já vem no Windows 11). O `npm run dist` usa o 7-Zip para conferir o
    conteúdo do instalador.
  - **Linux (Debian/Ubuntu):** `libwebkit2gtk-4.1-dev`, `build-essential`, `curl`, `wget`, `file`,
    `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev` e `librsvg2-dev`; para o `npm run dist`, também
    `squashfs-tools` (o `unsquashfs` abre o AppImage para a conferência dos bytes).
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`). O código próprio do macOS nunca foi
    compilado.

Na primeira compilação o `cargo` baixa as bibliotecas do Rust, e no primeiro `npm run dist` o Tauri baixa as
ferramentas de empacotamento (o NSIS no Windows, o linuxdeploy no Linux). É rede só na hora de construir.

### Comandos

```bash
npm install
npm run dev
```

| Comando | O que faz |
| --- | --- |
| `npm run dev` | abre o app em desenvolvimento (Vite + Tauri, com recarga) |
| `npm test` | testes do TypeScript: regras, telas, ponte, repositório e scripts ([`tests/LEIAME.md`](tests/LEIAME.md)) |
| `npm run test:rust` | testes do Rust: unidade, conformidade, banco e desempenho |
| `npm run typecheck` | confere os tipos |
| `npm run build` | compila o app de release em `src-tauri/target/release/`, sem pacote |
| `npm run smoke` | a fumaça: compila em depuração e roda o app de ponta a ponta com a janela escondida, numa pasta de dados descartável (só conferida no Windows) |
| `npm run dist` | constrói os pacotes do sistema e copia para `dist/`: no Windows o instalador (e o `.sig` dele) e o portátil, no Linux o AppImage (e o `.sig`; o `.deb` só com `GRAO_DIST_DEB=1`). Precisa da chave do atualizador (veja "Lançar uma versão") |
| `npm run diferencial -- --seed 1 --n 200` | o teste diferencial contra o TypeScript do 0.2 ([`tools/diferencial`](tools/diferencial/README.md)) |
| `npm run capturas` | refaz as imagens de `docs/imagens/` com dados fictícios, sem janela ([`tools/capturas`](tools/capturas/LEIAME.md)) |
| `npm run cargo -- …` / `npm run tauri -- …` | `cargo` e `tauri` com o Rust no PATH |

O `npm run dist` refaz os ícones (a partir de `assets/art/logo/app-icon.png`), compila o app de release e,
antes de copiar, confere os bytes do executável, de cada pacote e do que vai dentro deles: nenhum pode ter o
caminho da pasta do usuário de quem construiu nem os ganchos de teste que só existem em depuração. Sem a
ferramenta que extrai os pacotes (7-Zip, `dpkg-deb`, `unsquashfs`), ele para com erro; `GRAO_DIST_SEM_EXTRAIR=1`
segue sem conferir o conteúdo comprimido, com um aviso.

As versões publicadas saem do GitHub Actions: `.github/workflows/ci.yml` roda os testes no Windows e no Linux
a cada push e pull request; `.github/workflows/release.yml`, a partir de uma tag `v*` igual à versão do
`package.json`, constrói os pacotes nos dois sistemas e cria um rascunho de release com eles, os `.sig`, o
`latest.json`, o `SHA256SUMS.txt` e as notas de `docs/notas/`.

### Lançar uma versão

A atualização automática depende de um par de chaves (minisign, o formato do atualizador do Tauri). A chave
**pública** está no `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) e vai dentro de cada app; a
**privada** fica fora do repositório e assina o instalador e o AppImage de cada versão. O app só instala o que foi
assinado por ela.

1. **Uma vez:** a chave privada (o conteúdo do arquivo gerado por `npm run tauri -- signer generate`) no secret
   `TAURI_SIGNING_PRIVATE_KEY` do repositório (Settings › Secrets and variables › Actions). A chave do Grão não
   tem senha (o workflow passa `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` vazio). Sem o secret, o workflow para logo no
   começo, com uma mensagem que diz isso.
2. A versão nova no `package.json`, no `src-tauri/tauri.conf.json` e no `src-tauri/Cargo.toml`, as notas em
   `docs/notas/v<versão>.md` e o `CHANGELOG.md`; commit no `main`.
3. A tag: `git tag v<versão>` e `git push origin v<versão>`. O workflow `Release` constrói, assina, confere cada
   assinatura contra a chave pública (um secret trocado para ali), gera o `latest.json` e cria o **rascunho** do
   release. Enquanto é rascunho, nenhum app vê a versão nova.
4. Conferir o rascunho e publicar: `gh release edit v<versão> --draft=false --latest`. A partir daí o
   `releases/latest/download/latest.json` aponta para ela, e os apps instalados a acham na próxima procura (ao
   abrir, ou em até 6 horas).

**Não perca a chave privada.** Sem ela não dá para assinar uma versão que os apps já instalados aceitem: eles
deixam de se atualizar, e cada pessoa teria de instalar à mão uma versão com uma chave nova. Guarde uma cópia
fora deste computador. Se ela vazar, quem a tiver pode assinar um instalador que os apps aceitam (mas ainda
precisaria publicá-lo no release do GitHub do Grão): troque o par de chaves numa versão nova e avise que ela
precisa ser instalada à mão.

Para o `npm run dist` local, a chave vai pela variável de ambiente (o caminho do arquivo ou o conteúdo), só no
processo do build:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\caminho\da\chave.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npm run dist
```

**Pasta de dados alternativa.** Para testar sem mexer nos seus dados, rode o `npm run dev` com a variável de
ambiente `GRAO_USER_DATA` apontando para outra pasta. Ela só vale no build de depuração (`npm run dev`, a
fumaça): o app de release, o instalado e o portátil sempre usam a pasta de dados de verdade e ignoram a
variável. No PowerShell:

```powershell
$env:GRAO_USER_DATA = "C:\temp\grao-teste"
npm run dev
```

### O que é conferido por teste e o que não é

O mapa de todos os testes (onde cada tipo fica, o que prova, como rodar e o que só uma pessoa olhando a tela
confere) está em [`tests/LEIAME.md`](tests/LEIAME.md). Em resumo:

- **Conformidade com o 0.2.** Antes de o código TypeScript do 0.2 sair, as respostas dele foram gravadas em
  `conformance/`: vetores das regras puras, 141 roteiros com 2 482 chamadas de canal (com o retrato das tabelas
  depois de cada mudança), 6 fluxos de backup e recuperação e 149 arquivos `.grao` de verdade (24 que importam
  e 125 que têm de ser recusados, com o motivo). O `npm run test:rust` refaz tudo isso no Rust e exige o mesmo
  resultado, a mesma frase de erro e as mesmas linhas no banco; as planilhas CSV são comparadas byte a byte.
- **O teste diferencial** (`npm run diferencial`) gera casos novos a cada semente contra o TypeScript antigo.
- **A fumaça** (`npm run smoke`) abre o app de verdade com a janela escondida e uma pasta de dados descartável e
  passa pela tela, do cadastro ao backup importado de volta. Roda no Windows; no Linux ainda não.

As decisões da troca para o Tauri (diferenças de propósito, riscos conhecidos, em que se apoia "igual ao 0.2")
estão em [`docs/decisoes-0.3.md`](docs/decisoes-0.3.md); a conferência à mão, em
[`docs/conferencia-manual.md`](docs/conferencia-manual.md).

### Fixtures congeladas

As fixtures em `conformance/` estão congeladas: o TypeScript que as gerava saiu junto com o Electron (o gerador
ficou em `conformance/generator/` só como documentação). Se um teste de conformidade falha, o erro está no
Rust, não na fixture. A única exceção é mudar o produto de propósito; aí a fixture é editada à mão, com uma nota
em `conformance/README.md` dizendo o que mudou, por quê e em que commit.

## Contribuir

Issues são bem-vindas: um problema, uma dúvida, uma ideia. Se for relatar um erro, diga o sistema e a versão e
mande o `grao.log` (ele não tem dados financeiros). Para mandar código, rode antes `npm run typecheck`,
`npm test` e `npm run test:rust` (e o `npm run smoke`, no Windows). Um teste de conformidade que falha quer dizer
um erro no Rust, a não ser que o produto esteja mudando de propósito (veja "Fixtures congeladas").

## Licença

O código é [MIT](LICENSE), © 2026 coopas. As ilustrações de `assets/art/` (o Nino, as categorias, as contas, as
metas, as telas vazias e o ícone) foram geradas com uma ferramenta de geração de imagens, a partir de
descrições escritas para o Grão; elas são do projeto e vão dentro do app, mas pergunte antes de reutilizá-las
fora dele.
