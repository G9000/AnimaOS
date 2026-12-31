//! Final, request-only history selection. Hosts still own retrieval and
//! compaction. The active input, steering and in-flight tool exchanges are
//! always sent intact, even when they alone exceed the estimate.
use std::borrow::{Borrow, Cow};

use crate::{
    tool_output_pruning::ToolOutputPruning, turn_starts, ContextTokenEstimator, Message,
    ModelGenerateRequest, ToolDescriptor,
};

const TRIM_NOTICE: &str = "Earlier turns were omitted to fit this request. Check available history before relying on missing details or repeating actions.";

/// Reserve space for generation and a small margin for provider formatting.
/// A configured reply limit is reserved in full. With an unknown output limit
/// reserve at most a quarter of a small model's window.
pub fn model_input_budget(window: u64, max_reply: Option<u32>) -> u64 {
    let reply = max_reply.map_or((window / 4).min(4_096), u64::from);
    window.saturating_sub(reply).saturating_sub(window / 20)
}

/// Start of the current user request when only the provider transcript is
/// available (for example, when retrying with a smaller fallback model).
pub fn active_turn_start(messages: &[Message]) -> usize {
    turn_starts(messages).next_back().unwrap_or(0)
}

/// Sizes at the model boundary, after provider context, schema visibility
/// and output projection. These estimates are independent of billed usage.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RequestEstimate {
    pub system_tokens: u64,
    pub tool_tokens: u64,
    pub message_tokens: u64,
    pub omitted_messages: usize,
}

impl RequestEstimate {
    pub fn input_tokens(&self) -> u64 {
        self.system_tokens
            .saturating_add(self.tool_tokens)
            .saturating_add(self.message_tokens)
    }
}

pub struct RequestBudget {
    input_tokens: u64,
    estimator: Box<dyn ContextTokenEstimator + Send + Sync>,
}

/// Positions are stable only in one run's append-only conversation.
pub(crate) struct RunCosts {
    history_len: usize,
    tokens: Option<Vec<Option<u64>>>,
}

impl RunCosts {
    pub(crate) fn new(history_len: usize, budget: Option<&RequestBudget>) -> Self {
        let tokens = budget
            .is_some_and(|b| b.estimator.stable_message_costs())
            .then(Vec::new);
        Self {
            history_len,
            tokens,
        }
    }
}

/// Only the model sees the replacements. All indexes are relative to the
/// selected suffix, in order, with at most one replacement per row.
#[derive(Default)]
pub(crate) struct RequestProjection {
    omitted: usize,
    replacements: Vec<(usize, Message)>,
}

impl RequestProjection {
    pub(crate) fn from_views(
        messages: &[Message],
        views: Vec<Cow<'_, Message>>,
        omitted: usize,
    ) -> Self {
        let replacements = messages
            .iter()
            .zip(views)
            .skip(omitted)
            .enumerate()
            .filter_map(|(index, (original, view))| match view {
                Cow::Borrowed(row) if std::ptr::eq(original, row) => None,
                _ => Some((index, view.into_owned())),
            })
            .collect();
        Self {
            omitted,
            replacements,
        }
    }

    pub(crate) fn into_owned(self, messages: &[Message]) -> Vec<Message> {
        let rows = &messages[self.omitted..];
        let mut selected = Vec::with_capacity(rows.len());
        for (index, view) in self.replacements {
            selected.extend_from_slice(&rows[selected.len()..index]);
            selected.push(view);
        }
        selected.extend_from_slice(&rows[selected.len()..]);
        selected
    }

    fn swap_views(&mut self, rows: &mut [Message]) {
        for (index, view) in &mut self.replacements {
            std::mem::swap(&mut rows[*index], view);
        }
    }

    pub(crate) fn take_from(&mut self, conversation: &mut Vec<Message>) -> Vec<Message> {
        let mut rows = if self.omitted == 0 {
            std::mem::take(conversation)
        } else {
            conversation.split_off(self.omitted)
        };
        self.swap_views(&mut rows);
        rows
    }

    pub(crate) fn restore(mut self, conversation: &mut Vec<Message>, mut rows: Vec<Message>) {
        self.swap_views(&mut rows);
        if self.omitted == 0 {
            *conversation = rows;
        } else {
            conversation.extend(rows);
        }
    }
}

impl RequestBudget {
    pub fn new(
        input_tokens: u64,
        estimator: impl ContextTokenEstimator + Send + Sync + 'static,
    ) -> Self {
        Self {
            input_tokens,
            estimator: Box::new(estimator),
        }
    }

    /// Return the first retained index and exact component estimates for the
    /// projected request. Walk backwards only as far as the first turn that
    /// cannot fit. No decisions are made from a persisted or full tool catalog.
    pub fn estimate<M: Borrow<Message>>(
        &self,
        system: &str,
        messages: &[M],
        tools: &[ToolDescriptor],
        history_len: usize,
    ) -> RequestEstimate {
        self.estimate_by(system, messages, tools, history_len, |_, message| {
            self.estimator.message_tokens(message)
        })
    }

