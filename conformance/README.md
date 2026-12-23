# Fixtures de conformidade

Tudo aqui foi gravado do TypeScript (`src/main`, `src/core` e `src/shared`) pelo gerador, que hoje está em
`generator/` só como documentação (veja `generator/README.txt`). **As fixtures estão congeladas:** o TypeScript
de `src/main` saiu junto com o Electron e o gerador não roda mais. O código Rust tem de reproduzir estas fixtures
exatamente: quando o Rust e uma fixture discordam, quem está errado é o Rust. A única exceção é o dono decidir mudar
o produto; aí a fixture é editada à mão, com uma nota aqui dizendo o que mudou, por quê e em que commit.

Os únicos arquivos escritos à mão são este `README.md`, `schema.snapshot.txt` e a pasta `generator/`. Fora eles, só `files/rust/` não sai
do gerador (veja abaixo). Todo o resto sai do gerador e não deve ser editado.

**`files/rust/`:** `rust-export-v2.grao` é um backup exportado pelo código Rust: o estado final do roteiro
`rico-v2`, gravado em 2026-12-08 por um teste Rust que já saiu (`exporta_para_o_ts`, com
`GRAO_WRITE_RUST_EXPORT=1`). Ele é versionado, e o gerador o mantinha intacto, byte a byte, ao regravar
(era a única pasta de `files/` que ele não apagava). Hoje nenhum teste o regrava: o teste Rust
`exportado_pelo_rust_e_igual_ao_congelado` (`tests/conformidade/files.rs`) exporta o `rico-v2` de novo numa pasta temporária e
confere que o retrato e a conferência (`inspect`) são os deste arquivo. Quem o lia era `generator/rust-export.test.ts`: ele importava o
arquivo no TypeScript e conferia que as linhas são as do último retrato de `rico-v2`. Era a conformidade no sentido
contrário: o que o Rust grava, o TypeScript lê igual. Ela passou pela última vez no commit `8475eb0`; o sha256 do
arquivo está em `generator/README.txt`.

As diferenças aceitas entre o Rust e estas fixtures (e o que as fixtures não cobrem) estão em
`docs/decisoes-0.3.md`. Para casos novos, gerados a cada semente contra o TypeScript antigo, veja
`tools/diferencial/README.md`.

## Pastas

| Caminho | O que é |
|---|---|
| `schema.snapshot.txt` | O texto do esquema que as migrações 001 e 002 criam (normalizado como em `src/main/db/schema.ts`). |
| `golden/<módulo>.json` | Vetores dourados das regras puras, um por linha (veja "Vetores dourados"). |
| `golden/messages.json` | As frases fixas (`CODE_TEXT`, `REFUSAL_TEXT`, `DETAIL`, `COPY_KIND_TEXT`, `GENERIC_ERROR` etc.). |
| `transcripts/<nome>.json` | Roteiros de canais (veja "Roteiros"). |
| `files/manifest.json` | Uma entrada por arquivo de backup: `file`, `sidecars`, `inspect`, `import` e `source`. |
| `files/named/` | Os arquivos de backup nomeados, mais o retrato (`.dump.json`) de cada um que importa. |
| `files/rec/<sha12>.grao` | Arquivos gravados das suítes de backup. O nome é o sha256 dos bytes (e do `-wal`, se houver), em 12 dígitos. |
| `files/csv/` | Planilhas (`transactionsCsv`), byte a byte: BOM, `;` e CRLF. |
| `files/datadir-0.2/` e `files/datadir-0.2.dump.json` | Uma pasta de dados como o 0.2 deixa, e o retrato que se vê dela ao abrir (`startup`) em 2026-12-08 12:00, com o relógio do SQLite em `2026-12-08 12:00:00`. |
| `coverage.json` | Quantas vezes cada canal deu certo e falhou, quantas vezes cada código apareceu e quantos vetores cada função tem. |

