use super::*;
use serde_json::json;

fn refused<T: std::fmt::Debug>(r: Res<T>) -> String {
    match r {
        Err(AppError::Guard(m)) => m,
        other => panic!("esperava recusa da guarda, veio {other:?}"),
    }
}

fn tx(extra: Value) -> Value {
    let mut base = json!({
        "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 1000,
        "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 2
    });
    for (k, v) in extra.as_object().unwrap() {
        base[k] = v.clone();
    }
    base
}

fn rec(extra: Value) -> Value {
    let mut base = json!({
        "kind": "despesa", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 1,
        "description": "Aluguel", "unit": "mes", "every": 1, "startDate": "2026-12-10", "endDate": null,
        "auto": false, "amountCents": 5000
    });
    for (k, v) in extra.as_object().unwrap() {
        base[k] = v.clone();
    }
    base
}

#[test]
fn chave_interna_e_chave_desconhecida_sao_recusadas() {
    for k in [
        "interno.proximoGrupoParcelas",
        "qualquer",
        "interno.ultimaConta",
    ] {
        assert_eq!(
            refused(setting_key(Some(&json!(k)))),
            "Dados inválidos: chave de configuração."
        );
    }
    assert_eq!(
        setting_key(Some(&json!("ultimaConta"))).unwrap(),
        "ultimaConta"
    );
    // Mesmo se uma chave interna entrar na lista por engano.
    let keys = ["ultimaConta", "interno.proximoGrupoParcelas"];
    assert_eq!(
        refused(setting_key_in(
            Some(&json!("interno.proximoGrupoParcelas")),
            &keys
        )),
        "Dados inválidos: chave de configuração."
    );
    assert!(setting_key_in(Some(&json!("ultimaConta")), &keys).is_ok());
    // Não texto e texto longo demais: a frase do `str`, antes da lista.
    assert_eq!(
        refused(setting_key(Some(&json!(1)))),
        "Dados inválidos: chave."
    );
    assert_eq!(refused(setting_key(None)), "Dados inválidos: chave.");
    assert_eq!(
        refused(setting_key(Some(&json!("a".repeat(65))))),
        "Dados inválidos: chave."
    );
    assert_eq!(
        refused(setting_value(Some(&json!("é".repeat(4001))))),
        "Dados inválidos: valor."
    );
    assert_eq!(
        setting_value(Some(&json!("é".repeat(4000)))).unwrap().len(),
        8000
    );
}

#[test]
fn chaves_a_mais_sao_ignoradas_menos_nas_opcoes_do_calendario() {
    let a = account_input(Some(&json!({
        "name": "Conta", "type": "corrente", "initialBalanceCents": 10, "id": 99, "archived": true,
        "constructor": 1, "__proto__": {"x": 1}, "toString": "y"
    })))
    .unwrap();
    assert_eq!(a.name, "Conta");
    let p = card_patch(Some(&json!({ "extra": 1, "name": "X" }))).unwrap();
    assert_eq!(p.name.as_deref(), Some("X"));
    assert_eq!(
        tx_filter(Some(&json!({ "page": 3 }))).unwrap(),
        TxFilter::default()
    );
    assert!(!calendar_options(None).unwrap());
    assert!(!calendar_options(Some(&json!({}))).unwrap());
    assert!(calendar_options(Some(&json!({ "days": true }))).unwrap());
    for bad_opts in [
        json!({ "days": true, "x": 1 }),
        json!({ "dias": true }),
        json!(null),
        json!([]),
        json!(true),
    ] {
        assert_eq!(
            refused(calendar_options(Some(&bad_opts))),
            "Dados inválidos: opções do calendário.",
            "{bad_opts}"
        );
    }
    assert_eq!(
        refused(calendar_options(Some(&json!({ "days": null })))),
        "Dados inválidos: dias."
    );
}