    fn estimate_by<M: Borrow<Message>>(
        &self,
        system: &str,
        messages: &[M],
        tools: &[ToolDescriptor],
        history_len: usize,
        mut cost: impl FnMut(usize, &Message) -> u64,
    ) -> RequestEstimate {
        let estimator = &self.estimator;
        let mut estimate = RequestEstimate {
            system_tokens: if system.is_empty() {
                0
            } else {
                estimator.text_tokens(system)
            },
            tool_tokens: estimator.tool_tokens(tools),
            ..Default::default()
        };
        let (history, active) = messages.split_at(history_len.min(messages.len()));
        estimate.message_tokens = active.iter().enumerate().fold(0u64, |total, (i, m)| {
            total.saturating_add(cost(history.len() + i, m.borrow()))
        });
        let mut end = history.len();
        let mut kept = Vec::new();
        // Index zero includes any leading host context when the full transcript fits.
        for start in turn_starts(history).rev().chain(std::iter::once(0)) {
            if start == end {
                continue;
            }
            let remaining = self.input_tokens.saturating_sub(estimate.input_tokens());
            if remaining == 0 {
                break;
            }
            // Stop tokenizing as soon as one result rules out the entire turn.
            let Some(tokens) = (start..end).rev().try_fold(0u64, |total, i| {
                let next = total.checked_add(cost(i, history[i].borrow()))?;
                (next <= remaining).then_some(next)
            }) else {
                break;
            };
            kept.push((end, tokens));
            estimate.message_tokens = estimate.message_tokens.saturating_add(tokens);
            end = start;
        }
        if end > 0 {
            estimate.system_tokens = estimator.text_tokens(&trimmed_system(system));
            while estimate.input_tokens() > self.input_tokens {
                let Some((next, tokens)) = kept.pop() else {
                    break;
                };
                estimate.message_tokens -= tokens;
                end = next;
            }
        }
        estimate.omitted_messages = end;
        estimate
    }

    /// A smaller copy for a second model with a shorter context window.
    /// Leave the original and its more generous budget available to later attempts.
    pub fn smaller_copy(
        &self,
        request: &ModelGenerateRequest,
        tools: &[ToolDescriptor],
    ) -> Option<ModelGenerateRequest> {
        let active = active_turn_start(&request.messages);
        if active == 0 {
            return None;
        }
        let omitted = self
            .estimate(&request.system, &request.messages, tools, active)
            .omitted_messages;
        (omitted > 0).then(|| ModelGenerateRequest {
            messages: request.messages[omitted..].to_vec(),
            system: trimmed_system(&request.system),
            stable_system_len: request.stable_system_len,
            max_tokens: request.max_tokens,
            temperature: request.temperature,
        })
    }

    /// Project only the retained suffix. Never clone omitted turns or the
    /// original content of replaced tool results into the request.
    pub fn project(
        &self,
        system: &mut String,
        messages: &[Message],
        tools: &[ToolDescriptor],
        history_len: usize,
        pruning: &ToolOutputPruning,
    ) -> (Vec<Message>, RequestEstimate) {
        let (selected, estimate) = self.project_with_views(
            system,
            messages,
            tools,
            &mut RunCosts::new(history_len, None),
            pruning,
            &[],
        );
        (selected.into_owned(messages), estimate)
    }

    pub(crate) fn project_with_views(
        &self,
        system: &mut String,
        messages: &[Message],
        tools: &[ToolDescriptor],
        run: &mut RunCosts,
        pruning: &ToolOutputPruning,
        views: &[(usize, &Message)],
    ) -> (RequestProjection, RequestEstimate) {
        if let Some(tokens) = &mut run.tokens {
            tokens.resize(messages.len(), None);
        }
        let cost = |index: usize, message: &Message| {
            // Projected history, observation hints and shortened views can change
            // between requests, even when the message ID is unchanged.
            if let Some(tokens) = &mut run.tokens {
                if std::ptr::eq(message, &messages[index]) {
                    return *tokens[index]
                        .get_or_insert_with(|| self.estimator.message_tokens(message));
                }
            }
            self.estimator.message_tokens(message)
        };
        let (selected, estimate) = if pruning.eligible.is_empty() && views.is_empty() {
            let estimate = self.estimate_by(system, messages, tools, run.history_len, cost);
            let selected = RequestProjection {
                omitted: estimate.omitted_messages,
                ..Default::default()
            };
            (selected, estimate)
        } else {
            let projected = pruning.project_with_views(messages, views);
            let estimate = self.estimate_by(system, &projected, tools, run.history_len, cost);
            let selected =
                RequestProjection::from_views(messages, projected, estimate.omitted_messages);
            (selected, estimate)
        };
        if estimate.omitted_messages > 0 {
            *system = trimmed_system(system);
        }
        (selected, estimate)
    }
}

fn trimmed_system(system: &str) -> String {
    if system.ends_with(TRIM_NOTICE) {
        system.to_owned()
    } else if system.is_empty() {
        TRIM_NOTICE.into()
    } else {
        format!("{system}\n\n{TRIM_NOTICE}")
    }
}
