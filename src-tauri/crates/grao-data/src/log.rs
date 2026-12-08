//! Para onde vão as mensagens de diagnóstico (o que o TS mandava para `console.error`). Sem nada instalado, para a
//! saída de erro. A casca instala um destino ([`set_sink`]) que grava num arquivo pequeno na pasta dos dados: no
//! Windows o app de release não tem console, e sem isso uma falha não deixaria rastro.
//!
//! Regra para quem escreve uma mensagem: nunca o conteúdo de uma linha (valores, descrições, nomes, centavos), nunca
//! SQL com valores; só o tipo do erro, a mensagem do SQLite ou do sistema, o canal, a tabela, ids. Caminhos podem
//! aparecer: o destino da casca troca a pasta do usuário e a pasta dos dados por marcadores antes de gravar.

use std::sync::OnceLock;

static SINK: OnceLock<fn(&str)> = OnceLock::new();

/// Instala o destino (uma vez por processo; as chamadas seguintes são ignoradas e devolvem `false`).
pub fn set_sink(sink: fn(&str)) -> bool {
    SINK.set(sink).is_ok()
}

/// Uma mensagem de diagnóstico. Nunca falha nem entra em pânico por causa do destino.
pub fn report(line: &str) {
    match SINK.get() {
        Some(sink) => sink(line),
        None => eprintln!("{line}"),
    }
}

/// `report!("abertura: {e}")`: o `eprintln!` desta camada.
#[macro_export]
macro_rules! report {
    ($($arg:tt)*) => {
        $crate::log::report(&format!($($arg)*))
    };
}