#[test]
fn numero_inteiro_e_o_que_o_js_chama_de_safe_integer() {
    let ok = |v: Value| int(Some(&v), "valor").ok();
    assert_eq!(ok(json!(1.0)), Some(1));
    assert_eq!(ok(serde_json::from_str("1e3").unwrap()), Some(1000));
    assert_eq!(ok(serde_json::from_str("-0").unwrap()), Some(0));
    assert_eq!(ok(serde_json::from_str("-0.0").unwrap()), Some(0));
    assert_eq!(
        ok(json!(9_007_199_254_740_991_i64)),
        Some(9_007_199_254_740_991)
    );
    assert_eq!(
        ok(json!(-9_007_199_254_740_991_i64)),
        Some(-9_007_199_254_740_991)
    );
    for v in [
        json!(1.5),
        json!(9_007_199_254_740_992_i64),
        json!(-9_007_199_254_740_992_i64),
        json!(u64::MAX),
        serde_json::from_str("1e300").unwrap(),
        json!("1"),
        json!(true),
        json!(null),
        json!([1]),
    ] {
        assert_eq!(
            refused(int(Some(&v), "valor")),
            "Dados inválidos: valor.",
            "{v}"
        );
    }
    assert_eq!(refused(int(None, "valor")), "Dados inválidos: valor.");
    // `id`: o mesmo, e ≥ 1.
    assert_eq!(id(Some(&json!(1.0)), "identificador").unwrap(), 1);
    for v in [
        json!(0),
        json!(-3),
        json!(1.2),
        json!("1"),
        json!(9_007_199_254_740_992_i64),
    ] {
        assert_eq!(
            refused(id(Some(&v), "identificador")),
            "Dados inválidos: identificador.",
            "{v}"
        );
    }
    // `num` (saldo) aceita quebrado; texto e booleano não são números.
    assert_eq!(num(Some(&json!(1.5)), "saldo").unwrap(), 1.5);
    assert_eq!(
        refused(num(Some(&json!("1")), "saldo")),
        "Dados inválidos: saldo."
    );
    // `direction`: o número 1 ou -1, em qualquer forma.
    assert_eq!(direction(Some(&json!(-1.0))).unwrap(), -1);
    assert_eq!(
        refused(direction(Some(&json!("1")))),
        "Dados inválidos: direção."
    );
    assert_eq!(
        refused(direction(Some(&json!(2)))),
        "Dados inválidos: direção."
    );
}

#[test]
fn vetores_que_o_tipo_rust_nao_representa_sao_recusados_pela_guarda() {
    // Os 20 de `VALIDATE_SKIPPED` (tests/conformidade/golden.rs) chegam à ponte assim; a guarda recusa antes.
    let t = |extra| refused(transaction_input(Some(&tx(extra))));
    assert_eq!(t(json!({ "amountCents": 1.5 })), "Dados inválidos: valor.");
    assert_eq!(
        t(json!({ "installments": 1.5 })),
        "Dados inválidos: parcelas."
    );
    assert_eq!(
        t(json!({ "installments": null })),
        "Dados inválidos: parcelas."
    );
    assert_eq!(t(json!({ "kind": "x" })), "Dados inválidos: tipo.");
    let r = |extra| refused(recurrence_input(Some(&rec(extra))));
    assert_eq!(r(json!({ "amountCents": 1.5 })), "Dados inválidos: valor.");
    assert_eq!(r(json!({ "every": 2.5 })), "Dados inválidos: frequência.");
    assert_eq!(r(json!({ "unit": "mês" })), "Dados inválidos: frequência.");
    assert_eq!(r(json!({ "kind": "x" })), "Dados inválidos: tipo.");
    let card = |extra: Value| {
        let mut c = json!({ "name": "C", "limitCents": 1000, "closingDay": 10, "dueDay": 20, "payAccountId": null });
        for (k, v) in extra.as_object().unwrap() {
            c[k] = v.clone();
        }
        refused(card_input(Some(&c)))
    };
    assert_eq!(
        card(json!({ "limitCents": 1.5 })),
        "Dados inválidos: limite."
    );
    assert_eq!(
        card(json!({ "closingDay": 10.5 })),
        "Dados inválidos: dia de fechamento."
    );
    assert_eq!(
        card(json!({ "dueDay": 2.5 })),
        "Dados inválidos: dia de vencimento."
    );
    let account = |t: &str| {
        refused(account_input(Some(
            &json!({ "name": "A", "type": t, "initialBalanceCents": 0 }),
        )))
    };
    assert_eq!(account("cofre"), "Dados inválidos: tipo.");
    for name in [json!(5), json!(null)] {
        assert_eq!(
            refused(category_input(Some(
                &json!({ "name": name, "kind": "despesa" })
            ))),
            "Dados inválidos: nome."
        );
    }
    for m in [
        json!(202612),
        json!(null),
        json!("2026-13"),
        json!("2026-1"),
    ] {
        assert_eq!(refused(month_key(Some(&m), "mês")), "Dados inválidos: mês.");
    }
    let pay = json!({ "cardId": 1, "invoiceId": 1, "accountId": 1, "amountCents": 1.5, "date": "2026-12-01" });
    assert_eq!(
        refused(payment_input(Some(&pay), "2026-12-08")),
        "Dados inválidos: valor."
    );
}

