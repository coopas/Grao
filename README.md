# Grão

Finanças pessoais no seu computador: contas, lançamentos, cartões de crédito com faturas e
parcelas, contas fixas, calendário do mês, resumo do mês e backup. Tudo fica salvo localmente; o
app não usa a internet.

## Rodar em desenvolvimento

Precisa do Node 24 (ou mais novo) e do npm.

```bash
npm install
npm run dev
```

Se o `npm run dev` reclamar que o Electron não está instalado ("Electron failed to install
correctly"), o download do Electron não aconteceu durante o `npm install`. Rode:

```bash
node node_modules/electron/install.js
```

Outros comandos úteis:

| Comando | O que faz |
| --- | --- |
| `npm test` | roda os testes |
| `npm run typecheck` | confere os tipos |
| `npm run build` | compila o app em `out/` |

## Gerar o instalador e o executável portátil (Windows)

```bash
npm install
npm run dist
```

Os arquivos saem em `dist/`:

- `Grao-<versão>-instalador.exe` (por exemplo `Grao-0.2.0-instalador.exe`): instala o Grão no Windows, com atalho na área de trabalho
  e no menu Iniciar.
- `Grao-<versão>-portatil.exe`: abre sem instalar (bom para um computador onde você não quer
  ou não pode instalar). O que vai com ele é só o programa: os dados continuam gravados em cada
  computador, na pasta de dados (veja abaixo). Para levar os seus dados, use um backup `.grao`.

`npm run dist:dir` gera só a pasta `dist/win-unpacked/` (o app já montado, sem instalador),
que é mais rápido para testar.

O ícone sai de `assets/art/logo/app-icon.png`; o `npm run dist` gera os arquivos de ícone em
`build/` sozinho. Sem essa imagem, o pacote usa o ícone padrão do Electron.

### Aviso do Windows na primeira vez

O Grão não é assinado digitalmente (assinatura custa um certificado pago). Por isso, na primeira
vez que abrir o instalador ou o portátil, o Windows pode mostrar "O Windows protegeu o
computador" (SmartScreen). Clique em **Mais informações** e depois em **Executar assim mesmo**.

## Onde ficam os dados

Os dados ficam no arquivo `grao.db`, na pasta de dados do Grão:

```
C:\Users\<seu usuário>\AppData\Roaming\grao\
```

Essa pasta é a mesma para o app instalado, para o portátil e para o `npm run dev`. Para abri-la
pelo app: **Configurações › Backup › Abrir a pasta**. Desinstalar o Grão não apaga essa pasta.

## Backup

- **Exportar:** Configurações › Backup › Exportar backup. Gera um arquivo `.grao` com todos os
  seus dados. Guarde num lugar seguro (pendrive, nuvem).
- **Importar:** Configurações › Backup › Importar backup. Antes de substituir, o Grão guarda uma
  cópia dos dados atuais (`backups/pre-importacao-*.db`; ficam as 7 mais recentes). Um backup da
  versão anterior do Grão é atualizado ao importar; um backup feito numa versão mais nova é recusado
  (atualize o app para abri-lo): um backup de uma versão anterior abre nesta, o contrário não. Do
  backup só entram os dados: eles são copiados para um banco novo, com as regras desta versão; um
  backup com dados que essas regras não aceitam é recusado inteiro, sem mudar nada.
- **Cópias automáticas:** uma por dia, ao abrir o app, na pasta `backups` ao lado do `grao.db`.
  O Grão mantém as 7 mais recentes.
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

## Pasta de dados alternativa (desenvolvimento)

Para testar sem mexer nos seus dados, rode o `npm run dev` com a variável de ambiente
`GRAO_USER_DATA` apontando para outra pasta. Ela só vale fora do pacote: o app instalado e o
portátil sempre usam a pasta de dados de verdade. No PowerShell:

```powershell
$env:GRAO_USER_DATA = "C:\temp\grao-teste"
npm run dev
```
