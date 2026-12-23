//! As caixinhas, o "Meu mês" e o CDI para a IA. As contas são as dos canais das telas: aqui só se escolhe o canal, se
//! recusa o que falta e se escreve a frase da prévia. Toda gravação mostra a prévia antes.

use super::money::brl;
use super::{Cx, Done, Fail, Outcome};
use crate::shared::dates::add_days;
use serde_json::{json, Map, Value};

/// Só os campos `keys` de `args`, para um canal que recusa campo desconhecido.
fn pick(args: &Value, keys: &[&str]) -> Value {
    let mut out = Map::new();
    for k in keys {
        if !args[*k].is_null() {
            out.insert((*k).into(), args[*k].clone());
        }
    }
    Value::Object(out)
}

fn wrong(message: &str) -> Fail {
    Fail::new(message).code("argumentos")
}

/// As consultas e simulações; `None`: a ferramenta não é daqui.
pub fn read(cx: &Cx, name: &str, args: &Value) -> Option<Done> {
    Some(match name {
        "listar_investimentos" => overview(cx, args),
        "detalhar_caixinha" => detail(cx, args),
        "resumo_mensal" => cx.call("grao:month.summary", json!([args["horizon"]])),
        "consultar_cdi" => cdi(cx, args),
        "simular_resgate" => cx.call(
            "grao:investments.simulate",
            json!([pick(
                args,
                &["accountId", "date", "want", "amountCents", "lotOrder"]
            )]),
        ),
        "simular_meta" => cx.call(
            "grao:investments.simulateGoal",
            json!([pick(
                args,
                &[
                    "accountId",
                    "goalCents",
                    "goalDate",
                    "monthlyCents",
                    "annualPct"
                ]
            )]),
        ),
        _ => return None,
    })
}

fn overview(cx: &Cx, args: &Value) -> Done {
    let mut all = cx.call("grao:investments.overview", json!([]))?;
    all["alerts"] = cx.call("grao:investments.alerts", json!([]))?;
    if !args["accountId"].is_null() {
        for list in ["positions", "closed", "loose", "plans"] {
            if let Some(items) = all[list].as_array_mut() {
                items.retain(|i| i["accountId"] == args["accountId"]);
            }
        }
    }
    Ok(all)
}

fn detail(cx: &Cx, args: &Value) -> Done {
    let mut d = cx.call(
        "grao:investments.detail",
        json!([args["accountId"], args["page"].as_i64().unwrap_or(1) - 1]),
    )?;
    if !args["range"].is_null() {
        d["curve"] = cx.call(
            "grao:investments.curve",
            json!([args["accountId"], args["range"]]),
        )?;
    }
    Ok(d)
}

fn cdi(cx: &Cx, args: &Value) -> Done {
    let to = args["to"].as_str().unwrap_or(&cx.today);
    let from = args["from"]
        .as_str()
        .map_or_else(|| add_days(&cx.today, -30), str::to_string);
    let rates = cx.call("grao:rates.list", json!([from, to]))?;
    Ok(json!({ "status": cx.call("grao:rates.status", json!([]))?, "rates": rates }))
}

/// As gravações, na prévia (desfeita) e na confirmação; `None`: a ferramenta não é daqui.
pub fn write(cx: &Cx, name: &str, args: &Value) -> Option<Done<Outcome>> {
    Some(match name {
        "salvar_plano_aporte" => plan(cx, args),
        "registrar_aporte" => contribute(cx, args),
        "registrar_resgate" => redeem(cx, args),
        "conciliar_investimento" => settle_up(cx, args),
        _ => return None,
    })
}

fn cents(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}

/// Uma gravação que não é exclusão: o desfazer é a reversão do movimento.
fn outcome(message: String, result: Value) -> Outcome {
    Outcome {
        message,
        affected: result.clone(),
        preview: result.clone(),
        result,
        undo: None,
    }
}

fn plan(cx: &Cx, args: &Value) -> Done<Outcome> {
    let id = &args["accountId"];
    let need = |keys: &[&str]| -> Done<()> {
        match keys.iter().find(|k| args[**k].is_null()) {
            Some(k) => Err(wrong(&format!(
                "{}: campo obrigatório nesta ação.",
                k.replace("Cents", "Reais")
            ))),
            None => Ok(()),
        }
    };
    let message = match args["action"].as_str().unwrap_or("salvar") {
        "salvar" => {
            need(&["sourceAccountId", "day", "steps"])?;
            let mut p = pick(
                args,
                &["accountId", "sourceAccountId", "day", "policy", "steps"],
            );
            if p["policy"].is_null() {
                p["policy"] = json!("antes");
            }
            cx.call("grao:contributions.save", json!([p]))?;
            "Salvar o plano de aportes. Nenhum dinheiro é movimentado.".to_string()
        }
        "mudar-mes" => {
            need(&["month", "amountCents"])?;
            let p = pick(args, &["accountId", "month", "amountCents", "following"]);
            cx.call("grao:contributions.setMonth", json!([p]))?;
            format!(
                "Mudar o aporte de {} para {}{}.",
                args["month"].as_str().unwrap_or(""),
                brl(cents(&args["amountCents"])),
                if args["following"] == true {
                    ", e o dos meses seguintes"
                } else {
                    ""
                }
            )
        }
        "adiar" => {
            need(&["month"])?;
            cx.call("grao:contributions.postpone", json!([id, args["month"]]))?;
            "Passar o que falta do aporte deste mês para o seguinte.".to_string()
        }
        _ => {
            cx.call("grao:contributions.remove", json!([id]))?;
            "Tirar o plano de aportes. Os aportes já feitos ficam.".to_string()
        }
    };
    let month = &cx.today[..7];
    let view = cx.call("grao:contributions.list", json!([id, month, 12]))?;
    Ok(outcome(message, view))
}

