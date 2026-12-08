# Conferência à mão

Estas conferências precisam de alguém olhando a tela: os testes automáticos e a fumaça (`npm run smoke`) rodam
com a janela escondida e não alcançam nada disto. Use o app instalado ou o portátil, numa pasta de dados de
teste ou com um backup recente feito antes.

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