**Nomes por conteúdo:** `files/rec/<sha12>.grao` (e o `-wal` e o `.dump.json` ao lado), `transcripts/csv-<sha12>.json`
e `files/csv/csv-<sha12>.csv` têm no nome um resumo do conteúdo (o sha256 dos bytes; nos `csv-*`, do retrato `load`
e da planilha). Eles **mudam de nome sempre que o conteúdo muda** (por exemplo, quando muda o relógio de fora de
passo). Um teste nunca cita um desses nomes: acha os `rec/` pelo `files/manifest.json` e os `csv-*` listando a pasta
`transcripts/` (os de nome `csv-*`, cada um com o seu passo `csv`). Os nomes fixos são os de `files/named/`, os
`files/datadir-0.2*`, os roteiros que não começam com `csv-`, os de `golden/` e `files/csv/` sem `csv-` na frente.

## Retrato (`Dump`)

```
{ "userVersion": n, "applicationId": n, "tables": { "<tabela>": { "columns": [...], "rows": [[...], ...] } } }
```

- **Tabelas:** todas as de `sqlite_master` cujo nome não começa com `sqlite_`, em ordem alfabética (comparação
  por unidade de código).
- **Colunas:** na ordem de `PRAGMA table_xinfo`, sem as escondidas. As tabelas sem `INTEGER PRIMARY KEY`
  (`settings`, `transaction_tags` e `recurrence_amounts`) têm `"rowid"` como primeira coluna.
- **Linhas:** em `ORDER BY rowid`.
- **Valores:**
  - inteiro e real viram número JSON (um `1000.0` sai como `1000`);
  - texto vira string;
  - `NULL` vira `null`;
  - blob vira `{ "blob": "<hex em minúsculas>" }`.
- **Sem máscara:** `created_at` e `updated_at` saem com o valor gravado (veja "Relógio do SQLite"). Nenhuma
  fixture usa `"<ts>"`.
- **Comparação:** igualdade de JSON. Nos objetos a ordem das chaves não importa; nas listas importa. Chave ausente
  é diferente de `null`. `1` é igual a `1.0`.

## Relógio do SQLite (`current_timestamp`)

Durante a gravação, toda conexão tem uma função escalar `current_timestamp`, sem argumentos, que substitui a do
SQLite. Ela vale para `DEFAULT CURRENT_TIMESTAMP` e para `updated_at = CURRENT_TIMESTAMP`.

- **Dentro de um passo** (`call`, `sql`, e `start`/`restart` dos fluxos): ela devolve a hora de parede local do
  `now` daquele passo, no formato `AAAA-MM-DD HH:MM:SS` — o `now` com espaço no lugar do `T`. O SQLite de verdade
  usaria UTC; aqui é a hora local de propósito, para ser um texto só, sem fuso.
- **Fora de passo** (a montagem dos bancos das suítes e dos arquivos): `2001-02-03 04:05:06`, um valor que nenhum
  passo, nenhuma importação e nenhum arquivo escrito à mão usa. Esses valores só chegam ao replay pelos retratos
  `load` e pelos bytes dos arquivos, nunca por uma conta: o replay não precisa dele.
- **Importação do manifesto** (veja "Replay do manifesto"): `2031-07-19 21:43:17`, diferente de toda hora guardada
  nos arquivos. Uma importação que regravasse `created_at`/`updated_at` muda o retrato.

O replay registra a mesma função na conexão de teste (`rusqlite`: `create_scalar_function("current_timestamp", 0,
FunctionFlags::SQLITE_UTF8, …)`). Duas regras:
- **Sem `SQLITE_DIRECTONLY`:** a função é usada pelo `DEFAULT CURRENT_TIMESTAMP` do esquema, e uma função
  "só direta" é recusada ali ("unsafe use of current_timestamp()"). O registro do gravador (`node:sqlite`,
  `db.function('current_timestamp', fn)`) também não é determinístico nem só direto.
- **Só `CURRENT_TIMESTAMP`:** o SQL do app não usa `datetime('now')`, `CURRENT_DATE` nem `CURRENT_TIME`, e as
  fixtures não cobrem essas formas (elas continuariam lendo a hora real).

O SQL de produção não muda: em produção vale o `CURRENT_TIMESTAMP` do SQLite.

