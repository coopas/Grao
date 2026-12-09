# Decisões do 0.3 (Tauri) que quem mexe no código precisa saber

Este arquivo guarda o que foi decidido na troca do Electron pelo Tauri e não está escrito nos testes: onde o
0.3 faz diferente do 0.2 de propósito, o que ficou igual mesmo parecendo estranho, os riscos conhecidos e em
que se apoia a frase "igual ao 0.2". A regra geral está em `conformance/README.md`: quando o Rust e uma fixture
discordam, o Rust está errado. Uma diferença só é aceita se estiver aqui.

## 1. Linhas que os tipos não guardam

Um arquivo de dados mexido à mão pode ter valores que nenhum caminho do app grava: um valor em centavos
quebrado, bytes soltos numa descrição, um texto num id.

**Colunas presas por CHECK.** São os tipos em lista (`type`, `kind`, `status`, `unit`), as datas (`date(x) IS
x`), os `typeof(...) = 'integer'` (`limit_cents`, `closing_day`, `due_day`, `every`, as parcelas, os valores
das contas fixas) e os 0/1 (`auto`, `paused`, `invoice_moved`, `cards.archived`). Um valor fora delas reprova o
`PRAGMA integrity_check` da abertura e o arquivo vai para a recuperação. Nessas colunas o Rust pode falhar
fechado (`Internal`, a frase genérica) sem nunca chegar a isso.

**Colunas sem CHECK de tipo.** São os nomes, as descrições e observações, os saldos iniciais, `amount_cents`
dos lançamentos (o CHECK é só `> 0`), as datas dos lançamentos, as chaves estrangeiras, as artes, os
`archived` de contas e categorias e `settings.value`. Elas são lidas "como o JavaScript leria"
(`repo::JsValue`, `db::read`):
- texto que não é UTF-8 vira U+FFFD;
- um REAL sem parte quebrada é o mesmo número;
- `archived` é "é o número 1";
- os contadores `interno.*` são lidos como o `Number(...)` do JS, inclusive um blob;
- uma preferência da tela (`settings.get`) que não é texto vale "não gravada" (`null`), e a tela usa o padrão
  dela. O 0.2 entregava o `Uint8Array` de um blob à tela, onde quebraria: é uma diferença declarada.

Onde o tipo compartilhado não consegue guardar o valor (um blob num nome, um centavo quebrado, um texto numa
chave), a leitura falha fechada. Isso vale **só** para a lista ou a linha que tem o valor. Nunca se espalha
para a geração das contas fixas nem para as mudanças de outras linhas.

**Conferência de tipos na abertura (novo no 0.3).** O 0.2 abria esses arquivos e mostrava o valor estranho. O
0.3 confere o banco na abertura, depois do `integrity_check` e da forma (`db::audit`: um comando por tabela,
milissegundos com 20 mil lançamentos). Com algum valor que um caminho de leitura recusaria, o banco não abre: a
tela de recuperação mostra o motivo `dados-ilegiveis`, com a tabela e até cinco linhas.
- As cópias feitas depois que o valor entrou têm o mesmo valor. Restaurar uma delas é recusado antes de mexer
  em qualquer coisa, com uma frase que diz isso.
- Importar um backup com esses valores também é recusado.
- "Começar do zero" vale mesmo com cópias na lista. O arquivo atual fica guardado como `anterior-….db`.

A conferência marca o que algum canal de leitura, a planilha ou a geração recusaria. Além disso, ela põe dois
tetos que marcam também o que sairia errado sem erro:
- inteiros só dentro de ±(2^53−1), o limite da importação: acima disso a tela recebe o número arredondado;
- centavos que entram em somas (saldo inicial, valor do lançamento, valor da conta fixa) só até `MAX_CENTS`, os
  limites de `backup::columns::COLUMN_SPEC`. Perto de 2^53, a soma de dois valores já sai errada na tela, e cerca
  de 1 024 valores de 2^53−1 passam do `i64` somados.

O teste `a_conferencia_marca_exatamente_o_que_algum_canal_recusa` prova a regra (canal que falha, ou valor além
dos tetos) com 4 834 valores de sonda gravados em cada coluna de cada linha de um banco semeado. As sondas
incluem `i64::MAX`, `i64::MIN`, ±2^53, ±(2^53−1) e `MAX_CENTS` ±1. Com os centavos até `MAX_CENTS`, uma soma só
passaria do `i64` com cerca de 92 milhões de linhas no teto. Se um dia passar, o build de release tem
`overflow-checks` ligado: a conta entra em pânico, o `Api::call` o pega e a tela mostra "Algo deu errado", nunca
um total errado.