#[test]
fn fatura_tem_tres_estados_e_padroes_dos_campos() {
    let i = transaction_input(Some(&tx(json!({})))).unwrap();
    assert_eq!((i.invoice_month.clone(), i.installments), (None, None));
    assert_eq!((i.description.as_str(), i.notes.as_str()), ("", ""));
    assert!(i.tags.is_empty());
    let i = transaction_input(Some(&tx(json!({ "invoiceMonth": null })))).unwrap();
    assert_eq!(i.invoice_month, Some(None));
    let i = transaction_input(Some(&tx(
        json!({ "invoiceMonth": "2027-01", "description": null }),
    )))
    .unwrap();
    assert_eq!(i.invoice_month, Some(Some("2027-01".to_string())));
    assert_eq!(i.description, "");
    assert_eq!(
        refused(transaction_input(Some(&tx(
            json!({ "invoiceMonth": "2027-1" })
        )))),
        "Dados inválidos: fatura."
    );
    // Etiquetas: `null` não é lista; texto só de espaços não é etiqueta; voltam sem aparar.
    assert_eq!(
        refused(transaction_input(Some(&tx(json!({ "tags": null }))))),
        "Dados inválidos: etiquetas."
    );
    assert_eq!(
        refused(transaction_input(Some(&tx(json!({ "tags": ["  "] }))))),
        "Dados inválidos: etiqueta."
    );
    let i = transaction_input(Some(&tx(json!({ "tags": [" a "] })))).unwrap();
    assert_eq!(i.tags, vec![" a ".to_string()]);
    // Descrição em UTF-16: 1000 emojis são 2000 unidades.
    assert_eq!(
        refused(transaction_input(Some(&tx(
            json!({ "description": "😀".repeat(501) })
        )))),
        "Dados inválidos: descrição."
    );
    // Data fora da faixa dos lançamentos vale em `date` (isISODate), não em `day`.
    assert!(transaction_input(Some(&tx(json!({ "date": "1800-01-01" })))).is_ok());
    assert_eq!(
        refused(day(Some(&json!("1800-01-01")), "data")),
        "Dados inválidos: data."
    );
    // Lista e `null` onde se espera objeto.
    assert_eq!(
        refused(transaction_input(Some(&json!([])))),
        "Dados inválidos: argumento."
    );
    assert_eq!(
        refused(transaction_input(Some(&json!(null)))),
        "Dados inválidos: argumento."
    );
    assert_eq!(
        refused(transaction_input(None)),
        "Dados inválidos: argumento."
    );
}