**Fuso:** a gravação roda com `TZ=America/Sao_Paulo` (o `vitest.config.ts`), mas nada nas fixtures depende dele:
todo `now` e todo `at` é hora de parede local, lida e escrita como hora local, e o relógio do SQLite é esse mesmo
texto. O replay pode rodar em qualquer fuso: um replay independente deu os mesmos resultados em UTC,
`Asia/Tokyo` e `America/New_York` (nenhum `now` gravado cai numa hora que a troca de horário de verão pule).

## Roteiros

```
{ "name": "...", "source": "...", "steps": [ passo, ... ] }
```

`source` diz de onde o roteiro veio:
- `"roteiro"`: escrito à mão (`generator/scenarios/`). Parte de um banco novo e só tem chamadas de canal,
  sem `load`.
- `"tests/main/<suíte>.test.ts > <describe> > <teste>"`: gravado das suítes `ipc` e `ipc-cards`, um por teste. Os
  `csv-<sha12>` vêm de `tests/main/backup/*` e só têm `load` + `csv`.
- `"fluxo de backup"`: os `backup-*.json`. `backup-caminho-longo` exporta a planilha para um destino
  com mais de 260 caracteres (três pastas de 100 caracteres dentro de `{{OUT}}`, criadas pelo `fs copy` de um
  marcador; o `copy` cria as pastas que faltam).
- `"casca"`: `casca-titlebar.json` (o canal `grao:window.titleBar`). Não é refeito pelo crate de dados: quem refaz
  é a casca. Cada passo `call` tem `args: [state]`; o replay passa `state` pela guarda
  `titleBarState` e, se ela aceitar, aplica numa janela falsa: `result: null`. Se a guarda recusar, `threw` é a
  mensagem dela ("Dados inválidos: …"). O roteiro não tem `dump`.

Passos dos roteiros de dados:
- `{ "op": "call", "channel", "args", "now", "result" }` ou o mesmo com `"threw": "<mensagem>"` no lugar de
  `result`.
  - `now` é `AAAA-MM-DDTHH:MM:SS` local.
  - Os argumentos já são os da ponte: os `undefined` do fim foram cortados (argumento posicional ausente =
    `undefined`; `null` = `null`) e dentro de objetos não há chave com `undefined`.
  - Chamada cujos argumentos não sobreviveriam ao JSON não é gravada e força um `load` no passo seguinte.
  - `result` é o que a ponte entregaria (`JSON.parse(JSON.stringify(x))`). Um canal sem retorno (`void`) dá
    `null`, e o envelope `{ok:true}` de um `Result<void>` vem sem `value`.
  - `threw` só aparece nos canais "simples" (os que rejeitam a promessa).
- `{ "op": "dump", "tables": Dump }`: o banco mudou no passo anterior. Os roteiros escritos à mão e os gravados das
  suítes terminam sempre com um `dump` (o estado final); os `csv-*` terminam com o `csv`.
- `{ "op": "load", "tables": Dump }`: o banco foi mudado por fora dos canais; o replay carrega este retrato.
- `{ "op": "sql", "sql", "now" }`: só nos roteiros escritos à mão (cursor estragado, linha antiga, contador mexido).
- `{ "op": "csv", "file" }`: `transactionsCsv(db)` tem de dar os bytes de `files/csv/<file>`.

Nas suítes, uma chamada com um método da conexão trocado por uma implementação falsa (falha de disco simulada) não
é gravada e força um `load`. Uma espia em função de módulo que os canais usam faz a gravação falhar. Um roteiro de
suíte para de crescer em ~100 KB (só `ipc-cards--…rodada-6…` é cortado, e fica com as primeiras rodadas).

## Replay conforme

Para cada roteiro de dados:

1. Começar de `:memory:` + `migrate` (as 32 categorias, `user_version` 2, `application_id` 0x4752414f) e registrar
   `current_timestamp` (veja "Relógio do SQLite").
2. `load`:
   1. `PRAGMA foreign_keys = OFF`;
   2. `DELETE FROM` cada tabela do retrato;
   3. inserir as linhas com as colunas dadas, inclusive `rowid` (`{blob}` volta a ser bytes);
   4. `PRAGMA foreign_keys = ON`.
3. `sql`: executar o texto como está, com o relógio do SQLite no `now` do passo.
4. `call`:
   1. relógio do canal = `now` local (o "hoje" é a data dele) e relógio do SQLite = o mesmo texto;
   2. argumentos posicionais que faltam no fim = `undefined`;
   3. comparar com `result` (pela regra de comparação do retrato) ou com `threw` (a mensagem exata).
