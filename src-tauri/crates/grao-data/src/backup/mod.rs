//! Porta de `src/main/backup`: os arquivos (temporários, troca atômica, caminhos), a exportação do `.grao`, a
//! planilha, as cópias automáticas, a lista das cópias guardadas e a conferência de um arquivo antes de importar.

pub mod auto;
pub mod csv;
pub mod export;
pub mod files;
pub mod inspect;
pub mod kept;