#[test]
fn lancamento_completo_confere_o_id_primeiro_e_tem_padroes() {
    let mut t = tx(json!({}));
    assert_eq!(
        refused(transaction(Some(&t))),
        "Dados inválidos: identificador."
    );
    t["id"] = json!(5);
    t["kind"] = json!("x");
    assert_eq!(refused(transaction(Some(&t))), "Dados inválidos: tipo.");
    t["kind"] = json!("despesa");
    let r = transaction(Some(&t)).unwrap();
    assert!(!r.invoice_moved);
    assert_eq!((r.installment, r.recurrence), (None, None));
    t["invoiceMoved"] = json!(null);
    assert_eq!(
        refused(transaction(Some(&t))),
        "Dados inválidos: fatura movida."
    );
    t["invoiceMoved"] = json!(true);
    t["installment"] = json!({ "group": 3, "number": 3, "count": 2 });
    assert_eq!(refused(transaction(Some(&t))), "Dados inválidos: parcela.");
    t["installment"] = json!({ "group": 0, "number": 1, "count": 2 });
    assert_eq!(
        refused(transaction(Some(&t))),
        "Dados inválidos: grupo de parcelas."
    );
    t["installment"] = json!({ "group": 3, "number": 1, "count": 2 });
    t["recurrence"] = json!({ "id": 1, "date": "3000-01-01" });
    assert_eq!(
        refused(transaction(Some(&t))),
        "Dados inválidos: data da recorrência."
    );
    t["recurrence"] = json!({ "id": 1, "date": "2026-12-01" });
    assert!(transaction(Some(&t)).is_ok());
    assert_eq!(
        refused(transactions(Some(&json!([])))),
        "Dados inválidos: lançamentos."
    );
    let many = Value::Array(vec![t.clone(); 25]);
    assert_eq!(
        refused(transactions(Some(&many))),
        "Dados inválidos: lançamentos."
    );
}

#[test]
fn pagamento_com_data_futura_e_validacao_e_nao_guarda() {
    let pay = json!({ "cardId": 1, "invoiceId": 2, "accountId": 3, "amountCents": 100, "date": "2026-12-09" });
    match payment_input(Some(&pay), "2026-12-08") {
        Err(AppError::Validation(c)) => assert_eq!(c, vec!["data".to_string()]),
        other => panic!("{other:?}"),
    }
    assert!(payment_input(Some(&pay), "2026-12-09").is_ok());
}

#[test]
fn mudar_o_dia_descarta_o_fim_e_confere_na_ordem_do_ts() {
    let plan = json!({ "lastDate": "2026-12-19", "input": rec(json!({ "endDate": "2027-05-01" })), "steps": [] });
    let m = recurrence_move(Some(&plan)).unwrap();
    assert_eq!(m.input.amount_cents, 5000);
    // `endDate` inválido no `input` também é descartado.
    let plan = json!({ "lastDate": "2026-12-19", "input": rec(json!({ "endDate": "lixo" })), "steps": [] });
    assert!(recurrence_move(Some(&plan)).is_ok());
    // O `input` é conferido antes de `lastDate`.
    let plan = json!({ "lastDate": 1, "input": rec(json!({ "kind": "x" })), "steps": [] });
    assert_eq!(
        refused(recurrence_move(Some(&plan))),
        "Dados inválidos: tipo."
    );
    let plan = json!({ "lastDate": 1, "steps": [] });
    assert_eq!(
        refused(recurrence_move(Some(&plan))),
        "Dados inválidos: nova conta fixa."
    );
    let plan = json!({ "lastDate": "2026-12-19", "input": rec(json!({})) });
    assert_eq!(
        refused(recurrence_move(Some(&plan))),
        "Dados inválidos: valores."
    );
    // `description` não tem padrão; `notes` tem.
    let p = recurrence_patch(Some(&rec(json!({ "notes": null })))).unwrap();
    assert_eq!(p.notes, "");
    let mut r = rec(json!({}));
    r.as_object_mut().unwrap().remove("description");
    assert_eq!(
        refused(recurrence_patch(Some(&r))),
        "Dados inválidos: nome."
    );
}