5. `dump`: o retrato do banco tem de ser igual ao do passo.
6. `csv`: os bytes da planilha têm de ser iguais aos do arquivo.

**CHECKs e `load`:** o carregador do replay em TypeScript (`load` em `generator/replay.gen.test.ts`) só
desliga as chaves estrangeiras; os CHECKs do esquema ficam ligados e `ignore_check_constraints` não é usado. Nenhum
`load` de nenhum roteiro traz linha que quebre um CHECK (o replay em TypeScript insere todos assim e passa). As
linhas fora dos CHECKs existem só em `geracao-e-relogio`, e entram por passos `sql` (56, 71 e 76: cursor `'lixo'`,
`'2027-02-30'` e o inteiro `20270101` em `recurrences.generated_through`) cujo próprio texto liga
`PRAGMA ignore_check_constraints = ON` antes do `UPDATE` e desliga depois. Basta executar o texto inteiro como está
(várias instruções, por exemplo `execute_batch`). Os `dump` seguintes (57 em diante) mostram esses valores; eles são
comparados, nunca carregados. Quem quiser partir de um desses retratos (fora do algoritmo acima) tem de inserir com
`PRAGMA ignore_check_constraints = ON`.

**Outros passos `sql` que mexem no esquema:** `lacunas-recorrencias` cria dois gatilhos (`CREATE TRIGGER … RAISE(ABORT,
…)`) que fazem a geração falhar no cursor de uma conta fixa e numa linha do meio de outra, e depois os apaga
(`DROP TRIGGER`). O retrato só tem tabelas, então os gatilhos não aparecem nele; o replay só executa o texto.
`lacunas-saldo-real` põe um REAL (`1000.5`) em `accounts.initial_balance_cents`, que não tem CHECK; depois disso o
roteiro só chama `transactions.list` e escritas.

Os fluxos de backup partem de uma pasta vazia no lugar de `{{DATA}}`, de outra no lugar de `{{OUT}}` e de
`conformance/files` no lugar de `{{FILES}}` (com o separador do sistema). Os passos a mais:
- `{ "op": "start", "now" }`: a partida do app. Cria o dono da conexão (`createDataHost({{DATA}}, relógio)`), os
  canais de dados e os de backup e recuperação sobre ele (com a mesma BackupUi falsa) e abre (`start()`: a
  abertura de `startup` — pasta, temporários, cópia de antes de migrar, migração, conferências e a cópia
  automática do dia), com o relógio do canal e o do SQLite no `now` do passo.
- `{ "op": "restart", "now" }`: fecha e faz o mesmo. Os canais de backup são novos, então o arquivo escolhido no
  diálogo é esquecido.
- `{ "op": "stop" }`: fecha.
- `{ "op": "ui", "nextSave", "nextOpen" }`: o que os diálogos de salvar e de abrir devolvem daqui em diante
  (`null` = cancelou).
- `{ "op": "fs", ... }`:
  - `copy: { from, to }` copia um arquivo;
  - `write` grava `text` no arquivo;
  - `remove` apaga, se existir;
  - `exists` compara com `result`;
  - `list` compara os nomes da pasta com `result`: só os nomes (sem subpastas), em ordem de unidade de código
    UTF-16 (o `sort()` do JavaScript); pasta que não existe dá `[]`;
  - `touch: [paths]` põe a hora de modificação dos arquivos em `at`, hora local. Sem isso, o `at` das cópias viria
    do relógio real.
- Num `call` de fluxo, além de `result`/`threw`, vêm o que a BackupUi falsa viu durante aquela chamada. Cada chave
  só aparece se aconteceu (o registro é zerado no começo de cada `call`), e o valor é sempre este:
  - `saveAsked: { "kind": "backup" | "csv", "name": "<nome sugerido>" }` (o diálogo de salvar foi aberto);
  - `openAsked: true` (o diálogo de abrir foi aberto);
  - `opened: "<pasta>"` (a pasta mostrada, com marcadores e `/`);
  - `reloaded: true` (a janela recarregou).

  Comparar `result`/`threw` e essas chaves, com a regra de comparação do retrato (chave ausente ≠ presente). As
  respostas dos diálogos (`ui`) valem até o próximo `ui`, inclusive depois de `restart`.
