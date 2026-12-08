//! A fronteira entre a tela e os dados (`src/main/ipc*.ts`): as guardas dos argumentos ([`guards`]), a tradução
//! de erro em resposta ([`envelope`]) e os canais de dados ([`handlers`]). Os canais de backup ficam para
//! `backup_handlers` (Tarefa 12).

pub mod envelope;
pub mod guards;
pub mod handlers;