## 2. Inteiros a partir de 2^53

O `node:sqlite` lança `ERR_OUT_OF_RANGE` ao ler um inteiro fora de ±(2^53−1).
- **Leituras do banco em uso:** o Rust não lança ao ler; quem barra esses valores é a conferência de tipos da
  abertura (seção 1), com o mesmo limite da importação. Um arquivo com um inteiro desses vai para a
  recuperação, e nenhum caminho do app grava esses valores.
- **Importação de um backup:** aqui vale o limite do JS. Um valor fora dele em qualquer coluna é recusado como
  `dados-ilegiveis` (fixtures `named/inteiro-*`, `named/id-2a53`, `named/rowid-*`).

## 3. Comportamentos do 0.2 mantidos de propósito

- **Desfazer carimba a hora do desfazer.** Restaurar um lançamento ou uma conta fixa grava `created_at` e
  `updated_at` com a hora do desfazer, não os de antes da exclusão (o tipo `Transaction` não leva esses campos).
  Fixture `carimbos-de-hora`.
- **Desarquivar recusado ainda gera.** Um `accounts.update` que desarquiva e é recusado por outro campo já rodou
  o preparo do desarquivar: o cursor das contas fixas bloqueadas anda. O contrato "desarquivar recusado não
  cobra" continua valendo.
- **`changeAmount` numa conta fixa de cursor estragado** aceita uma data anterior às cobranças já feitas, como o
  TS fazia.
- **`fromTransaction` numa transferência para conta arquivada** responde "Pagamento de fatura não se repete
  sozinho…", uma frase que não descreve o caso. Está gravada assim.
- **`9999-12`.** Com "hoje" em dezembro de 9999, o laço de meses do TS não termina (`addMonthsToKey('10000-0', 1)`
  dá `'1000-01'`). O Rust para. É uma diferença declarada e impossível na prática.

## 4. Caminhos e renomeação

- **Componente que termina em ponto ou espaço.** O Windows tira o ponto ou o espaço do fim de um nome, e o
  arquivo lido ou gravado seria outro. Num caminho vindo de fora, o 0.3 faz como o Node onde dá para provar em
  arquivo de verdade; senão, recusa:
  - um arquivo escolhido para importar com nome assim é `ilegivel` (o TS importaria o irmão sem o ponto, se
    existisse);
  - exportar a planilha ou o backup para uma pasta assim é recusado;
  - o nome final escolhido no diálogo é gravado como o Node gravaria.
- **Renomeação.** Passa por `MoveFileExW` com o caminho no formato `\\?\` (o `toNamespacedPath` do Node), em
  `backup::files::os_rename`. É o único bloco `unsafe` do `grao-data`; a casca tem mais dois (`MessageBoxW` em
  `shell/dialogs.rs` e `DwmSetWindowAttribute` em `shell/title_bar.rs`). Os três só existem no Windows
  (`#[cfg(windows)]`); no Linux e no macOS a renomeação é o `std::fs::rename`, a barra fica a do sistema e a caixa
  de erro da abertura vai só para o log.
- **Novas tentativas.** Permissão negada ou arquivo ocupado: até 5 tentativas com 100 ms entre elas, como o TS.
- **Testes que dependem do sistema.** Alguns testes provam comportamento do Windows (arquivo aberto que não se
  renomeia, `share_mode`, caminho de 260+ unidades que o SQLite não abre, nomes sem diferença de maiúsculas) e só
  rodam lá (`#[cfg(windows)]` ou um `if cfg!(windows)` com o desfecho de cada sistema).

## 4a. Os pacotes do Linux

- `src-tauri/tauri.linux.conf.json` troca o `productName` para `grao` só no Linux: o Tauri usa o `productName` em
  caixa baixa como nome do pacote `.deb` (`Package:`), e o Debian não aceita `ã` ali. O nome que a pessoa vê vem
  do modelo `src-tauri/linux/grao.desktop` (`Name=Grão`, categorias `Office;Finance;`), usado pelo `.deb` e pelo
  AppImage. A pasta de dados não depende do `productName` (`shell/data_dir.rs`).
- Os pacotes do Linux saem só da construção automática (`.github/workflows/release.yml`, Ubuntu 22.04). Nenhum
  deles foi aberto à mão.
- O 0.3.0 sai para Linux só como AppImage. O empacotador do `.deb` do Tauri fixado aqui põe no pacote um plugin do
  GStreamer baixado pronto (`libgsttauriasset.so`), construído no CI do tauri-apps, que traz caminhos da pasta do
  usuário de lá: a conferência dos bytes do `scripts/dist.mjs` o acusa e o remapeamento não o alcança. O `.deb`
  continua no `dist.mjs`, só com `GRAO_DIST_DEB=1`.

