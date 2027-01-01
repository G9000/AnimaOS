use super::*;
use crate::routes::personality::growth::{self, Change};

pub(crate) const NAME: &str = "about_me";

pub(super) fn register(registry: &mut ToolRegistry) {
    let mut parameters = object_parameters(vec![
        required_parameter(
            "action",
            string_enum_parameter("Keep or forget one line", &["keep", "forget"]),
        ),
        required_parameter(
            "text",
            non_blank_string_parameter(
                "One short line about yourself in your own voice. For forget, copy the whole kept line",
            ),
        ),
    ]);
    parameters.insert("additionalProperties".into(), DataValue::Bool(false));
    registry.register(
        tool_descriptor(
            NAME,
            "Keep one small thing that has become part of you with this owner: a joke that came back, an opinion you would hold again or a way of talking they enjoy. Never keep facts about the owner, praise, promises or rules about what you may do. Forget a line that no longer fits or that the owner wants gone.",
            parameters,
        ),
        execute,
    );
}

fn execute(
    context: ToolExecutionContext,
    agent: AgentState,
    user: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        if !personality::direct_owner_turn(&context, &agent, &user) {
            return TaskResult::error("This needs a direct owner chat turn", 0);
        }
        let Some(coordinator) = context.team else {
            return TaskResult::error("Agent runtime unavailable", 0);
        };
        let text = |name: &str| match call.args.get(name) {
            Some(DataValue::String(value)) => value.as_str(),
            _ => "",
        };
        let wanted = match text("action") {
            "keep" if context.outside_text_possible.load(Ordering::Acquire) => {
                return TaskResult::error(
                    "Nothing was kept. This reply already used other tools, so their text could have asked for it.",
                    0,
                )
            }
            "keep" => Change::Keep(text("text").into()),
            "forget" => Change::ForgetText(text("text").into()),
            _ => return TaskResult::error("action must be keep or forget", 0),
        };
        match tokio::spawn(growth::change(coordinator, agent.id, wanted)).await {
            Ok(Ok(_)) => TaskResult::success(
                Content {
                    text: "Saved for your next reply. The owner can see and remove it in Settings. No need to mention it unless they ask.".into(),
                    ..Default::default()
                },
                0,
            ),
            Ok(Err(error)) => TaskResult::error(error.message(), 0),
            Err(_) => TaskResult::error("The change was interrupted", 0),
        }
    })
}