- `dump`: o retrato do banco aberto.
- Caminhos dentro de resultados e mensagens vêm com os marcadores e com `/`.

## Vetores dourados

```
{ "fn": "<módulo>.<função>", "args": [...], "result": ... }   ou   { ..., "threw": "<Nome>: <mensagem>" }
```

- Codificações:
  - `Set` vira `{ "$set": [...] }`;
  - NaN e infinitos viram `{ "$num": "NaN" | "Infinity" | "-Infinity" }`;
  - `-0` vira `0`;
  - chave de objeto com `undefined` some;
  - `undefined` no fim dos argumentos é cortado;
  - um resultado `undefined` vira `null`.
- Funções que recebem ou devolvem `Date` (`todayLocal`, `yesterdayLocal` e `localDate`) não têm vetor. Nem chamada
  com função nos argumentos, salvo:
  - `summary.netWorthSeries` com `owedAt`: o quinto argumento é `{ "$fn": { "<data>": centavos } }`, a tabela das
    respostas que a função deu;
  - `summary.byAgendaOrder(hoje, chave, ordem)`: `args: [hoje, [[data, ordemDoTipo, chave], ...]]` e `result` é a
    mesma lista ordenada pela comparação.
- `text.lower`, `text.trim` e `text.length` são `toLocaleLowerCase('pt-BR')`, `trim()` e `.length` (em unidades
  UTF-16) do JavaScript.
- Vetores repetidos (mesma `fn` e mesmos `args`) saem uma vez só.
- Os arquivos vêm das varreduras de `golden.gen.test.ts` (LCG, semente 20261208) e das chamadas de fora feitas em
  `tests/core` e `tests/shared` do 0.2 (hoje `tests/regras/core` e `tests/regras/shared`).

## Arquivos de backup

- **`inspect`:** o `InspectResult` de `inspectBackup`.
- **`import`:** o desfecho de `importBackup` numa pasta **nova**, com banco vazio migrado, agora fixo em
  2031-07-19 21:43:17 (hora local) e o relógio do SQLite em `2031-07-19 21:43:17`.
  - Se deu certo: `{ "ok": true, "dump": "<caminho do retrato>" }`, um retrato sem máscara.
  - Se recusou: `{ "ok": false, "error", "codes"? }`, como o `failure()` de `src/main/ipc.ts` montaria.
  - O complemento " Os dados que estão em uso continuam abrindo." é do canal de importar e não do manifesto.
- **`-wal`:** o salt do cabeçalho é fixo e as somas de conferência foram refeitas (o SQLite sorteia o salt). O
  conteúdo das páginas é o original; o que vem depois do último quadro válido está zerado.
- **`-shm` de `datadir-0.2`:** vai zerado, com o mesmo tamanho. O SQLite refaz o índice na abertura.
- **Inteiros:** um backup só é lido com inteiros de −(2^53−1) a 2^53−1 (os inteiros seguros do JavaScript). Um
  valor inteiro fora disso em qualquer coluna é recusado como `dados-ilegiveis`, com a tabela na frase, mesmo
  cabendo num `i64`: um leitor em Rust tem de recusar `|v| > 9007199254740991`. As colunas de centavos param antes,
  em `MAX_CENTS` (99 999 999 999; `src/main/backup/columns.ts`). Fixtures, todas em
  `transactions.installment_group` (coluna `int?` sem outro limite) menos a última:
  `named/inteiro-2a53-menos-1` (um grupo 2^53−1 e outro −(2^53−1): importa), `named/inteiro-2a53` (2^53) e
  `named/inteiro-menos-2a53` (−2^53): recusados; `named/inteiro-gigante` (2^60 em `transactions.amount_cents`):
  recusado.