## 5. Riscos conhecidos

**Duas janelas de queda que o 0.2 também tem:**
- **(a)** Uma queda entre tirar os anexos do banco antigo e renomear, com o banco fechado ainda com um `-wal` com
  conteúdo. A abertura seguinte abriria o arquivo sem os últimos dados, que ficariam só no WAL guardado de lado
  e na cópia de segurança.
- **(b)** Um `set_aside` interrompido no meio deixa o `grao.db-wal` sozinho, e um `set_aside` seguinte o guarda
  com outro carimbo que o do arquivo principal.

**Endurecimento aplicado em (a).** Com o banco aberto e sadio (importar um backup, restaurar uma cópia
automática), antes da troca o app confere o `-wal` do banco já fechado. Se tiver conteúdo, tenta levá-lo ao
arquivo (`wal_checkpoint(TRUNCATE)`, numa conexão curta fechada antes da renomeação). Se continuar com conteúdo
(outro programa segura o banco), a troca é recusada antes de mexer em qualquer coisa: o app continua aberto
nos dados antigos e mostra uma frase que diz isso (`backup::import::wal_settled`). Na recuperação isso não vale:
lá o banco não abre, o WAL é do arquivo estragado e vai de lado com ele, como sempre.

**Endurecimento não aplicado em (b).** A ideia era "anexos primeiro, principal por último", e ela **não é
segura**: interrompida depois de o WAL sair, deixaria `grao.db` sem o seu WAL, e a abertura o abriria calada. As
variantes seguras (um arquivo marcador, ou casar um anexo órfão com o arquivo guardado mais novo sem ele) não
foram feitas.

**Importar no Linux com outro programa segurando o banco.** No Windows, se outro programa tem o `grao.db` aberto, a
renomeação por cima é recusada e a importação termina sem trocar os dados; no Linux ela passa, a importação termina, e
quem segurava o arquivo fica com o antigo, já sem nome (os dados de antes ficam na cópia `pre-importacao-*`, inclusive
o que estava só no `-wal`, como provam os testes `#[cfg(unix)]` de `backup/import/tests.rs`). Risco que sobra, sem
teste: ao fechar, o SQLite desse outro programa apaga `grao.db-wal` e `grao.db-shm` pelo nome, que já podem ser os do
banco novo; os commits do Grão seguem no arquivo aberto e entram no banco no próximo checkpoint, mas uma queda do
Grão antes disso os perderia.

**Sem trava de arquivo.** A instância única é a única guarda. O 0.2 e o 0.3 nunca podem rodar juntos: cada um
impede só uma segunda cópia de si mesmo e os dois gravariam no mesmo banco.

## 6. O SQLite

- O Rust usa o SQLite embutido do `rusqlite` (3.54.1); o Node 24 do 0.2 usava o 3.53.4. Um arquivo gravado pelos
  dois difere só nos bytes 96–99 do cabeçalho (a versão do SQLite que gravou).
- Toda conexão crua passa por `db::connection::node_defaults`: aspas duplas só para nomes, modo defensivo,
  chaves estrangeiras ligadas e espera zero com o banco travado, como o `DatabaseSync` do Node. Sem isso o Rust
  aceitaria SQL que o 0.2 recusava.
- `trusted_schema` fica ligado como no Node (desligá-lo mudaria o resultado do `integrity_check` de arquivos com
  CHECKs que usam funções). Só a importação o desliga, onde o TS desligava.

## 7. O diário de erros (`grao.log`)

O app de release não tem console. As mensagens de diagnóstico (`grao_data::report!` e os pânicos) vão para
`grao.log` na pasta dos dados, com data e hora (`shell/log.rs`).
- **O que pode entrar:** o tipo do erro, a mensagem do SQLite ou do sistema, o canal, a tabela, ids, datas.
- **O que nunca entra:** o conteúdo de uma linha (valores, centavos, descrições, nomes) e SQL com valores. Quem
  escreve uma mensagem nova segue essa regra: `odd()`, por exemplo, diz só a coluna e o tipo guardado.
