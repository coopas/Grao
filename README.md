# Grão

Finanças pessoais no seu computador: contas, lançamentos, cartões de crédito com faturas e
parcelas, contas fixas, calendário do mês, resumo do mês e backup. Tudo fica salvo localmente; o
app não usa a internet.

A versão 0.3.0 é o mesmo Grão da 0.2 (mesmas telas, mesmos dados, mesmos backups) com a casca
trocada: saiu o Electron, entrou o [Tauri 2](https://v2.tauri.app). A tela continua em React; a
parte que grava os dados foi reescrita em Rust. O resultado é um programa bem menor (veja
"Tamanhos" abaixo).

**Sistemas:** a 0.3.0 foi construída e testada só no Windows. O macOS e o Linux estão configurados
(`.dmg` e AppImage), mas nunca foram construídos nem testados: o código próprio do macOS nem chegou a
ser compilado.

## Requisitos para desenvolver

- **Node 24** (ou mais novo) e npm.
- **Rust estável** (pelo [rustup](https://rustup.rs)). Não precisa estar no PATH: os scripts do
  projeto procuram o `cargo` em `%USERPROFILE%\.cargo\bin` (ou `~/.cargo/bin`).
- Por sistema (o que a [página de pré-requisitos do Tauri 2](https://v2.tauri.app/start/prerequisites/)
  pede):
  - **Windows:** Build Tools para Visual Studio com a carga "Desenvolvimento para desktop com C++"
    (MSVC e o Windows SDK) e o WebView2 Runtime (já vem no Windows 11).
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`).
  - **Linux:** `webkit2gtk-4.1` e as bibliotecas que a página lista para a sua distribuição (no
    Debian/Ubuntu: `libwebkit2gtk-4.1-dev`, `build-essential`, `curl`, `wget`, `file`,
    `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`).

Na primeira compilação o `cargo` baixa as bibliotecas do Rust, e no primeiro `npm run dist` o
Tauri baixa o NSIS (o gerador do instalador). É rede só na hora de construir: o app não usa a
internet.

## Comandos

```bash
npm install
npm run dev
```

| Comando | O que faz |
| --- | --- |
| `npm run dev` | abre o app em desenvolvimento (Vite + Tauri, com recarga) |
| `npm test` | testes do TypeScript (tela, ponte, regras de `src/core` e `src/shared`) |
| `npm run test:rust` | testes do Rust, inclusive a conformidade (veja abaixo) |
| `npm run typecheck` | confere os tipos |
| `npm run build` | compila o app de release em `src-tauri/target/release/grao.exe`, sem instalador |
| `npm run smoke` | a fumaça: compila em depuração e roda o app de ponta a ponta com a janela escondida, numa pasta de dados descartável |
| `npm run dist` | gera o instalador e o portátil em `dist/` (Windows) |
| `npm run cargo -- …` / `npm run tauri -- …` | `cargo` e `tauri` com o Rust no PATH |

## Gerar o instalador e o executável portátil (Windows)

```bash
npm install
npm run dist
```

O `npm run dist` refaz os ícones (`npm run icons`, a partir de `assets/art/logo/app-icon.png`),
compila o app de release, gera o instalador NSIS e copia os dois arquivos para `dist/`, com o tamanho
de cada um:

- `Grao-<versão>-instalador.exe` (por exemplo `Grao-0.3.0-instalador.exe`): instala o Grão só para o
  seu usuário (não pede senha de administrador), em português, com atalho na área de trabalho e no menu
  Iniciar (o da área de trabalho é uma caixa marcada na última tela). Instala em
  `%LOCALAPPDATA%\Grão`. O Grão precisa do WebView2 Runtime, que já vem no Windows 11; no Windows 10
  ele pode faltar, e aí o instalador baixa e instala o WebView2 da Microsoft. Sem internet nesse caso,
  o instalador para antes de copiar o Grão, com a mensagem "Falha ao instalar WebView2! O programa
  não pode executar sem ele." (rode de novo com internet).
- `Grao-<versão>-portatil.exe`: abre sem instalar. É um arquivo só, com a tela e as artes dentro.
  Precisa do WebView2 Runtime já instalado (vem no Windows 11; no Windows 10 pode faltar, e aí o
  Grão não abre: ele foi feito para avisar isso numa caixa em português, mas essa caixa ainda não foi
  vista numa máquina sem WebView2). O que vai com ele é só o programa: os dados continuam
  gravados em cada computador, na pasta de dados (veja abaixo). Para levar os seus dados, use um
  backup `.grao`.

### Tamanhos

Medidos nesta máquina, 0.2.0 (Electron) e 0.3.0 (Tauri):

| | 0.2.0 | 0.3.0 |
| --- | --- | --- |
| Instalador | 130,2 MB | 24,4 MB |
| Portátil | 120,4 MB | 30,4 MB |
| Pasta instalada | 334,3 MB | cerca de 30,5 MB (o `grao.exe` e o desinstalador) |

Dos 30,4 MB do executável, 21,5 MB são as artes em PNG, que vão dentro dele; o programa em si é o
resto. A pasta de dados não muda de tamanho: é o mesmo banco.

### Aviso do Windows na primeira vez

O Grão não é assinado digitalmente (assinatura custa um certificado pago). Por isso, na primeira
vez que abrir o instalador ou o portátil, o Windows pode mostrar "O Windows protegeu o
computador" (SmartScreen). Clique em **Mais informações** e depois em **Executar assim mesmo**.

## Quem vem do 0.2

O 0.2 (Electron) e o 0.3 (Tauri) são, para o Windows, dois programas diferentes: o instalador do
0.3 não remove nem atualiza o 0.2. Os dois usam a mesma pasta de dados. Para trocar:

1. Feche o Grão 0.2.
2. Desinstale o 0.2 pelo Windows (Configurações › Aplicativos › Grão › Desinstalar). A pasta de
   dados fica: desinstalar não apaga os seus dados (o desinstalador do 0.2 só apaga os dados do app
   quando é chamado com `--delete-app-data`, e a entrada de desinstalar do Windows não passa isso).
3. Instale o 0.3 e abra. Os seus dados aparecem como estavam, sem pergunta e sem passo de
   migração.

Desinstale o 0.2 **antes** de instalar o 0.3: os dois criam atalhos com o mesmo nome ("Grão"), e
desinstalar o 0.2 depois apagaria os atalhos que o 0.3 acabou de criar (o app continua instalado;
basta reinstalar o 0.3 para refazê-los).

**Não use os dois ao mesmo tempo.** Cada versão só impede uma segunda cópia dela mesma; um 0.2 e um
0.3 abertos juntos gravariam no mesmo banco sem saber um do outro. Feche o 0.2 antes de abrir o 0.3.
O mesmo vale para o portátil do 0.2.

Backups `.grao` feitos no 0.1 ou no 0.2 importam no 0.3 (Configurações › Backup › Importar
backup), e um backup feito no 0.3 importa no 0.2.

**Voltar para o 0.2** depois de usar o 0.3 funciona com a mesma pasta de dados: o banco continua na
mesma versão (`user_version` 2, o mesmo esquema), o 0.3 não cria preferência nova e, ao fechar, grava
tudo no `grao.db` e apaga o `grao.db-wal`. **Feche o 0.3 antes** de abrir o 0.2.

### Diferenças que dá para notar

- No Windows a barra de título agora é a do sistema, pintada com a cor do fundo do Grão no Windows
  11. No Windows 10 ela fica com a cor do sistema.
- No macOS, fechar a última janela encerra o app.
- O menu lateral abre aberto na primeira vez (a preferência de aberto/fechado do 0.2 não vem junto).
- No macOS e no Linux, um erro ao abrir o app só vai para o log (a caixa de aviso com a frase em
  português é só do Windows).
- Ao importar, um arquivo escolhido cujo nome termina em ponto ou espaço é recusado como ilegível;
  ao exportar a planilha, uma pasta de destino cujo nome termina em ponto ou espaço é recusada. O
  diálogo do Windows não produz esses nomes.

## Onde ficam os dados

Os dados ficam no arquivo `grao.db`, na pasta de dados do Grão. É **a mesma pasta** do 0.1 e do 0.2:

| Sistema | Pasta |
| --- | --- |
| Windows | `C:\Users\<seu usuário>\AppData\Roaming\grao\` (`%APPDATA%\grao`) |
| macOS | `~/Library/Application Support/grao/` |
| Linux | `$XDG_CONFIG_HOME/grao/` (normalmente `~/.config/grao/`) |

Essa pasta é a mesma para o app instalado, para o portátil e para o `npm run dev`. Para abri-la
pelo app: **Configurações › Backup › Abrir a pasta**. Dentro dela: `grao.db` (com `grao.db-wal` e
`grao.db-shm` enquanto o app está aberto), a pasta `backups/` e, se algum dia o Grão precisou
recuperar o banco, arquivos `anterior-….db` e `corrompido-….db`. Nada disso deve ser apagado à mão.

O arquivo `grao.log` (e o anterior, `grao.log.1`) é o diário de erros do app: data, hora e o que deu
errado, sem nenhum dado financeiro, nome ou descrição; um caminho de arquivo aparece só pelo nome do arquivo
(ou como `<dados>\…` dentro da pasta dos dados), nunca com a sua pasta de usuário. Ele
pode ser apagado a qualquer hora. Se for relatar um problema, mande-o junto.

Desinstalar o Grão não apaga essa pasta. O desinstalador do 0.3 tem uma caixa "Remover dados do
programa": ela apaga só `%APPDATA%\app.grao.desktop` e `%LOCALAPPDATA%\app.grao.desktop` (a memória
do WebView2), nunca a pasta `grao` com os seus dados.

**Restos do Electron.** O 0.2 guardava na pasta de dados também a memória do Chromium que vinha com
ele. O 0.3 não usa nada disso e não apaga nada. Com o Grão fechado, estas pastas e arquivos podem ser
apagados: `Cache`, `Code Cache`, `GPUCache`, `DawnCache`, `DawnGraphiteCache`, `DawnWebGPUCache`,
`Local Storage`, `Session Storage`, `Shared Dictionary`, `blob_storage`, `Network`, `Crashpad`,
`Local State`, `Preferences`, `SharedStorage` e `Network Persistent State` (nem todos existem em todo
computador). Não apague `grao.db`, `grao.db-wal`, `grao.db-shm`, `backups/` nem os
`anterior-…`/`corrompido-…`.

## Backup

- **Exportar:** Configurações › Backup › Exportar backup. Gera um arquivo `.grao` com todos os
  seus dados. Guarde num lugar seguro (pendrive, nuvem).
- **Importar:** Configurações › Backup › Importar backup. Antes de substituir, o Grão guarda uma
  cópia dos dados atuais (`backups/pre-importacao-*.db`; ficam as 7 mais recentes). Um backup da
  versão anterior do Grão é atualizado ao importar; um backup feito numa versão mais nova é recusado
  (atualize o app para abri-lo). Do backup só entram os dados: eles são copiados para um banco novo, com as regras desta versão; um
  backup com dados que essas regras não aceitam é recusado inteiro, sem mudar nada.
- **Cópias automáticas:** uma por dia, na pasta `backups` ao lado do `grao.db`: feita ao abrir o
  app, conferida de hora em hora com ele aberto e ao sair, se a do dia estiver faltando. O Grão mantém
  as 7 mais recentes.
- **Planilha:** Configurações › Backup › Exportar CSV gera os lançamentos para abrir no Excel
  (separador `;`, vírgula decimal, datas dd/mm/aaaa, despesas com sinal de menos). Colunas, nesta
  ordem: `data`, `tipo`, `situacao`, `descricao`, `categoria`, `conta`, `conta_destino`, `valor`,
  `etiquetas`, `observacao` e, desde a versão com cartões, no fim:
  - `cartao`: o cartão da compra ou do estorno, ou o cartão que recebe o pagamento da fatura (a conta
    que paga fica em `conta`);
  - `fatura`: o mês (mm/aaaa) da fatura do lançamento;
  - `parcela`: a parcela, como `2 de 3` (escrito assim para o Excel não ler como data);
  - `total_parcelas_restantes`: a soma das parcelas da compra que ainda existem (parcelas apagadas não
    entram);
  - `fatura_movida`: `sim` quando a compra foi mudada de fatura à mão;
  - `conta_fixa`: o nome da conta fixa que gerou o lançamento.

### Levar para outro computador

Os dados não viajam com o programa (nem com o portátil): cada computador tem a sua pasta de dados.
O que você leva é um arquivo de backup:

1. No computador de origem: Configurações › Backup › **Exportar backup** (gera um `.grao`).
2. Leve o `.grao` (pendrive, nuvem, e-mail).
3. No outro computador, abra o Grão (instalado ou portátil): Configurações › Backup ›
   **Importar backup** e escolha o arquivo. Os dados que estavam ali são guardados numa cópia
   antes de serem substituídos.

### "Há dados que o Grão não consegue ler"

Se o `grao.db` foi mexido fora do app e ficou com um valor que o Grão não consegue representar (por
exemplo, um valor em centavos que não é inteiro, ou bytes soltos numa descrição), o Grão não abre os
dados: mostra a tela de recuperação dizendo a tabela e as linhas. O arquivo não é apagado nem mudado.
Dali dá para restaurar uma cópia mais antiga (as cópias feitas depois que o valor entrou têm o mesmo
valor e são recusadas com uma frase que diz isso), importar um backup ou começar do zero (o arquivo
atual fica guardado na pasta dos dados como `anterior-….db`). O 0.2 abria esses arquivos e mostrava o
valor estranho; o 0.3 recusa em vez de adivinhar.

## O que os testes garantem (e o que não)

As decisões da troca para o Tauri (diferenças de propósito, riscos conhecidos, em que se apoia "igual ao 0.2")
estão em [`docs/decisoes-0.3.md`](docs/decisoes-0.3.md); a conferência à mão, em
[`docs/conferencia-manual.md`](docs/conferencia-manual.md). Depois de mexer na camada de dados, rode também o
teste diferencial contra o 0.2 ([`tools/diferencial`](tools/diferencial/README.md)).

- **Conformidade com o 0.2.** Antes de o código TypeScript do 0.2 sair, as respostas dele foram
  gravadas em `conformance/`: vetores das regras puras, 141 roteiros com 2 482 chamadas de canal (com
  o retrato das tabelas depois de cada mudança), 6 fluxos de backup e recuperação e 149 arquivos
  `.grao` de verdade (24 que importam e 125 que têm de ser recusados, com o motivo). O `npm run
  test:rust` refaz tudo isso no Rust e exige o mesmo resultado, a mesma frase de erro e as mesmas
  linhas no banco; as planilhas CSV são comparadas byte a byte.
- **A fumaça** (`npm run smoke`) abre o app de verdade (build de depuração) com a janela escondida e
  uma pasta de dados descartável, e passa pela tela: conta, cartão, compra parcelada, conta fixa,
  fatura, exportar, apagar, importar o backup e conferir que tudo voltou.
- **Não é conferido por teste automático** (precisa de alguém olhando a tela): as cores da barra de
  título, os diálogos de salvar e abrir do sistema, o "Abrir a pasta", a segunda abertura do app
  trazendo a primeira janela para a frente, as caixas de erro da abertura (inclusive a de WebView2
  faltando), a virada do dia com o app aberto e a cópia automática de hora em hora; arrastar um
  arquivo para a janela, Ctrl+clique e clique do meio não fazem nada (nada abre no navegador); a
  janela inicial aparece só depois de a página carregar (sem clarão branco), centralizada, com
  1280×820 e no mínimo 1040×680; e fechar o app pelo desligamento ou pela saída do Windows (se a
  cópia da saída é feita; os dados ficam seguros de um jeito ou de outro). Também não foram
  conferidos o instalador e o portátil abertos de verdade, nem nada no macOS e no Linux.

### Fixtures congeladas

As fixtures em `conformance/` estão congeladas: o TypeScript que as gerava saiu junto com o Electron
(o gerador ficou em `conformance/generator/` só como documentação). Para quem mexe no código: se um
teste de conformidade falha, o erro está no Rust, não na fixture. A única exceção é mudar o produto
de propósito; aí a fixture é editada à mão, com uma nota em `conformance/README.md` dizendo o que
mudou, por quê e em que commit.

## Pasta de dados alternativa (desenvolvimento)

Para testar sem mexer nos seus dados, rode o `npm run dev` com a variável de ambiente
`GRAO_USER_DATA` apontando para outra pasta. Ela só vale no build de depuração (`npm run dev`, a
fumaça): o app de release, o instalado e o portátil sempre usam a pasta de dados de verdade e
ignoram a variável. No PowerShell:

```powershell
$env:GRAO_USER_DATA = "C:\temp\grao-teste"
npm run dev
```
