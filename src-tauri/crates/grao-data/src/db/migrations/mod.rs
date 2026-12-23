//! As migrações publicadas. O texto de cada uma fica congelado: mudança de esquema é sempre uma migração nova,
//! com o próximo número (leia o comentário de `MIGRATIONS` em `migrate.rs` antes de mexer).

pub mod m001_init;
pub mod m002_cartoes;
pub mod m003_planejamento;
pub mod m004_guardado;
pub mod m005_banco;
pub mod m006_investimentos;
