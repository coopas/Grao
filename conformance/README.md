# Fixtures de conformidade

Tudo aqui foi gravado do TypeScript (`src/main`, `src/core` e `src/shared`) pelo gerador em
`tests/conformance/`. Para regravar, rode `npm run fixtures`. O `npm run fixtures:check` regrava, confere que nada
mudou e refaz cada roteiro em TypeScript (`replay.gen.test.ts`). O código Rust tem de reproduzir estas fixtures
exatamente: quando o Rust e uma fixture discordam, quem está errado é o Rust.

Os únicos arquivos escritos à mão são este `README.md` e `schema.snapshot.txt`. Todo o resto sai do gerador e não
deve ser editado.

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
| `files/datadir-0.2/` e `files/datadir-0.2.dump.json` | Uma pasta de dados como o 0.2 deixa, e o retrato que se vê dela ao abrir em 2026-12-08 12:00. |
| `coverage.json` | Quantas vezes cada canal deu certo e falhou, quantas vezes cada código apareceu e quantos vetores cada função tem. |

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
- **Fora de passo** (a montagem dos bancos das suítes e dos arquivos): `2026-12-08 12:00:00`. Esses valores só
  chegam ao replay pelos retratos `load` e pelos bytes dos arquivos, nunca por uma conta.

O replay registra a mesma função na conexão de teste (`rusqlite`: `create_scalar_function("current_timestamp", 0,
…)`). O SQL de produção não muda: em produção vale o `CURRENT_TIMESTAMP` do SQLite.

## Roteiros

```
{ "name": "...", "source": "...", "steps": [ passo, ... ] }
```

`source` diz de onde o roteiro veio:
- `"roteiro"`: escrito à mão (`tests/conformance/scenarios/`). Parte de um banco novo e só tem chamadas de canal,
  sem `load`.
- `"tests/main/<suíte>.test.ts > <describe> > <teste>"`: gravado das suítes `ipc` e `ipc-cards`, um por teste. Os
  `csv-<sha12>` vêm de `tests/main/backup/*` e só têm `load` + `csv`.
- `"fluxo de backup"`: os `backup-*.json` (Tarefa 12).
- `"casca"`: `casca-titlebar.json` (o canal `grao:window.titleBar`).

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

Os fluxos de backup partem de uma pasta vazia no lugar de `{{DATA}}`, de outra no lugar de `{{OUT}}` e de
`conformance/files` no lugar de `{{FILES}}` (com o separador do sistema). Os passos a mais:
- `{ "op": "start", "now" }`: cria o dono da conexão na pasta `{{DATA}}` e abre (a partida do app).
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
  - `list` compara os nomes da pasta, em ordem, com `result`;
  - `touch: [paths]` põe a hora de modificação dos arquivos em `at`, hora local. Sem isso, o `at` das cópias viria
    do relógio real.
- Num `call` de fluxo, além de `result`/`threw`, vêm o que a BackupUi falsa viu: `saveAsked { kind, name }`,
  `openAsked`, `opened` (a pasta mostrada) e `reloaded`. Comparar tudo isso.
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
  `tests/core` e `tests/shared`.

## Arquivos de backup

- **`inspect`:** o `InspectResult` de `inspectBackup`.
- **`import`:** o desfecho de `importBackup` numa pasta **nova**, com banco vazio migrado e agora fixo em
  2026-12-08 12:00.
  - Se deu certo: `{ "ok": true, "dump": "<caminho do retrato>" }`, um retrato sem máscara.
  - Se recusou: `{ "ok": false, "error", "codes"? }`, como o `failure()` de `src/main/ipc.ts` montaria.
  - O complemento " Os dados que estão em uso continuam abrindo." é do canal de importar e não do manifesto.
- **`-wal`:** o salt do cabeçalho é fixo e as somas de conferência foram refeitas (o SQLite sorteia o salt). O
  conteúdo das páginas é o original; o que vem depois do último quadro válido está zerado.
- **`-shm` de `datadir-0.2`:** vai zerado, com o mesmo tamanho. O SQLite refaz o índice na abertura.
- **Texto que não é UTF-8:** entra com perda. Cada sequência inválida vira U+FFFD, sem recusar
  (`named/texto-nao-utf8`).
- **`.gitattributes`:** `files/**` não passa por conversão de fim de linha (`-text`). O CRLF das planilhas é parte
  da fixture.

## Fora das fixtures

- **Surrogates sozinhos** (meia de par UTF-16): o JSON da ponte não os leva com segurança, e o renderizador nunca
  os produz. O comportamento na ponte é indefinido e não há fixture.
- **Só com falha injetada:**
  - `copia-de-seguranca`, `desfeito` e `dados-em-risco`;
  - o motivo de recuperação `inacessivel`, as frases `readOnly`, `diskFull` e `noSafetyCopy`, o motivo `erro`
    (`UNEXPECTED_DETAIL`), `GENERIC_ERROR` como resultado de canal e o `REPLACE_UNKNOWN`/`preparo` sem
    diagnóstico.

  As Tarefas 12 e 13 cobrem esses casos com pontos de falha. A lista nomeada fica em `coverage.gen.test.ts`.
