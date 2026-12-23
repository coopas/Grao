//! Porta de `src/core/balances.ts`: saldo de uma conta e saldo total.

use crate::shared::types::{Account, Transaction, TxKind, TxStatus};

/// Efeito de um lançamento pago sobre uma conta (positivo entra, negativo sai).
pub(crate) fn effect_on(account_id: i64, t: &Transaction) -> i64 {
    let here = t.account_id == Some(account_id);
    match t.kind {
        TxKind::Receita => {
            if here {
                t.amount_cents
            } else {
                0
            }
        }
        TxKind::Despesa => {
            if here {
                -t.amount_cents
            } else {
                0
            }
        }
        TxKind::Transferencia => {
            let mut delta = 0;
            if here {
                delta -= t.amount_cents;
            }
            if t.dest_account_id == Some(account_id) {
                delta += t.amount_cents;
            }
            delta
        }
    }
}

/// Saldo inicial mais os lançamentos pagos com data até `as_of`.
pub fn account_balance(a: &Account, txs: &[Transaction], as_of: &str) -> i64 {
    let mut cents = a.initial_balance_cents;
    for t in txs {
        if t.status == TxStatus::Pago && t.date.as_str() <= as_of {
            cents += effect_on(a.id, t);
        }
    }
    cents
}

/// Soma das contas não arquivadas; transferência com conta arquivada conta só o lado ativo.
pub fn total_balance(accounts: &[Account], txs: &[Transaction], as_of: &str) -> i64 {
    accounts
        .iter()
        .filter(|a| !a.archived)
        .map(|a| account_balance(a, txs, as_of))
        .sum()
}
