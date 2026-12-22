//! O protocolo MCP sobre as ferramentas de `grao_data::ai`: a lista, as chamadas e o pedido de confirmação à pessoa,
//! quando o cliente sabe perguntar. O mesmo código serve o app (HTTP) e a ponte (entrada e saída padrão).

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use grao_data::ai::{Confirm, Kind, Reply, Tool as Def, INSTRUCTIONS, TOOLS};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ElicitRequest,
    ElicitRequestParams, ElicitResult, ElicitationAction, ElicitationSchema, Implementation,
    InputRequest, InputRequiredResult, ListToolsResult, PaginatedRequestParams, ProtocolVersion,
    ServerCapabilities, ServerConfig, Tool, ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceError};
use serde_json::{json, Value};

/// O nome do código de confirmação nos argumentos.
const CODE: &str = "confirmationCode";
/// O nome da pergunta e do campo dela.
const ASK: &str = "confirmar";
/// Quanto a pessoa tem para responder (menos que a validade do código).
const ASK_TIMEOUT: Duration = Duration::from_secs(4 * 60);
/// Quantas vezes perguntar de novo quando os dados mudam entre a prévia e o sim.
const ASK_AGAIN: usize = 3;

/// Quem executa as ferramentas: o próprio app, ou o app do outro lado da ponte.
pub trait Backend: Send + Sync + 'static {
    /// "Consultar e alterar".
    fn may_write(&self) -> bool;
    fn call(&self, name: String, args: Value) -> impl Future<Output = Reply> + Send;
}

pub struct Handler<B> {
    backend: Arc<B>,
    /// Dá para perguntar à pessoa no meio de uma chamada (a conexão fica aberta: entrada e saída padrão).
    can_ask: bool,
}

impl<B> Handler<B> {
    pub fn new(backend: Arc<B>, can_ask: bool) -> Handler<B> {
        Handler { backend, can_ask }
    }
}

/// As ferramentas que o nível permite.
pub fn visible(may_write: bool) -> impl Iterator<Item = &'static Def> {
    TOOLS
        .iter()
        .filter(move |t| may_write || t.kind == Kind::Read)
}

fn describe(t: &Def) -> Tool {
    let schema = t.schema().as_object().cloned().unwrap_or_default();
    Tool::new(t.name, t.description(), schema)
        .with_title(t.title)
        .with_annotations(
            ToolAnnotations::new()
                .read_only(t.kind == Kind::Read)
                .destructive(t.kind == Kind::Confirm)
                .open_world(false),
        )
}

fn result(reply: &Reply) -> CallToolResponse {
    let content = vec![ContentBlock::text(reply.value.to_string())];
    if reply.ok {
        CallToolResult::success(content).into()
    } else {
        CallToolResult::error(content).into()
    }
}

fn not_confirmed() -> CallToolResponse {
    result(&Reply {
        ok: true,
        value: json!({ "confirmed": false, "message": "A pessoa não confirmou. Nada foi alterado." }),
        changed: false,
        confirm: None,
    })
}

fn question(confirm: &Confirm) -> ElicitRequestParams {
    let schema = ElicitationSchema::builder()
        .required_bool_with(ASK, |s| s.title("Confirmo"))
        .build()
        .expect("o campo pedido existe");
    ElicitRequestParams::FormElicitationParams {
        meta: None,
        message: format!("Grão: {}", confirm.message),
        requested_schema: schema,
    }
}

/// Um sim de verdade: aceitou e marcou.
fn said_yes(answer: &ElicitResult) -> bool {
    answer.action == ElicitationAction::Accept
        && answer.content.as_ref().is_some_and(|c| c[ASK] == true)
}

fn with_code(args: &Value, code: &str) -> Value {
    let mut args = args.clone();
    if let Some(o) = args.as_object_mut() {
        o.insert(CODE.into(), json!(code));
    }
    args
}

impl<B: Backend> Handler<B> {
    /// O cliente sabe mostrar um formulário à pessoa.
    fn asks_person(context: &RequestContext<RoleServer>) -> bool {
        context
            .client_capabilities()
            .and_then(|c| c.elicitation)
            .is_some_and(|e| e.form.is_some() || e.url.is_none())
    }

    async fn run(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> CallToolResponse {
        let name = request.name.to_string();
        let mut args = request.arguments.map_or_else(|| json!({}), Value::Object);
        // A volta da pergunta (o protocolo novo repete a chamada com a resposta da pessoa).
        if let (Some(code), Some(answers)) = (&request.request_state, &request.input_responses) {
            let yes = answers
                .get(ASK)
                .and_then(|a| serde_json::from_value::<ElicitResult>(a.clone()).ok())
                .is_some_and(|a| said_yes(&a));
            if !yes {
                return not_confirmed();
            }
            args = with_code(&args, code);
        }
        let mut reply = self.backend.call(name.clone(), args.clone()).await;
        let one_shot = context.protocol_version() >= Some(ProtocolVersion::V_2026_07_28);
        if !Self::asks_person(&context) || !(one_shot || self.can_ask) {
            return result(&reply);
        }
        for _ in 0..ASK_AGAIN {
            let Some(confirm) = &reply.confirm else { break };
            if one_shot {
                let ask = InputRequest::Elicitation(ElicitRequest::new(question(confirm)));
                return CallToolResponse::InputRequired(InputRequiredResult::new(
                    Some(BTreeMap::from([(ASK.to_string(), ask)])),
                    Some(confirm.code.clone()),
                ));
            }
            let answer = context
                .peer
                .create_elicitation_with_timeout(question(confirm), Some(ASK_TIMEOUT))
                .await;
            match answer {
                Ok(answer) if said_yes(&answer) => {
                    let args = with_code(&args, &confirm.code);
                    reply = self.backend.call(name.clone(), args).await;
                }
                Ok(_) | Err(ServiceError::Timeout { .. }) => return not_confirmed(),
                // O cliente disse que sabia perguntar e não soube: fica a prévia com o código.
                Err(_) => break,
            }
        }
        result(&reply)
    }
}

impl<B: Backend> ServerHandler for Handler<B> {
    fn get_info(&self) -> ServerConfig {
        let mut info = ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_instructions(INSTRUCTIONS);
        info.server_info = Implementation::new("grao", env!("CARGO_PKG_VERSION"));
        info
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = visible(self.backend.may_write()).map(describe).collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        Ok(self.run(request, context).await)
    }
}