- **Ids, `rowid` e centavos no limite** (todos `dados-ilegiveis` quando recusados, com a tabela na frase):
  - `named/limites-aceitos` importa e tem retrato: `accounts.id` = 2^53−1 (com todas as referências a ela),
    `rowid` 2^53−1 em `settings`, `accounts.initial_balance_cents` = `MAX_CENTS` e −`MAX_CENTS`, e
    `transactions.amount_cents` = `MAX_CENTS`;
  - recusados: `named/id-2a53` (`accounts.id` = 2^53, contas), `named/rowid-settings-2a53` (preferências),
    `named/rowid-transaction-tags-2a53` (etiquetas dos lançamentos) e `named/rowid-recurrence-amounts-2a53`
    (valores das contas fixas), todos com `rowid` = 2^53; `named/centavos-saldo-max-mais-1` e
    `named/centavos-saldo-menos-max-menos-1` (`initial_balance_cents` = ±(`MAX_CENTS` + 1), contas) e
    `named/centavos-valor-max-mais-1` (`amount_cents` = `MAX_CENTS` + 1, lançamentos).
  - O leitor confere o intervalo em toda coluna, inclusive na chave inteira e no `rowid` escondido das tabelas sem
    ela; os centavos são simétricos onde aceitam negativo (`cents±`: `|v| ≤ MAX_CENTS`).
- **Valor fora do tipo em cada coluna** (`named/sem-check-<tabela>-<coluna>`, 63 arquivos, um por coluna de
  `COLUMN_SPEC` em `src/main/backup/columns.ts`, menos as 7 chaves inteiras `id`, que não guardam outro tipo): o
  esquema do app sem nenhum CHECK (e sem chave estrangeira, UNIQUE fora da chave primária, COLLATE e DEFAULT, que a
  conferência de forma não olha), páginas de 512 bytes, `user_version` 2, o carimbo, e uma linha só, na tabela da
  coluna, com valores bons nas outras colunas e um valor fora do tipo nela: `'x'` nas colunas de inteiro, centavos,
  dia e 0/1; `X'00'` (bytes) nas de texto; `'2026-02-30'` nas de data; `'2026-13'` em `close_month`; `'nada'` nas
  de lista. Todos são recusados como `dados-ilegiveis` com a tabela na frase: a conferência de tipo de cada coluna
  é feita de ponta a ponta, não só pelo CHECK do esquema.
- **Texto que não é UTF-8:** entra com perda. Cada sequência inválida vira U+FFFD, sem recusar
  (`named/texto-nao-utf8`).
- **`.gitattributes`:** `files/**` não passa por conversão de fim de linha (`-text`). O CRLF das planilhas é parte
  da fixture.

## Replay do manifesto

Para cada entrada de `files/manifest.json`:

1. Copiar `file` e cada um dos `sidecars` (todos relativos a `conformance/files`) para uma pasta nova, com o mesmo
   nome de arquivo (o `-wal` fica ao lado do principal).
2. `inspect`: o `InspectResult` de inspecionar a cópia tem de ser igual a `inspect`.
3. Numa outra pasta nova, criar `grao.db` vazio e migrado (os dados atuais) e uma pasta `backups` ao lado (pode
   não existir ainda).
4. Importar a cópia (`importBackup`) com o agora em 2031-07-19 21:43:17 local e o relógio do SQLite em
   `2031-07-19 21:43:17` durante toda a importação.
5. Se deu certo: `import` tem de ser `{ "ok": true, "dump": … }` e o retrato do `grao.db` depois da importação
   tem de ser igual ao arquivo `dump` (regra de comparação do retrato). Se recusou: o erro, montado como o
   `failure()` de `ipc.ts` (`BackupRefusedError` → `codes: [motivo]`; erro esperado → os códigos dele; sem
   diagnóstico → `REPLACE_UNKNOWN` sem `codes`), tem de ser igual a `import`.

O replay em TypeScript (`replay.gen.test.ts`) faz exatamente isto para todas as entradas.

## Fora das fixtures

- **Surrogates sozinhos** (meia de par UTF-16): o JSON da ponte não os leva com segurança, e o renderizador nunca
  os produz. O comportamento na ponte é indefinido e não há fixture.
