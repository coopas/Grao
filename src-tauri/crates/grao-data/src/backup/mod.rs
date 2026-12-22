//! Porta de `src/main/backup`: os arquivos (temporários, troca atômica, caminhos), a exportação do `.grao`, a
//! planilha, as cópias automáticas, a lista das cópias guardadas, a conferência de um arquivo antes de importar, a
//! importação (o tipo de cada coluna, a reconstrução num banco novo e a troca) e a recuperação.

pub mod auto;
pub mod before_ai;
pub mod columns;
pub mod csv;
pub mod export;
pub mod files;
pub mod import;
pub mod inspect;
pub mod kept;
pub mod rebuild;
pub mod recover;
