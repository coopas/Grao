GERADOR DAS FIXTURES DE CONFORMIDADE (guardado como documentação; não roda mais)
==============================================================================

As fixtures de conformance/ estão CONGELADAS. Elas foram gravadas da implementação TypeScript do Grão
(src/main, src/core e src/shared), que saiu do repositório junto com o Electron. Este gerador ficou aqui só
para quem precisar entender de onde cada arquivo veio. Ele não compila nem roda: importa
`../../src/main/...`, que não existe mais, e fica fora do `tsc` (tsconfig.node.json e tsconfig.web.json não
incluem conformance/) e do Vitest (vitest.config.ts só olha tests/).

Regra daqui em diante: se uma mudança no Rust faz uma fixture falhar, o erro é do Rust. A única exceção é o dono
decidir mudar o produto. Nesse caso a fixture é editada à mão, com uma nota no conformance/README.md dizendo o
que mudou, por quê e em que commit.


De onde veio
------------

- Fonte de verdade do comportamento: o commit 1179d37 do ramo grao-tauri (a entrega 2 completa, com 1628
  testes verdes). Depois dele, o TypeScript de src/main mudou uma vez só, no commit 541c249: um inteiro
  grande demais num backup passou a ser recusado como dado ilegível, e a cópia que não migra na recuperação
  passou a responder `migracao`. As fixtures foram gravadas desse TypeScript corrigido.
- Commits do gerador, do primeiro ao último:
    13bf99c  gerador de fixtures de conformidade (retrato canônico, gravação das suítes, roteiros)
    1e95862  limite de tamanho das fixtures (24 MB) na conferência de cobertura
    2b3ceb2  vetores dourados de texto fora do ASCII e de datas fora do formato
    14313bc  sem máscara, relógio do SQLite por passo, replay em TypeScript e mais roteiros
    7f90cfa  relógio de fora de passo e de importação, carimbos de hora, replay do manifesto, fronteira do
             inteiro, vetores de empate
    4dcaada  ids, rowid e centavos nas fronteiras de leitura; README sobre nomes por conteúdo e CHECKs no load
    6059e61  backup exportado pelo Rust importa no TS com as mesmas linhas (rust-export.test.ts)
    087bba1  o gerador preserva o backup exportado pelo Rust
    5368ea6  lacunas das revisões do Rust (lançamentos, canais, contas fixas, geração nas leituras, visões,
             planilha com TAB e CR, caminho longo, cada coluna fora do tipo)
    b6c5e19  reativar depois de apagar a cobrança de hoje, fromTransaction com dois códigos, teto de 26 MB
- Última gravação conferida: o commit f2fb951. Nele, `npm run fixtures:check` passou três vezes seguidas sem
  diferença (805 testes de gravação, 7 de fluxos, 6 de cobertura e 299 de replay em cada rodada).
- Commit de congelamento: 5027eda (o que trouxe este arquivo). Ele só mudou pastas de lugar: as fixtures de
  conformance/ são as mesmas de f2fb951. O commit seguinte tirou o Electron e o TypeScript de src/main.
- Gravado com Node 24.22.1 (node:sqlite com SQLite 3.53.4), Vitest 5.1.2 e TypeScript 7.0.2, no Windows 11,
  com TZ=America/Sao_Paulo. Nada nas fixtures depende do fuso (veja conformance/README.md, "Relógio do SQLite").


Como se gravava (histórico)
---------------------------

`npm run fixtures` rodava `node scripts/fixtures.mjs` (aqui: fixtures.mjs). Esse script:
1. apagava o que tinha sido gerado em conformance/, menos README.md, schema.snapshot.txt e files/rust/;
2. rodava o projeto Vitest `record` (as suítes tests/main/ipc*.test.ts, tests/main/backup/{backup,backup-v1,csv}
   .test.ts, tests/core, tests/shared e os golden/transcripts/files .gen.test.ts daqui);
3. rodava `record` de novo com GRAO_FIXTURES_STAGE=flows (backup-flow.gen.test.ts, que copia os arquivos
   nomeados da primeira passada);
4. rodava `record-coverage`: coverage.gen.test.ts (junta os pedaços, grava coverage.json e
   files/manifest.json e confere a cobertura e o teto de 26 MB) e depois replay.gen.test.ts (refaz cada
   roteiro e cada entrada do manifesto em TypeScript).
`npm run fixtures:check` fazia o mesmo e depois `git diff --exit-code` e `git status` em conformance/.