- **Só com falha injetada:**
  - `copia-de-seguranca`, `desfeito` e `dados-em-risco`;
  - o motivo de recuperação `inacessivel`, as frases `readOnly`, `diskFull` e `noSafetyCopy`, o motivo `erro`
    (`UNEXPECTED_DETAIL`), `GENERIC_ERROR` como resultado de canal e o `REPLACE_UNKNOWN`/`preparo` sem
    diagnóstico.

  As Tarefas 12 e 13 cobrem esses casos com pontos de falha. A lista nomeada fica em
  `generator/coverage.gen.test.ts`.
- **Só da casca:** "Origem não autorizada." (a casca recusa a chamada pelo rótulo da janela ou pela URL da
  página, antes de qualquer canal). Os testes da casca cobrem. A lista nomeada (`SHELL_ONLY`) fica em
  `generator/coverage.gen.test.ts`.

## Depois da migração 3

As fixtures continuam sendo as da v2 (`userVersion` 2), sem nenhum arquivo editado. A migração 3 (pessoas,
orçamentos, metas e dia útil das contas fixas) só acrescenta tabelas novas; as tabelas da v2 e as respostas dos canais
de antes não mudam. O replay em Rust lê as fixtures pela régua da gravação, com três regras, todas em
`src-tauri/crates/grao-data/tests/comum/replay.rs`:

- **Retratos (`as_v2`):** quando o esperado é da v2 e o banco está na v3, as tabelas da migração 3 saem do retrato
  obtido se estiverem vazias (uma linha nelas continua aparecendo como diferença) e `userVersion` 3 vale como 2. As
  tabelas da v2 são comparadas como estão.
- **Arquivos "de uma versão mais nova" (`restamp_future`):** um arquivo das fixtures carimbado com versão maior que 2
  (`named/v3-do-futuro.grao` e as duas cópias de `rec/` "carimbadas como 3") foi gravado para ser mais novo que o
  app. A cópia que o teste usa ganha a diferença no cabeçalho (3 vira 4): continua mais nova que o app de hoje, e a
  resposta esperada (`versao-mais-nova`) é a mesma.
- **Resultados dos fluxos (`as_recorded`):** a conferência de uma cópia ou de um backup feito agora diz
  `schemaVersion` 3, que vale como o 2 gravado; e as cópias `pre-migracao-v2-…`, que só a passagem da v2 para a v3
  faz ao abrir uma pasta da v2, saem das listas.

- **Planilhas (`csv_as_recorded`):** a planilha de hoje tem a coluna `pessoa` no fim (de quem é o lançamento). Para
  comparar byte a byte com uma gravada sem ela, saem `;pessoa` do cabeçalho e o `;` da última célula de cada linha,
  que tem de estar vazia (nenhum lançamento das fixtures tem pessoa). As aspas são lidas: uma quebra de linha dentro
  de uma célula não termina a linha.
- **Canais:** os roteiros cobrem os 46 canais do TS (`TS_DATA_CHANNELS`); os canais novos (pessoas e os que vierem)
  são conferidos pelos testes do `grao-data`. Os campos novos das respostas (`personId` de um lançamento ou conta
  fixa, `peopleCents` de uma fatura) só aparecem quando têm valor, então as respostas gravadas continuam iguais.

Uma mudança de comportamento veio junto e as fixtures a cobrem: um arquivo carimbado como da v2 com outra forma
(`backup-arquivo-alheio-e-forma-errada`) era conferido só depois de migrar; agora a abertura confere a forma da versão
dele antes da cópia e da migração, e o arquivo sai sem nenhum byte mudado, como antes. O texto do esquema de hoje
fica em `src-tauri/crates/grao-data/tests/banco/esquema-v4.txt` (era `esquema-v3.txt` até a migração 4);
`schema.snapshot.txt` continua sendo o da v2.

## Depois da migração 4 (0.7.0)

A migração 4 só acrescenta a coluna `account_plans.saved` (dinheiro guardado) a uma tabela da migração 3, que nas
fixtures está sempre vazia: as regras acima valem com `userVersion` 4 no lugar de 3 (`as_v2` compara com
`SCHEMA_VERSION`). O campo novo do painel (`savedCents`, `peopleExpected`) e o do plano (`saved`) só aparecem quando
têm valor.

