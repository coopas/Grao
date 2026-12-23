//! Porta de `src/core`: as regras puras (saldos, ciclo do cartão, parcelas, faturas e abatimentos,
//! recorrência, resumo). Um arquivo por arquivo TS, com os mesmos nomes; nada aqui lê banco nem relógio.
//!
//! Como o JavaScript, para o resultado sair igual:
//! - dinheiro em centavos `i64` (as somas do TS são de inteiros exatos, muito abaixo de 2^53);
//! - datas (`AAAA-MM-DD`) e meses (`AAAA-MM`) comparados como texto. O JS compara por unidades UTF-16 e o
//!   Rust por bytes; as duas ordens só diferem acima de U+E000, e aqui só se comparam datas e meses (ASCII:
//!   o banco grava só `date(x) IS x`, e a ponte confere antes);
//! - todo `Map`/`Set` percorrido para montar uma saída vira `Vec` na ordem de inserção, e toda ordenação é
//!   estável (`sort_by`), com os mesmos critérios e desempates.

pub mod balances;
pub mod business_days;
pub mod cards;
pub mod cycle;
pub mod di;
pub mod installments;
pub mod recurrence;
pub mod summary;
pub mod tax;
