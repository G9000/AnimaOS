//! Request-only tool visibility. Always resolve current grants before selecting schemas.

use std::collections::BTreeSet;
use std::future::Future;

use futures::future::{select, Either};

use super::{prompt_context::PromptContext, AgentConfig, AgentRuntime};

impl AgentRuntime {
    /// Only for reads that may be dropped. Started tools and writes must still settle.
    pub(super) async fn read_for_run<T>(
        &self,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        if let Some(context) = &self.execution_context {
            context.check_live()?;
            return context.observe(work).await;
        }
        let Some(control) = &self.control else {
            return work.await;
        };
        if control.cancel.is_cancelled() {
            return Err(control.cancel.run_error().into());
        }
        match select(std::pin::pin!(work), control.cancel.cancelled()).await {
            Either::Left((result, _)) => result,
            Either::Right(_) => Err(control.cancel.run_error().into()),
        }
    }

    pub(super) async fn request_context(
        &self,
        wrapup: bool,
    ) -> Result<(PromptContext, Option<AgentConfig>), String> {
        let context = match &self.prompt_context {
            Some(source) => source.current(&self.state).await,
            None => PromptContext::default(),
        };
        if let Some(stop) = self.winning_cancel() {
            return Err(stop.run_error().into());
        }
        // Grants can change while assembling context or saving the turn boundary.
        let selected = match &self.model_tool_selector {
            Some(selector) if !wrapup => Some(selector.visible_tool_names_for_request().await),
            _ => None,
        };
        if let Some(stop) = self.winning_cancel() {
            return Err(stop.run_error().into());
        }
        let config = self.request_config(wrapup, selected.as_ref(), &context.withheld_tools);
        Ok((context, config))
    }

    fn request_config(
        &self,
        wrapup: bool,
        selected: Option<&BTreeSet<String>>,
        withheld: &BTreeSet<String>,
    ) -> Option<AgentConfig> {
        let original = &self.state.config;
        if wrapup {
            let mut config = original.clone_with_tools(Vec::new());
            config
                .settings
                .get_or_insert_with(Default::default)
                .max_retries = Some(0);
            return Some(config);
        }
        if selected.is_none() && withheld.is_empty() && self.model_tool_descriptors.is_empty() {
            return None;
        }
        let catalog = original.tools.as_ref()?;
        let visible = |tool: &crate::ToolDescriptor| {
            !withheld.contains(&tool.name)
                && selected.is_none_or(|names| names.contains(&tool.name))
        };
        if self.model_tool_descriptors.is_empty() && catalog.iter().all(visible) {
            return None;
        }
        let tools = catalog
            .iter()
            .filter(|tool| visible(tool))
            .map(|tool| {
                self.model_tool_descriptors
                    .get(&tool.name)
                    .unwrap_or(tool)
                    .clone()
            })
            .collect();
        Some(original.clone_with_tools(tools))
    }
}
