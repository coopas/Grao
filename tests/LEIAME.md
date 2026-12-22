# Testes do Grão

O mapa de todos os testes do repositório: onde cada tipo fica, o que prova e como rodar. Os comandos são da raiz
(`npm run cargo -- …` é o `cargo` com o Rust no PATH, rodando em `src-tauri/`).

| Tipo | Onde | Comando |
| --- | --- | --- |
| Regras | `tests/regras/` | `npm test` (projeto `regras`) |
| Telas | `tests/telas/` | `npm test` (projeto `telas`) |
| Ponte | `tests/ponte/` | `npm test` (projeto `ponte`) |
| Repositório | `tests/repositorio/` | `npm test` (projeto `repositorio`) |
| Scripts | `tests/scripts/` | `npm test` (projeto `scripts`) |
| Unidade do Rust | `<módulo>/tests.rs`, ao lado do código, nas duas crates | `npm run test:rust` |
| Conformidade | `src-tauri/crates/grao-data/tests/conformidade/` | `npm run cargo -- test -p grao-data --test conformidade` |
| Banco | `src-tauri/crates/grao-data/tests/banco/` | `npm run cargo -- test -p grao-data --test banco` |
| Desempenho | `src-tauri/crates/grao-data/tests/desempenho/` | `npm run cargo -- test -p grao-data --test desempenho` |
| Fumaça | `scripts/smoke.mjs`, `src-tauri/smoke/smoke.js`, `src-tauri/src/shell/smoke.rs` | `npm run smoke` |
| Diferencial | `tools/diferencial/` | `npm run diferencial -- --seed 1 --n 200` |
| Capturas | `tools/capturas/` | `npm run capturas` |

`npm test` roda os cinco projetos do Vitest; um só: `npx vitest run --project telas`. `npm run test:rust` roda
tudo do Rust (unidade, conformidade, banco e desempenho). A integração contínua roda os dois, o `typecheck`, o
clippy e o `cargo fmt --check` no Windows e no Linux, e a fumaça só no Windows.

## TypeScript (Vitest)

Um projeto por pasta, em `vitest.config.ts`. Pasta nova de testes entra lá, senão não roda.

- **`regras/`**: as regras puras que as telas usam, sem DOM. `core/` testa `src/core` (saldos, cartões, ciclo da
  fatura, parcelas, recorrência, resumos, dias úteis e planejamento; `fixtures.ts` é o cenário comum; os vetores do
  rendimento, dos dias úteis e da recorrência no dia útil são os mesmos dos testes do Rust), `shared/` testa `src/shared` (datas,
  dinheiro, validação). Uma falha aqui é uma conta errada na tela.
- **`telas/`**: as telas e os componentes de `src/renderer`, em jsdom, com um `window.grao` de mentira montado em
  cada arquivo. As subpastas seguem `src/renderer`: `screens/`, `features/` e `ui/`; na raiz ficam o `App` e o
  relógio do dia (`today`, `today-aviso`). `features/Atualizacoes.test.tsx` confere a atualização automática na
  tela: a seção de Preferências, o aviso "pronto para instalar" (Reiniciar agora / Depois), o portátil que só
  avisa, o app de desenvolvimento que não procura e o celular, que não mostra nada.
- **`ponte/`**: `src/bridge/tauri.ts` com o Tauri de mentira: a forma de `window.grao`, os canais de
  `src/bridge/channels.json` iguais aos de `src/shared/api.ts`, tudo sobre o comando `grao_call`. E a ponte do
  celular, `src/bridge/ws.ts` (`ws.test.ts`), com um WebSocket de mentira: o pareamento, a fila de chamadas, a
  reconexão e quando a tela relê; ela não tem o grupo `update` (a atualização é só do PC).
- **`repositorio/`**: o próprio repositório (nenhum arquivo versionado tem o caminho da pasta do usuário de quem
  roda os testes).
- **`scripts/`**: os scripts de `scripts/` que o lançamento usa: o `latest.json` do atualizador
  (`latest-json.mjs`: a versão da tag, as notas, a data, as duas plataformas com o endereço e a assinatura) e a
  conferência das assinaturas minisign (`updater-sig.mjs`), com uma chave de teste gerada na hora (a chave de
  verdade nunca entra num teste). E que a chave pública do `tauri.conf.json` é a do Grão.
