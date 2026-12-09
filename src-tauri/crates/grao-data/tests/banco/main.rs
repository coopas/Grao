//! O banco: conexão, migrações, forma do esquema e retrato canônico ([`db`]), e o texto que o SQLite guarda e
//! devolve, as frases das migrações e o `BEGIN` adiado ([`db_text`]), conferidos com o esquema e os arquivos
//! congelados de `conformance/`.

#[path = "../comum/mod.rs"]
mod comum;

mod db;
mod db_text;
