# Artes do Grão

Esta pasta guarda as imagens do app. Elas são geradas pelo dono no ChatGPT com os prompts de `docs/assets/grao-prompts-de-imagem.md` e vão embutidas no app ao empacotar.

## Pastas

| Pasta | O que tem | Tamanho |
|---|---|---|
| `logo/` | `app-icon.png` (ícone do app, fundo pastel) e `simbolo.png` (semente sem fundo) | 1024 e 512 |
| `nino/` | `referencia.png` (folha de frente, 3/4 e perfil) e as 12 poses do mascote | 1024 |
| `categorias/` | 24 categorias de despesa e 8 de receita | 512 |
| `contas/` | 5 tipos de conta | 512 |
| `metas/` | 10 ícones de meta | 512 |
| `vazios/` | 6 ilustrações de tela vazia, com o Nino | 1024 |

O tamanho da tabela é o alvo: um arquivo de 512 entregue em 1024×1024 também é aceito, porque o app redimensiona. Todas são PNG com fundo transparente, menos `logo/app-icon.png`. A lista completa de nomes está em `src/shared/art-manifest.ts` e na seção 5 do documento de prompts; os nomes têm de ser exatamente aqueles (minúsculas, sem acento, com hífen).

## Arquivo ausente não quebra o app

Pode faltar qualquer arquivo, ou todos. No lugar de uma arte que não existe, o app mostra um substituto: um círculo pastel com ícone de linha e, para o Nino, um círculo neutro com a inicial. A arte aparece assim que o arquivo é colocado aqui.

## Como colocar uma arte nova

- **Em desenvolvimento:** solte o arquivo na pasta certa e reabra o app.
- **No app instalado:** empacote de novo (um comando). O instalador gerado já leva as artes para qualquer outro computador, por isso elas não entram no backup.

O ícone do executável (`.ico`/`.icns`) é gerado no empacotamento a partir de `logo/app-icon.png`.