- **`apoio/`**: o preparo do jsdom (`jsdom.ts`), comum às telas e à ponte.

Os tipos são conferidos pelo `npm run typecheck` em dois tsconfig: `tsconfig.node.json` (o que roda no Node, sem
DOM: as configurações, `src/core`, `src/shared`, `regras/` e `repositorio/`; assim as regras provam não depender do
navegador) e `tsconfig.web.json` (a interface, a ponte, `telas/`, `ponte/` e `apoio/`).

`src/shared` e `src/core` guardam os nomes do 0.2 (em Electron), quando eram divididos entre o processo principal
e a tela. Hoje só a interface e os testes os usam, mas os nomes (e os atalhos `@shared` e `@core`) continuam
certos para o que eles são, e trocá-los mexeria em quase todo arquivo sem ganho.

## Rust

**Unidade.** Cada módulo das duas crates (`src-tauri/src`, a casca; `src-tauri/crates/grao-data/src`, os dados) tem
os testes em `<módulo>/tests.rs`, declarado com `#[cfg(test)] mod tests;`: ficam ao lado do código porque usam o
que é privado. Os que precisam de uma falha injetada (renomear, `fsync`, troca do banco) estão aqui, porque os
pontos de falha só existem no teste da própria biblioteca. `src-tauri/src/shell/smoke/tests.rs` refaz em Rust os
passos da fumaça em vários dias, com relógio parado. `src-tauri/src/shell/lan/tests.rs` confere o servidor do
celular: o filtro da rede local, o token, os digests SHA-256, o registro de 30 dias e, de ponta a ponta, um
WebSocket de verdade no `127.0.0.1` (porta livre) que pareia, chama, é recusado no backup e recebe o aviso da
gravação. O acesso da IA tem os seus em `src-tauri/crates/grao-data/src/ai/tests.rs` (as ferramentas, as proteções e o
mapa que obriga todo canal de dados a ter ferramenta ou motivo) e em `src-tauri/src/shell/ai/tests.rs` (a chave, o
protocolo, a pergunta de confirmação e a ponte). `src-tauri/src/shell/update/tests.rs` confere a atualização automática sem ir à rede: quem se atualiza
sozinho (o instalado do Windows, pelo tipo gravado no executável e o desinstalador ao lado; o AppImage) e quem só
avisa (o portátil), que a depuração nunca procura, a preferência em `atualizacao.json`, os estados da procura, a
página da versão e a configuração do `tauri.conf.json`. Em `src-tauri/src/shell/tests.rs`, a instalação só começa
com a cópia do dia feita e o banco fechado, e a saída roda uma vez só.

**Integração do `grao-data`.** Três binários, declarados no `Cargo.toml` da crate, cada um com um `main.rs` que
declara os arquivos do assunto; o apoio comum fica em `tests/comum/`.

- **`conformidade`**: o Rust contra as fixtures congeladas de [`conformance/`](../conformance/README.md),
  gravadas do TypeScript do 0.2. `golden.rs` (vetores das regras), `transcripts.rs` (141 roteiros, 2 482 chamadas,
  com o retrato do banco depois de cada mudança), `backup_flow.rs` (6 fluxos de backup e recuperação, 323 passos),
  `files.rs` (os 149 arquivos `.grao` do manifesto, 24 que importam e 125 recusados com o motivo, as sondas de
  tipo por coluna, a exportação e as cópias automáticas). Uma falha quer dizer que o Rust mudou o que o app
  sempre fez: o erro está no Rust, não na fixture, a não ser que o produto esteja mudando de propósito (veja o
  README das fixtures).
- **`banco`**: conexão, migrações, forma do esquema e retrato canônico (`db.rs`); o texto que o SQLite guarda e
  devolve, as frases das migrações e o `BEGIN` adiado (`db_text.rs`).
- **`desempenho`**: as 9 guardas de volume (`perf.rs`). O número de comandos SQL de cada leitura, da geração das
  contas fixas, da planilha e do backup não cresce com o número de linhas; o limite de relógio é folgado.

## Fumaça

