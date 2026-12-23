//! Caixinhas e investimentos (migração 6, sem contrapartida no TS): o vínculo de uma conta com uma caixinha, os
//! aportes e resgates, o CDB/RDB por % do CDI, a conferência com o banco, o plano de aportes e o "Meu mês".
//!
//! A regra que manda em tudo: o livro (`transactions`) só guarda dinheiro que andou. Um aporte é UMA transferência;
//! um resgate é a transferência do que estava no livro mais a receita do ganho líquido. Rendimento estimado, imposto
//! estimado e curva são calculados na hora e nunca gravados. O que é gravado são fatos: eventos, lotes, contrato,
//! taxas publicadas e o que o extrato disse.
//!
//! - [`store`]: os tipos e a leitura das tabelas, de uma vez;
//! - [`rates`]: as taxas do CDI (o que falta buscar, a conferência do que chegou, a situação);
//! - [`position`]: quanto vale cada caixinha numa data;
//! - [`link`]: vincular, criar, editar, voltar ao manual e desvincular;
//! - [`moves`]: aportar, reverter, conferir, mudar o percentual e encerrar;
//! - [`redeem`]: simular, registrar, liquidar e conciliar resgates;
//! - [`plan`]: o plano de aportes e as ocorrências de cada mês;
//! - [`month`]: "Meu mês" e o livre para gastar;
//! - [`overview`]: a visão geral, o detalhe e a curva;
//! - [`goal`]: quanto falta por mês e quando chego lá;
//! - [`alerts`]: os avisos.

pub mod alerts;
pub mod goal;
pub mod link;
pub mod month;
pub mod moves;
pub mod overview;
pub mod plan;
pub mod position;
pub mod rates;
pub mod redeem;
pub mod store;

use crate::repo::AppError;

/// Uma recusa com a frase da tela e o código.
pub(crate) fn refuse(code: &str, message: impl Into<String>) -> AppError {
    AppError::Expected {
        message: message.into(),
        codes: vec![code.to_string()],
    }
}

#[cfg(test)]
mod tests;
