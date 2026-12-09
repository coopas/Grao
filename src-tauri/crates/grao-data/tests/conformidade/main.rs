//! Conformidade: o Rust contra as fixtures congeladas de `conformance/` (gravadas do TypeScript do 0.2). Uma falha
//! aqui é uma diferença de comportamento para o que o app sempre fez; o `conformance/README.md` diz o que cada
//! fixture prova e por que nenhuma é regravada.
//!
//! - [`golden`]: os vetores dourados (`conformance/golden/`): texto, datas, validação, regras e backup;
//! - [`transcripts`]: o replay dos roteiros de canais de dados (`conformance/transcripts/`), e o diferencial
//!   (`diferencial_da_pasta_grao_fuzz_dir`, que o `npm run diferencial` chama);
//! - [`backup_flow`]: os fluxos de backup e de recuperação pela entrada única da casca;
//! - [`files`]: os arquivos do manifesto (`conformance/files/`), a exportação, as cópias e os caminhos.

#[path = "../comum/mod.rs"]
mod comum;

mod backup_flow;
mod files;
mod golden;
mod transcripts;
