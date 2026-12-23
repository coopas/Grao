//! Imposto de um CDB ou RDB comum de pessoa física residente: IOF regressivo nos primeiros 30 dias (Decreto
//! 6.306/2007, art. 32 e anexo) e IR regressivo pela idade do lote (Lei 11.033/2004, art. 1º). O RDB segue o CDB no
//! IOF (MP 1.391/2026, art. 5º). É uma ESTIMATIVA: vale o que o extrato da liquidação disser.
//!
//! Mudou a lei: uma regra nova com outro nome, e a antiga continua valendo para o que já foi estimado com ela.

/// A regra em vigor (gravada na caixinha).
pub const TAX_RULE: &str = "pf-renda-fixa-2026";

/// % do ganho que o IOF pode levar, do 1º ao 30º dia.
const IOF: [i64; 30] = [
    96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20,
    16, 13, 10, 6, 3, 0,
];

/// A alíquota do IR em pontos-base, pela idade em dias corridos.
pub fn ir_bp(age: i64) -> i64 {
    match age {
        i64::MIN..=180 => 2250,
        181..=360 => 2000,
        361..=720 => 1750,
        _ => 1500,
    }
}

/// O dia (de idade) em que o imposto cai de novo: cada dia até o 30º, depois 181, 361 e 721.
pub fn next_change(age: i64) -> Option<i64> {
    match age {
        i64::MIN..=29 => Some(30),
        30..=180 => Some(181),
        181..=360 => Some(361),
        361..=720 => Some(721),
        _ => None,
    }
}

/// O que fica retido numa saída.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Taxes {
    pub iof_cents: i64,
    pub ir_cents: i64,
    pub net_cents: i64,
}

/// Divide arredondando para o mais perto (meio sobe); só valores não negativos.
pub(crate) fn div_round(n: i128, d: i128) -> i64 {
    i64::try_from((n + d / 2) / d).unwrap_or(i64::MAX)
}

/// `None`: ganho no mesmo dia da aplicação (idade zero) ou idade negativa; o tratamento vem do extrato.
pub fn taxes(gross_cents: i64, cost_cents: i64, age: i64) -> Option<Taxes> {
    let gain = (gross_cents - cost_cents).max(0);
    if gain == 0 {
        return Some(Taxes {
            iof_cents: 0,
            ir_cents: 0,
            net_cents: gross_cents,
        });
    }
    if age < 1 {
        return None;
    }
    let iof = match usize::try_from(age - 1).ok().and_then(|k| IOF.get(k)) {
        // As duas parcelas têm o mesmo denominador (100): o menor antes de arredondar.
        Some(pct) => div_round(
            (i128::from(gross_cents) * i128::from(age)).min(i128::from(gain) * i128::from(*pct)),
            100,
        ),
        None => 0,
    };
    let base = (gain - iof).max(0);
    let ir = div_round(i128::from(base) * i128::from(ir_bp(age)), 10_000);
    Some(Taxes {
        iof_cents: iof,
        ir_cents: ir,
        net_cents: gross_cents - iof - ir,
    })
}

#[cfg(test)]
mod tests;