`npm run smoke` é o único jeito de o app rodar num teste: compila em depuração e abre o app de verdade com a janela
escondida, numa pasta descartável (`grao-smoke-*` na pasta temporária), nunca a pasta de dados de verdade. Nenhuma
entrada do sistema, nenhum foco: o passo `tela` anda pela interface com eventos sintéticos do DOM. Os 15 passos,
em ordem:

- `pagina`: a página carregou;
- `recuperacao`: sem tela de recuperação;
- `casca`: a barra de título pela ponte, a recusa da guarda e a frase genérica para um argumento ilegível;
- `conta`, `cartao`, `compra`, `conta-fixa`, `conta-prazo`: cria uma conta, um cartão, uma compra parcelada,
  uma conta fixa e uma com prazo de 3 vezes;
- `fatura`: a prévia e o pagamento da fatura, com os totais do painel antes e depois;
- `exportar`, `apagar`, `importar`: exporta o backup e a planilha, apaga uma parcela e importa o backup (a casca
  recarrega a página);
- `depois`: tudo voltou, e a tela Início mostra os números do cenário;
- `tela`: abre Lançamentos pelo menu e lança um pelo formulário;
- `smoke_done`: o Rust confere por conta própria o que o roteiro diz que fez (`src-tauri/src/shell/smoke.rs`).

Depois, o `scripts/smoke.mjs` confere que a saída do app refez a cópia do dia e fechou o banco, e que nenhum
processo do app sobrou.

Só conferida no Windows (no Linux não se sabe se o WebKitGTK roda a página numa janela que nunca aparece).

## Diferencial

`npm run diferencial -- --seed <n> --n <quantas>` faz o TypeScript do 0.2 (o commit `8475eb0`, numa pasta
temporária) responder sequências aleatórias de chamadas aos canais de dados e refaz cada uma no Rust (o teste
`diferencial_da_pasta_grao_fuzz_dir` do binário `conformidade`). Gera casos que as fixtures não têm; rode depois
de qualquer mudança na camada de dados, com 200 sequências ou mais. Detalhes em
[`tools/diferencial/README.md`](../tools/diferencial/README.md).

## Capturas

`npm run capturas` refaz as imagens de `docs/imagens/` com dados fictícios (`-- --escuro` no tema escuro,
`-- --celular` na tela de um celular): o backend sem janela (o exemplo
`capturas` do Cargo) e um Chromium sem cabeça, sem janela. Não é um teste: não confere nada, só fotografa.
Detalhes em [`tools/capturas/LEIAME.md`](../tools/capturas/LEIAME.md).

## O que não é conferido por teste automático

Precisa de alguém olhando a tela ([`docs/conferencia-manual.md`](../docs/conferencia-manual.md)): as cores da barra
de título, os diálogos de salvar e abrir do sistema, o "Abrir a pasta", a segunda abertura do app trazendo a
primeira janela para a frente, as caixas de erro da abertura (inclusive a de WebView2 faltando), a virada do dia
com o app aberto e a cópia automática de hora em hora; arrastar um arquivo para a janela, Ctrl+clique e clique do
meio não fazem nada; a janela inicial aparece só depois de a página carregar, centralizada, com 1280×820 e no
mínimo 1040×680; e fechar o app pelo desligamento ou pela saída do Windows. O segundo plano: o ícone perto do relógio e o menu
dele, a janela que volta pintada, "Abrir com o Windows" depois de reiniciar o computador (os testes usam uma
inicialização de mentira e nunca tocam o registro) e o estado no Gerenciador de Tarefas. O acesso da IA: um programa
de IA de verdade conectado (os testes falam o protocolo com o servidor e com a ponte, mas sem o executável), a pergunta
de confirmação na tela dele e a ponte abrindo o Grão fechado só no ícone. Também à mão: a janela preta (a
guarda do WebView2), o tema seguindo o Windows ao vivo e o modo celular num aparelho de verdade (o firewall do
Windows, a página servida pelo executável, o QR). E a atualização automática de ponta a ponta (procurar no
GitHub, baixar, conferir a assinatura, instalar e abrir de novo): nenhum teste vai à rede nem roda um instalador, e
ela só pode ser conferida com duas versões publicadas que tenham o atualizador. Também não foram conferidos à mão
o AppImage, nem nada no macOS.
