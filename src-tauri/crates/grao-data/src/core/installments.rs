//! Porta de `src/core/installments.ts`: divisão em parcelas e o plano de cada uma.

use super::cycle::add_months_to_key;
use crate::shared::dates::add_months;
use serde::{Deserialize, Serialize};

/// Divide em `count` partes; os centavos que sobram ficam todos na primeira (10001 em 3 = 3335, 3333, 3333).
/// `None` se alguma parte ficaria abaixo de 1 centavo.
pub fn split_installments(total_cents: i64, count: i64) -> Option<Vec<i64>> {
    if count < 1 || total_cents < count {
        return None;
    }
    // `Math.floor` da divisão: aqui os dois são positivos, e a divisão inteira já arredonda para baixo.
    let base = total_cents / count;
    let mut parts = vec![base; usize::try_from(count).ok()?];
    parts[0] += total_cents - base * count;
    Some(parts)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedInstallment {
    pub number: i64,
    pub date: String,
    pub amount_cents: i64,
    pub close_month: String,
}

/// Parcela k: data da compra + (k−1) meses (presa ao fim do mês, sempre a partir da data original) e fatura
/// consecutiva. `None` onde o TS lança `RangeError('Valor menor que o número de parcelas')`.
pub fn plan_installments(
    date: &str,
    total_cents: i64,
    count: i64,
    first_month: &str,
) -> Option<Vec<PlannedInstallment>> {
    let parts = split_installments(total_cents, count)?;
    Some(
        parts
            .into_iter()
            .zip(0i64..)
            .map(|(amount_cents, i)| PlannedInstallment {
                number: i + 1,
                date: add_months(date, i),
                amount_cents,
                close_month: add_months_to_key(first_month, i),
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sobra_toda_na_primeira() {
        assert_eq!(split_installments(10001, 3), Some(vec![3335, 3333, 3333]));
        assert_eq!(split_installments(2, 3), None);
        assert_eq!(split_installments(5, 0), None);
    }

    #[test]
    fn data_sempre_a_partir_da_original() {
        let p = plan_installments("2027-01-31", 30000, 3, "2027-02").unwrap();
        let dates: Vec<&str> = p.iter().map(|i| i.date.as_str()).collect();
        assert_eq!(dates, ["2027-01-31", "2027-02-28", "2027-03-31"]);
        assert_eq!(p[2].close_month, "2027-04");
    }
}