fn contribute(cx: &Cx, args: &Value) -> Done<Outcome> {
    let mut p = pick(
        args,
        &[
            "accountId",
            "sourceAccountId",
            "amountCents",
            "date",
            "yieldStart",
            "transactionId",
            "allowNegative",
            "note",
            "requestId",
            "expectedVersion",
        ],
    );
    if p["date"].is_null() {
        p["date"] = json!(cx.today);
    }
    let moved = cx.call("grao:investments.contribute", json!([p]))?;
    let message = format!(
        "Registrar o aporte de {} em {}. O Grão só registra: o dinheiro precisa ter saído no banco.",
        brl(cents(&moved["event"]["amountCents"])),
        moved["position"]["name"].as_str().unwrap_or("")
    );
    Ok(outcome(message, moved))
}

fn redeem(cx: &Cx, args: &Value) -> Done<Outcome> {
    let mut p = pick(
        args,
        &[
            "accountId",
            "destAccountId",
            "date",
            "want",
            "amountCents",
            "lotOrder",
            "settledOn",
            "effective",
            "onlyCredit",
            "note",
            "requestId",
            "expectedVersion",
        ],
    );
    if p["date"].is_null() {
        p["date"] = json!(cx.today);
    }
    let moved = cx.call("grao:investments.redeem", json!([p]))?;
    let e = &moved["event"];
    let kept = match (e["iofCents"].as_i64(), e["irCents"].as_i64()) {
        (Some(iof), Some(ir)) => format!(" (IOF {}, IR {})", brl(iof), brl(ir)),
        _ => String::new(),
    };
    let when = match e["state"].as_str() {
        Some("transito") => ", ainda a caminho",
        Some("conciliar") => ", a conciliar",
        _ => "",
    };
    let message = format!(
        "Registrar o resgate de {}: {} na conta{kept}{when}. O Grão só registra: o pedido é feito no banco.",
        moved["position"]["name"].as_str().unwrap_or(""),
        brl(cents(&e["amountCents"])),
    );
    Ok(outcome(message, moved))
}

/// Conferir com o extrato, dizer que um resgate caiu, explicar um que estava a conciliar ou reverter um movimento.
fn settle_up(cx: &Cx, args: &Value) -> Done<Outcome> {
    let event = || -> Done<&Value> {
        Some(&args["eventId"])
            .filter(|v| !v.is_null())
            .ok_or_else(|| wrong("eventId: campo obrigatório nesta ação."))
    };
    match args["action"].as_str().unwrap_or("") {
        "conferir" => {
            if args["accountId"].is_null()
                || args["valueCents"].is_null()
                || args["basis"].is_null()
            {
                return Err(wrong(
                    "accountId, valueReais e basis: campos obrigatórios para conferir.",
                ));
            }
            let mut p = pick(
                args,
                &["accountId", "date", "basis", "valueCents", "reason"],
            );
            if p["date"].is_null() {
                p["date"] = json!(cx.today);
            }
            let r = cx.call("grao:investments.check", json!([p]))?;
            let gap = match r["differenceCents"].as_i64() {
                None => "O Grão não tem uma estimativa na mesma base para comparar".to_string(),
                Some(0) => "O extrato bate com o Grão".to_string(),
                Some(d) if d > 0 => format!("O extrato mostra {} a mais do que o Grão", brl(d)),
                Some(d) => format!("O extrato mostra {} a menos do que o Grão", brl(-d)),
            };
            Ok(outcome(
                format!(
                    "Guardar a conferência de {}. {gap}. Nenhum rendimento é lançado.",
                    brl(cents(&p["valueCents"]))
                ),
                r,
            ))
        }
        "liquidar" => {
            let settled = args["date"].as_str().unwrap_or(&cx.today);
            let mut p = json!({ "eventId": event()?, "settledOn": settled });
            if !args["effective"].is_null() {
                p["effective"] = args["effective"].clone();
            }
            let r = cx.call("grao:investments.settle", json!([p]))?;
            let message = format!(
                "Marcar que o resgate caiu na conta: {}.",
                brl(cents(&r["event"]["amountCents"]))
            );
            Ok(outcome(message, r))
        }
        "conciliar" => {
            event()?;
            let p = pick(
                args,
                &[
                    "eventId",
                    "total",
                    "grossCents",
                    "iofCents",
                    "irCents",
                    "lotOrder",
                    "reason",
                ],
            );
            let r = cx.call("grao:investments.reconcile", json!([p]))?;
            Ok(outcome(
                "Conciliar o resgate com as aplicações de onde ele saiu.".into(),
                r,
            ))
        }
        _ => {
            let reason = args["reason"].as_str().unwrap_or("");
            let r = cx.call(
                "grao:investments.revert",
                json!([event()?, reason, args["expectedVersion"]]),
            )?;
            let message = format!(
                "Reverter o movimento de {}: os lançamentos dele saem e as aplicações voltam ao que eram.",
                brl(cents(&r["event"]["amountCents"]))
            );
            Ok(outcome(message, r))
        }
    }
}