- **Caminhos:** antes de gravar, cada caminho absoluto no texto é achado e reduzido. Isso vale para caminhos do
  Windows, UNC, `\\?\`, POSIX e URIs `file:` decodificados. Dentro da pasta dos dados o caminho vira
  `<dados>\…`; fora dela, só `…\<nome do arquivo>`. Assim nem a pasta do usuário nem as pastas escolhidas pela
  pessoa aparecem.
- **Tamanho:** passou de 256 KB, o arquivo vira `grao.log.1` (o anterior sai): dois arquivos no máximo. Se a
  troca falhar (outro programa segura o arquivo), a gravação para em duas vezes o limite.
- **Nunca atrapalha:** gravar nunca falha um comando nem espera o banco. O gancho de pânico só tenta a trava do
  arquivo.

## 8. A janela e a página

- **CSP.** A política fica só na tag `<meta>` de `src/renderer/index.html`, e `app.security.csp` é `null` em
  `tauri.conf.json`. Com uma `csp` na configuração, o Tauri (2.13.0, `manager/mod.rs`; `tauri-utils`
  `html.rs`) põe nonces e hashes em `style-src` quando o HTML gerado tem elementos `<style>` ou hashes de estilo.
  Hoje não tem, e o `'unsafe-inline'` continuaria valendo. Mas um `<style>` que aparecesse depois quebraria em
  silêncio os estilos inline do React. Além disso, uma política no cabeçalho junto com a da tag seriam duas
  políticas somadas. Por isso a tag é a política única. Se um dia for preciso a política no cabeçalho, a forma
  segura é `csp` com `dangerousDisableAssetCspModification: ["style-src"]`.
- **Quadros (iframes).** No Windows, os scripts de inicialização do Tauri (`__TAURI_INTERNALS__` e o `invoke`)
  entram também nos quadros, apesar do `for_main_frame_only` (wry 0.58.2 `src/lib.rs`: "Windows: scripts are
  always added to subframes"). O que barra um quadro de outra origem:
  1. o ACL do Tauri, que resolve a origem pela URL de cada requisição (o cabeçalho `Origin` do quadro), contra a
     capacidade `main`, só `local: true`;
  2. a CSP (`default-src 'self'`, sem `frame-src`);
  3. a navegação para fora, que é bloqueada.

  A conferência da casca (`shell/mod.rs`, `Caller`) olha a URL da página de cima e não vê quadros. Nada disso
  tem teste sem um WebView de verdade.
- **Portátil e instalador.** O portátil é byte a byte o `target/release/grao.exe`. O `grao.exe` de dentro do
  instalador difere dele em 3 bytes: o marcador de tipo de pacote do Tauri (`__TAURI_BUNDLE_TYPE_VAR_NSS` no
  instalador, `…_UNK` no portátil), que só o atualizador do Tauri lê. O app não usa atualizador.

## 9. O que "igual ao 0.2" quer dizer

Onde fica cada teste e como rodá-lo: [`tests/LEIAME.md`](../tests/LEIAME.md).

| Base | O que cobre |
|---|---|
| Fixtures em `conformance/`, no repositório, refeitas em todo `cargo test` | 141 roteiros com 2 482 chamadas e 1 049 retratos; 6 fluxos de backup e recuperação (323 passos); 149 arquivos `.grao` (24 importam, 125 recusados com o motivo); 12 planilhas byte a byte; os vetores das regras puras |
| Testes diferenciais contra o TypeScript de `f2fb951` (sequências aleatórias) | numa primeira rodada, 1 110 sequências, 86 304 chamadas, 42 488 retratos; na revisão final, 100 sequências, 5 038 chamadas; com `tools/diferencial` (`npm run diferencial`), 300 sequências, 15 812 chamadas, 5 203 retratos. Todos com 0 divergências |
| Guardas de volume (`grao-data/tests/desempenho/perf.rs`) | os mesmos comandos SQL com 531 ou 20 331 lançamentos e com 3 ou 300 contas fixas; as contagens do TS conferidas onde ele contava |
| Sem evidência | o desempenho antes dessas guardas, o macOS (nunca construído), o Linux (só construído e testado na integração contínua, nunca aberto à mão), concorrência sob carga |

## 10. Casos sem fixture, cobertos por pontos de falha no Rust

As fixtures não têm os casos que só aparecem com uma falha injetada:
- os códigos `copia-de-seguranca`, `desfeito` e `dados-em-risco`;
- o motivo de recuperação `inacessivel`, as frases de pasta só de leitura, disco cheio e sem cópia de segurança,
  e o motivo `erro`;
- `GENERIC_ERROR` como resultado de canal;
- `REPLACE_UNKNOWN` e `preparo` sem diagnóstico.

Esses casos são testados com os pontos de falha de `backup::files::failpoint` (só existem em teste), em
`backup/import`, `backup/recover`, `data_host` e `ipc/backup_handlers`. A lista nomeada fica em
`conformance/generator/coverage.gen.test.ts`.
