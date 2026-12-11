# Conferência à mão

Estas conferências precisam de alguém olhando a tela: os testes automáticos e a fumaça (`npm run smoke`) rodam
com a janela escondida e não alcançam nada disto. O que os testes automáticos cobrem está em
[`tests/LEIAME.md`](../tests/LEIAME.md).

**Onde conferir.** O app instalado e o portátil sempre usam a pasta de dados do usuário do Windows
(`%APPDATA%\grao`): o build de release ignora `GRAO_USER_DATA`. Para não mexer nos dados de verdade, confira
numa **conta de usuário do Windows separada**, só para testes. Se for preciso usar a sua conta, exporte um
backup antes (Configurações › Backup › Exportar backup).

1. **Barra de título no Windows 11.**
   - Barra nativa em `#bdbec2`, com texto escuro `#232326` e título vazio.
   - Vira `#939498` quando uma gaveta ou um modal abre, e `#808084` com "reduzir movimento" (texto `#1f1f22`
     nos dois).
   - No Windows 10 fica a cor do sistema.
   - A faixa do topo da página tem 5 px, então o total parece os 36 px de antes.
2. **Exportar backup.**
   - Diálogo preso à janela, que abre em Documentos com o nome sugerido `grao-backup-AAAA-MM-DD.grao` e o filtro
     "Backup do Grão" (.grao).
   - Um nome digitado sem extensão ainda salva como `.grao` (pode diferir do 0.2).
   - Exportar CSV funciona igual, com o filtro "Planilha CSV" (.csv).
   - Cancelar não muda nada e não mostra erro.
3. **Importar backup.** Diálogo preso à janela, que abre em Documentos, com os filtros "Backup do Grão" (.grao) e
   "Todos os arquivos".
4. **Abrir a pasta.** O Explorer abre na pasta de dados (ou na de cópias), e nenhuma janela de console pisca.
5. **Segunda abertura do app.** A primeira janela vem para a frente (restaurada, se estava minimizada) e com
   foco. Não fica segunda janela nem segundo processo.
6. **Arrastar e clicar.** Arrastar um arquivo para a janela não faz nada. Ctrl+clique ou clique do meio não abre
   nada, e nada abre no navegador.
7. **Caixas de erro na abertura.**
   - Sem o WebView2 Runtime: a caixa "O Grão não conseguiu abrir" com a frase do WebView2, sem janela.
   - Falha inesperada: o mesmo título, com "Algo inesperado aconteceu ao abrir o app. Seus dados não foram
     apagados. Feche e abra o Grão de novo."
8. **Janela inicial.** Só aparece depois que a página carrega (sem clarão branco), centralizada, com 1280×820 e
   no mínimo 1040×680.
9. **Virada do dia.**
   - Com o app aberto depois da meia-noite, a tela muda de dia em cerca de 61 s.
   - Depois de acordar o PC, muda quando a janela ganha foco (ou em até 60 s).
10. **Cópia automática.** `backups/auto-AAAA-MM-DD.db` aparece depois de 1 h com o app aberto, e ao sair, se
    estiver faltando.
11. **macOS** (código nunca compilado aqui): menu Grão / Editar / Janela. Fechar a janela encerra o app
    (diferença declarada).
12. **Linux.** Sem menu, com a barra do sistema.
13. **Desligar ou sair do Windows com o app aberto.** Confira se a cópia da saída (`backups/auto-AAAA-MM-DD.db`
    do dia, se faltava) é feita. Os dados ficam seguros de um jeito ou de outro: cada mudança já está gravada no
    banco quando a tela confirma.
14. **"Há dados que o Grão não consegue ler".** Só na conta de testes.
    - Com o Grão fechado, edite o `grao.db` da conta de testes com um programa de SQLite. Por exemplo:
      `UPDATE transactions SET amount_cents = 10.5 WHERE id = (SELECT MIN(id) FROM transactions)`.
    - Ao abrir, o app mostra a tela de recuperação com o título "Há dados que o Grão não consegue ler", a tabela
      (lançamentos) e a linha.
    - **Restaurar** uma cópia feita depois da edição é recusado com "Esta cópia também tem valores…", e nada
      muda. Uma cópia de antes volta os dados e o app abre.
    - **Importar um backup** com o mesmo valor é recusado; um backup bom entra.
    - **Começar do zero** aparece mesmo com cópias na lista. O app abre vazio, e o arquivo antigo fica na pasta
      dos dados como `anterior-….db`.