Os caminhos dentro destes arquivos são os de antes da mudança: tests/conformance/ (agora conformance/generator/)
e scripts/fixtures.mjs (agora conformance/generator/fixtures.mjs). Os projetos `record` e `record-coverage`
ficavam no vitest.config.ts e foram tirados de lá. Eram estes (com GRAO_FIXTURES=1):

    {
      extends: true,
      test: {
        name: 'record',
        environment: 'node',
        include: process.env.GRAO_FIXTURES_STAGE === 'flows' ? ['tests/conformance/backup-flow.gen.test.ts'] : [
          'tests/main/ipc.test.ts', 'tests/main/ipc-cards.test.ts', 'tests/core/**/*.test.ts', 'tests/shared/**/*.test.ts',
          'tests/main/backup/backup.test.ts', 'tests/main/backup/backup-v1.test.ts', 'tests/main/backup/csv.test.ts',
          'tests/conformance/golden.gen.test.ts', 'tests/conformance/transcripts.gen.test.ts', 'tests/conformance/files.gen.test.ts'
        ],
        setupFiles: ['tests/conformance/sqlite-clock.setup.ts', 'tests/conformance/record.setup.ts'],
        testTimeout: 120_000
      }
    },
    {
      extends: true,
      test: {
        name: 'record-coverage', environment: 'node',
        include: ['tests/conformance/coverage.gen.test.ts', 'tests/conformance/replay.gen.test.ts'],
        setupFiles: ['tests/conformance/sqlite-clock.setup.ts'], testTimeout: 300_000
      }
    }


O que cada arquivo daqui é
--------------------------

canon.ts                  o retrato canônico do banco (dump), a escrita de JSON estável e as pastas de saída
clock.ts                  o relógio fixo dos canais
sqlite-clock.setup.ts     a função current_timestamp do SQLite trocada pela hora do passo
record.ts                 o gravador: embrulha os canais das suítes e grava cada chamada como passo de roteiro
record.setup.ts           liga o gravador nas suítes de tests/main, tests/core e tests/shared
scenario.ts               o executor dos roteiros escritos à mão
scenarios/*.ts            os roteiros escritos à mão (source "roteiro"), um arquivo por grupo
golden.gen.test.ts        as varreduras dos vetores dourados (LCG, semente 20261208)
transcripts.gen.test.ts   grava os roteiros escritos à mão e os csv-*
files.gen.test.ts         monta os arquivos de backup nomeados (files/named) e o datadir-0.2
backup-flow.gen.test.ts   os fluxos de backup (transcripts/backup-*.json)
coverage.gen.test.ts      junta tudo, grava coverage.json e files/manifest.json e confere a cobertura: canais,
                          códigos, frases (com as listas INJECTION_ONLY, SHELL_ONLY e UNREACHABLE, cada entrada
                          com o motivo), funções com vetor e o teto de 26 MB
replay.gen.test.ts        refazia cada roteiro e cada entrada do manifesto em TypeScript
rust-export.test.ts       importava files/rust/rust-export-v2.grao (exportado pelo Rust) no TypeScript
fixtures.mjs              o antigo scripts/fixtures.mjs

O formato de cada fixture está em conformance/README.md.


Contagens no congelamento
-------------------------

- conformance/ (sem esta pasta generator/): 357 arquivos, 25 227 264 bytes contados em blocos de 4 KB
  (24,06 MB; o teto era 26 MB). 24 737 821 bytes de conteúdo.
- transcripts/: 148 roteiros. 141 são de dados, com 2 482 chamadas de canais de dados, 1 049 retratos e 12 passos
  csv. Os outros 7 são os 6 fluxos de backup (backup-*.json, 161 chamadas e 323 passos) e casca-titlebar.json.
- files/manifest.json: 149 entradas (24 importam, 125 recusadas). files/named/: 95 arquivos. files/rec/: 81.
  files/csv/: 12. files/datadir-0.2/: 4. files/rust/: 1.
- golden/: 11 arquivos, com 27 393 vetores dourados em 54 funções, mais messages.json (as frases fixas).
- coverage.json: os 63 canais com ok > 0 e 31 códigos de erro vistos em recusas gravadas.
- No replay em Rust do commit f2fb951: "141 arquivos, 2482 chamadas, 0 divergências", "6 roteiros, 323 passos,
  161 chamadas, … 0 divergências", "manifesto: 149 arquivos conferidos, 0 divergências" e "colunas: 123 sondas,
  0 divergências".


A prova no sentido contrário (Rust → TypeScript), que não roda mais
-------------------------------------------------------------------

files/rust/rust-export-v2.grao é um backup exportado pelo código Rust (o estado final do roteiro rico-v2,
gravado por `cargo test -p grao-data --test files exporta_para_o_ts -- --ignored` com GRAO_WRITE_RUST_EXPORT=1).
O rust-export.test.ts o importava no TypeScript e conferia que as linhas eram as do último retrato de rico-v2.

- sha256 de files/rust/rust-export-v2.grao:
  d86678cc6f82d5e61a6ac2618df7c034a593b865e7d04781235e9d1030b28935
- `npx vitest run tests/conformance/rust-export.test.ts` passou (1 de 1) no commit f2fb951, o último em que
  o TypeScript existia com este arquivo.

Essa prova não pode mais ser refeita: sem o TypeScript, não há quem importe o arquivo do outro lado. O que fica é
o arquivo com o hash acima. Se um dia o Rust mudar o que exporta, compare com ele à mão.
