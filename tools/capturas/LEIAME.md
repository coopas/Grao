# Capturas de tela do README

`npm run capturas` gera as imagens de `docs/imagens/` (`inicio.png`, `lancamentos.png`, `cartoes.png`,
`calendario.png`, `contas-fixas.png`) a partir do app de verdade, com **dados fictícios**.

## O que roda

1. `vite build` (o mesmo `npm run build:web`): o renderizador de produção em `out/renderer`.
2. `cargo build --example capturas` (depuração): `servidor.rs`, o `Api` do `grao-data` sem Tauri e sem janela,
   falando pela entrada e saída padrão (uma linha JSON por chamada; nenhuma porta, nenhuma rede).
3. Uma pasta descartável `grao-capturas-*` na pasta temporária do sistema. O servidor recusa qualquer outra pasta
   (fora da temporária, com outro nome ou com algo dentro): a pasta de dados de verdade nunca é aberta.
4. `semente.mjs` grava os dados de demonstração pelos canais de verdade (os mesmos que a tela usa): quatro contas
   (duas com meta), dois cartões, duas compras parceladas, cinco contas fixas (uma delas um empréstimo em 3 vezes),
   duas pessoas que usam o cartão, quatro limites de categoria e uns quarenta e cinco lançamentos inventados.
5. Um Chromium sem cabeça (`navegador.mjs`, protocolo de depuração por cano, sem janela em momento nenhum) abre a
   página com um `window.grao` de mesma forma que `src/bridge/tauri.ts` (gerado de `src/bridge/channels.json`), que
   repassa cada chamada ao servidor. Os cliques no menu são sintéticos, dentro da página: nada de teclado ou mouse
   de verdade.
6. Uma captura por tela (1280×820, a janela padrão do app, em escala 2), PNG com paleta pelo `sharp`.
7. Fecha o navegador e o servidor (só os processos que abriu, pelo PID) e apaga a pasta descartável.

O relógio fica parado em `AGORA` (`capturar.mjs`), no backend e na página: as imagens saem iguais em qualquer dia.
As capturas mostram a página sem a moldura da janela (a barra de título nativa do Windows não existe no navegador
sem cabeça); a faixa de 5 px do topo é a mesma que o app desenha no Windows.

## Celular

`--celular` faz as mesmas cinco imagens na tela de um celular (390×844, toque), em `docs/imagens/celular/` (com
`--escuro`, `celular-escuro/`). A página faz de conta que está ligada ao PC pelo modo celular (`window.graoLan`),
como no aparelho de verdade.

`--revisao <pasta>` é a revisão do celular, fora do repositório: cada tela, rolada até o fim (uma imagem por
altura), e os principais formulários abertos ("Mais", lançar, nova conta, novo cartão, nova conta fixa, nova
pessoa, nova meta, pagar fatura, o dia do calendário), em 390×844 e 360×780, escala 3, nos dois temas, em
`<pasta>/<largura>-<tema>/`. Para uma parte só: `--so 390-claro,360-escuro` e `--roteiros inicio,lancar`;
`--sem-dados` deixa o banco vazio (os estados vazios); `--auditoria` grava, ao lado de cada imagem, um `.json` com
os campos de fonte menor que 16 px, os alvos de toque menores que 40 px e o que passa da largura da tela. Um
roteiro que falha é anotado e a revisão segue. Exemplo: `npm run capturas -- --sem-build --revisao %TEMP%\revisao`.

## Navegador

Qualquer Chromium serve. Na ordem: `GRAO_CAPTURAS_NAVEGADOR` (caminho do executável), o `chrome-headless-shell`
ou o Chromium baixados pelo Playwright (`npx playwright install chromium-headless-shell`), o Chrome ou o Edge
instalados.

## Depois de mudar a tela

Rode `npm run capturas` e confira as cinco imagens antes de fazer o commit delas. `node tools/capturas/capturar.mjs
--sem-build` pula os dois builds (quando só a semente ou o roteiro mudou). Se uma tela mudar de nome no menu, ou o
Cartão Azul deixar de ser aberto pelo nome, ajuste `SHOTS` e `openFirstCard` em `capturar.mjs`.