15. **`grao.log` depois de um erro provocado.** Na conta de testes, provoque o item 14 (ou um backup recusado).
    - `grao.log` está na pasta dos dados, ao lado do `grao.db`, com data e hora em cada linha.
    - O arquivo não tem nenhum valor, descrição ou nome.
    - Nenhum caminho aparece inteiro: só `<dados>\…` ou `…\<nome do arquivo>`. O nome do usuário do Windows não
      aparece.
16. **Janela preta (guarda do WebView2).** Os sintomas relatados: a janela inteira fica preta ao minimizar ou ao
    clicar num botão, e só volta reiniciando o app.
    - Minimize e restaure a janela umas 20 vezes, alternando com Alt+Tab e com o clique na barra de tarefas. A
      página volta pintada todas as vezes.
    - Abra e feche gavetas e modais em sequência rápida, com e sem "reduzir movimento". Nada fica preto.
    - Se ficar preto, anote a hora e abra o `grao.log`. Linhas `webview: …` contam qual processo do WebView2
      caiu e o que o app fez: recarregar a página, reiniciar o app ou só registrar. Linhas `página: …` são erros
      da própria página. Elas trazem só o nome do erro, a mensagem e a pilha, mas confira se não aparece nenhum
      valor ou descrição.
    - Para provocar uma queda de propósito, encerre o processo `msedgewebview2.exe` de renderização do Grão no
      Gerenciador de Tarefas (o de menor memória com `--type=renderer`). A página recarrega sozinha, e o
      `grao.log` ganha `webview: renderização saiu`.
17. **Tema.** Em Configurações › Preferências › Tema:
    - Sistema: troque o Windows entre claro e escuro (Configurações › Personalização › Cores) com o Grão aberto.
      A página, a barra de título (com os botões de minimizar e fechar claros no escuro) e o fundo da janela
      acompanham na hora.
    - Escuro e Claro valem mesmo contra o Windows; fechar e abrir o app não pisca o outro tema.
    - Com gaveta ou modal aberta, a barra escurece junto com o fundo, nos dois temas.
18. **Celular.** Num celular na mesma rede Wi-Fi (só na conta de testes, se possível):
    - Ligar em Configurações › Celular. Na primeira vez, o Windows pergunta sobre o firewall; permitir em redes
      privadas. O QR e o endereço aparecem.
    - Ler o QR: o Grão abre no navegador, com a barra de baixo no lugar do menu. Em Configurações não aparecem
      Backup nem Celular.
    - Lançar no celular: aparece no PC em seguida, e o celular aparece em "Conectados agora". Lançar no PC:
      aparece no celular.
    - Desligar o Wi-Fi do celular, lançar no PC, religar: o celular mostra "Sem conexão…", reconecta sozinho e
      relê o que mudou.
    - "Gerar novo QR": o celular sai e mostra que foi recusado; lendo o QR novo, volta.
    - Desligar o modo celular: o celular mostra "Sem conexão…", e o endereço não abre mais.
19. **Atualização automática.** Só dá para conferir com duas versões publicadas que tenham o atualizador (a
    primeira depois da 0.5.0 e a seguinte), na conta de testes.
    - Com a versão anterior instalada e a nova publicada (não rascunho), abra o app: em uns 10 s, Configurações ›
      Preferências › Atualizações passa por "Procurando…" e "Baixando…", e o aviso "Grão X pronto para instalar"
      aparece no canto de baixo, à direita.
    - **Reiniciar agora:** o instalador abre só com a barra de progresso (sem perguntas), o Grão abre de novo na
      versão nova, e os dados estão lá. Em `backups/` está a cópia do dia (feita antes de instalar).
    - **Depois**, e fechar o app: a barra de progresso do instalador aparece, e o Grão **não** abre de novo
      sozinho. Ao abrir, está na versão nova.
    - Sem internet: nada aparece na tela; o `grao.log` ganha `atualização: não deu para procurar: …`, sem nenhum
      caminho inteiro nem nome de usuário.
    - Com **Atualizar automaticamente** desligado: abrir o app não procura (nada no `grao.log`); **Procurar
      atualizações agora** procura.
    - O **portátil** da versão anterior: "Grão X disponível" com **Baixar**, que abre a página da versão no
      navegador. Nada é instalado.
    - No **celular** (modo celular ligado): nenhum aviso de atualização nem a seção Atualizações.
    - **Linux (AppImage):** "Reiniciar agora" troca o arquivo `.AppImage` no lugar e abre a versão nova.