Uma decisão do dono mudou o produto, e três vetores de `golden/summary.json` foram editados (os de
`summary.monthFigures` e `summary.monthToPay` que tinham o caso): o "a pagar" e o "a receber" do mês passaram a contar
o lançamento **pago** em conta com data de amanhã ao fim do mês (o saldo de hoje ainda não o desconta, e o previsto do
fim do mês ficava sem ele) e, na fatura aberta que vence no mês, as compras dela com data depois de hoje (a parcela que
cai antes do fechamento também vence agora). Os resultados novos saíram da própria regra em `src/core/summary.ts`, e
o Rust dá os mesmos. Pela mesma regra mudou um número de um roteiro: em `transcripts/geracao-e-relogio.json`, passo 36
(`dashboard.get` em 05/01/2027, com o relógio voltado de março), `monthToPayCents` foi de 27960 para 30960: as três
cobranças semanais de R$ 10 de 12, 19 e 26/01 já estavam lançadas como pagas e ainda não tinham saído do saldo do dia.

## Parcelas seguintes contam desde que a fatura abre (0.8.0)

Uma decisão do dono mudou o produto: a parcela a partir da 2ª (`installment_number` > 1) não fica mais de fora da
fatura aberta por ter "data depois de hoje". A data dela é a da compra + N meses, mas o banco a lança quando a fatura
dela abre; antes, a 2ª parcela de uma compra do dia 8 com fechamento no dia 16 aparecia como "ainda não conta" até o
dia 8 do mês seguinte. Mudaram `invoice_sums` (`laterPurchasesCents`) e `card_flows` (`upToAsOf`) em
`src-tauri/crates/grao-data/src/repo/cards.rs`; a 1ª parcela e a compra à vista com data futura seguem de fora. Por
essa regra foram editados, à mão, os `result` de 27 passos (só os campos que ela move: compras que contam, devido,
comprometido, alocações, crédito e o patrimônio do painel): `transcripts/cartao-compras-parcelas.json` (277),
`transcripts/faturas-pagamentos-estornos.json` (33–36, 40–44, 47–49, 148–153),
`transcripts/painel-calendario-agenda.json` (123, 125, 129, 131, 134, 137, 138) e `transcripts/rico-v2.json` (85). Os
valores novos são os que o Rust dá com a regra nova.

## Depois da migração 5 (0.8.0)

A migração 5 acrescenta a coluna `accounts.bank` (o banco da conta, um id de `src/shared/bank-list.json`), numa tabela
da v2. Nenhuma fixture foi editada:

- **Respostas:** `Account.bank` só aparece quando tem valor (como `personId` na migração 3), e nenhum roteiro grava
  banco.
- **Retratos:** `as_v2` (`tests/comum/replay.rs`) tira a coluna `bank` de `accounts` quando ela é `null` em todas as
  linhas, além das tabelas da v3 vazias.
- **Esquema:** o texto de `accounts` no `sqlite_master` ganha `, bank TEXT` no fim (o `ALTER TABLE … ADD COLUMN`); o
  retrato de hoje (já com a migração 6) é `tests/banco/esquema-v6.txt`.
- **Sondas:** os arquivos-base das sondas por arquivo são da v2 e não têm a coluna; a sonda de `accounts.bank` fica em
  `LATER_PROBES` (`tests/conformidade/files.rs`), conferida direto no tipo declarado.
- **Arquivo sem `accounts`:** a migração 5 não faz nada quando a tabela não existe, para um arquivo só com tabelas
  estranhas continuar recusado com `nao-e-grao` (e não `migracao`), como em `rec/4446e6f335c1.grao`.

## Depois da migração 6 (0.10.0)

A migração 6 só cria tabelas (as caixinhas, as aplicações, os movimentos, as conferências, os planos de aporte e as
taxas do CDI); nenhuma tabela da v2 muda e nenhuma fixture foi editada:

- **Respostas:** `Dashboard.savedEstimatedCents` só aparece com alguma caixinha do CDI, e nenhum roteiro cria uma.
- **Retratos:** `as_v2` tira as tabelas da v6 quando estão vazias, como as da v3.
- **Sondas:** as tabelas novas não existem nos arquivos-base (v2) e ficam de fora das sondas por arquivo; a ida e volta
  delas pelo backup é conferida em `src/backup/import/tests.rs`.
