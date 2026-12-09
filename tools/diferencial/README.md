# Teste diferencial contra o TypeScript do 0.2

As fixtures de `conformance/` são congeladas: provam o Rust contra o que o TypeScript respondeu nos casos
gravados. Este teste gera casos novos a cada semente. Ele pega o TypeScript antigo (o commit `8475eb0`, o
último com `src/main`), faz o app antigo responder sequências aleatórias de chamadas aos canais de dados e
confere que o Rust responde igual, chamada por chamada e tabela por tabela.

```
npm run diferencial -- --seed 1 --n 200 [--steps 45] [--keep]
```

- `--seed`: a semente (a mesma semente dá as mesmas sequências).
- `--n`: quantas sequências. Use **200 ou mais**: com poucas, os caminhos de sucesso dos canais mais raros
  quase não aparecem (com 30, `updateGroup` e `removeGroup` não tiveram nenhum sucesso e `restoreMany` nem foi
  chamado).
- `--steps`: quantos passos cada sequência tem.
- `--keep`: não apaga a pasta temporária no fim e mostra onde ela ficou (para olhar os roteiros).

## Quando rodar

Depois de qualquer mudança na camada de dados (`src-tauri/crates/grao-data`): repositórios, visões, guardas,
geração das contas fixas. Leva alguns minutos com 200 a 300 sequências.

## O que ele faz

1. `git archive 8475eb0` numa pasta temporária do sistema.
2. Liga o `node_modules` do repositório lá dentro por uma junção (Windows) ou um link. A ligação sai no fim,
   antes de a pasta ser apagada.
3. Roda `fuzz.gen.test.ts` (o gerador) com o Vitest dentro da cópia. Ele grava os roteiros no formato de
   `conformance/README.md` na pasta `conformance/transcripts/` **da cópia**. O cache do Vite também fica na
   pasta temporária.
4. Roda o teste Rust `diferencial_da_pasta_grao_fuzz_dir`
   (`src-tauri/crates/grao-data/tests/conformidade/transcripts.rs`, no binário `--test conformidade`) com
   `GRAO_FUZZ_DIR` apontando para os roteiros gravados. Ele refaz cada chamada pelo `call_data` e mostra:
   - as chamadas por canal (aceitas, recusadas, rejeitadas);
   - os retratos conferidos;
   - as divergências.

Nada é gravado na árvore do repositório nem em `conformance/`. Sem `GRAO_FUZZ_DIR`, o teste Rust não faz nada
e diz isso.

## O que uma divergência quer dizer

O Rust respondeu diferente do 0.2 num caso que as fixtures não cobriam: outro resultado, outra frase de erro
ou outras linhas no banco. A regra do projeto vale aqui também: **o Rust está errado**. Corrija o Rust, a não
ser que seja uma diferença declarada em `docs/decisoes-0.3.md`, e aí a nota de lá precisa cobrir o caso.
Guarde o roteiro que divergiu (com `--keep`) para refazer depois da correção.

## Requisitos

- **O histórico completo do git:** um clone raso não tem o commit `8475eb0` (use `git fetch --unshallow`).
- **Um Node com `node:sqlite`** (22.5 ou mais novo).
- **`npm install` feito antes.**
- **O Rust** (o `cargo`, pelo `scripts/with-cargo.mjs`).