#[test]
fn desfazer_grande_demais_tem_frase_propria() {
    let big = Value::Array(vec![json!(1); RESTORE_ROWS_MAX + 1]);
    match recurrence_removal(Some(
        &json!({ "recurrence": null, "removed": [], "unlinked": big }),
    )) {
        Err(AppError::Expected { message, codes }) => {
            assert!(message.contains("mais de 5.000 lançamentos"));
            assert_eq!(codes, vec!["desfazer-grande".to_string()]);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        refused(recurrence_removal(Some(
            &json!({ "recurrence": null, "removed": [], "unlinked": [] })
        ))),
        "Dados inválidos: recorrência."
    );
}

#[test]
fn filtro_calendario_e_etiquetas() {
    assert_eq!(tx_filter(Some(&json!(null))).unwrap(), TxFilter::default());
    assert_eq!(
        refused(tx_filter(Some(&json!([])))),
        "Dados inválidos: filtro."
    );
    assert_eq!(
        refused(tx_filter(Some(&json!({ "from": null })))),
        "Dados inválidos: data inicial."
    );
    assert_eq!(
        refused(tx_filter(Some(&json!({ "limit": 0 })))),
        "Dados inválidos: limite."
    );
    assert_eq!(
        tx_filter(Some(&json!({ "offset": 0 }))).unwrap().offset,
        Some(0)
    );
    assert_eq!(
        refused(calendar_range(
            Some(&json!("2026-12-01")),
            Some(&json!("2027-02-01"))
        )),
        "Dados inválidos: período do calendário."
    );
    assert!(calendar_range(Some(&json!("2026-12-01")), Some(&json!("2027-01-31"))).is_ok());
    assert_eq!(
        refused(calendar_range(
            Some(&json!("2026-12-02")),
            Some(&json!("2026-12-01"))
        )),
        "Dados inválidos: período do calendário."
    );
    assert_eq!(
        refused(tag_name(Some(&json!(" ")), "novo nome")),
        "Dados inválidos: novo nome."
    );
    assert_eq!(tag_name(Some(&json!(" a ")), "etiqueta").unwrap(), " a ");
    assert!(!flag(None, "juntar").unwrap());
    assert_eq!(
        refused(flag(Some(&json!(null)), "juntar")),
        "Dados inválidos: juntar."
    );
    assert_eq!(
        refused(period_kind(Some(&json!("ano")))),
        "Dados inválidos: período."
    );
    assert_eq!(
        title_bar_state(Some(&json!("scrim-reduced"))).unwrap(),
        TitleBarState::ScrimReduced
    );
    assert_eq!(
        refused(title_bar_state(Some(&json!("x")))),
        "Dados inválidos: faixa da janela."
    );
    assert_eq!(window_theme(None).unwrap(), WindowTheme::Light);
    assert_eq!(
        window_theme(Some(&json!("dark"))).unwrap(),
        WindowTheme::Dark
    );
    assert_eq!(
        refused(window_theme(Some(&json!("escuro")))),
        "Dados inválidos: tema da janela."
    );
    assert_eq!(
        refused(window_theme(Some(&json!(null)))),
        "Dados inválidos: tema da janela."
    );
}

#[test]
fn preferencia_de_tema() {
    assert_eq!(theme_pref(Some("claro")), Some(WindowTheme::Light));
    assert_eq!(theme_pref(Some("escuro")), Some(WindowTheme::Dark));
    assert_eq!(theme_pref(Some("sistema")), None);
    assert_eq!(theme_pref(Some("roxo")), None);
    assert_eq!(theme_pref(None), None);
}

#[test]
fn caminhos_so_os_guardados() {
    let p = json!("C:/a.grao");
    assert_eq!(
        chosen_path(Some(&p), Some("C:/a.grao")).unwrap(),
        "C:/a.grao"
    );
    assert_eq!(
        refused(chosen_path(Some(&p), None)),
        "Dados inválidos: arquivo escolhido."
    );
    assert_eq!(
        refused(chosen_path(Some(&p), Some("C:/b.grao"))),
        "Dados inválidos: arquivo escolhido."
    );
    let listed = vec!["C:/x.db".to_string()];
    assert_eq!(
        listed_path(Some(&json!("C:/x.db")), &listed).unwrap(),
        "C:/x.db"
    );
    assert_eq!(
        refused(listed_path(Some(&json!(1)), &listed)),
        "Dados inválidos: cópia automática."
    );
}

#[test]
fn filtro_aceita_datas_iso_fora_da_faixa_dos_lancamentos() {
    // `txFilter` confere `from`/`to` com `isISODate`, não com `isTxDate` (ipc-guards.ts:331-332).
    let f = tx_filter(Some(&json!({ "from": "1800-01-01", "to": "3001-01-01" }))).unwrap();
    assert_eq!(f.from.as_deref(), Some("1800-01-01"));
    assert_eq!(f.to.as_deref(), Some("3001-01-01"));
    // Data que não existe continua recusada.
    assert_eq!(
        refused(tx_filter(Some(&json!({ "to": "2026-02-30" })))),
        "Dados inválidos: data final."
    );
}
