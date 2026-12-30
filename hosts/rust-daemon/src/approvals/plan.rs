//! A Start plan decision belongs to one execution. Recovery starts closed again.
use std::sync::{Arc, Mutex};

use anima_core::{DataValue, ToolCall};

use super::{registry::bounded_arguments, risk_class, RiskClass};
use crate::tools::PLAN_TOOL;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Inspecting,
    Reviewing,
    Started,
}

#[derive(Clone, Default)]
pub(crate) struct PlanReview(Option<Arc<Mutex<Phase>>>);

impl PlanReview {
    pub(crate) fn new(enabled: bool) -> Self {
        Self(enabled.then(|| Arc::new(Mutex::new(Phase::Inspecting))))
    }

    pub(crate) fn waiting(&self) -> bool {
        self.0
            .as_ref()
            .is_some_and(|phase| *phase.lock().unwrap_or_else(|p| p.into_inner()) != Phase::Started)
    }

    pub(crate) fn permits(&self, name: &str) -> bool {
        !self.waiting()
            || risk_class(name) == RiskClass::Read
            || matches!(name, PLAN_TOOL | "web_search" | "web_fetch")
    }

    pub(super) fn begin(&self, call: &ToolCall) -> Result<(), &'static str> {
        let valid = matches!(call.args.get("title"), Some(DataValue::String(title)) if !title.trim().is_empty())
            && matches!(call.args.get("steps"), Some(DataValue::Array(steps))
            if (1..=12).contains(&steps.len()) && steps.iter().all(|step| {
                matches!(step, DataValue::Object(fields)
                    if matches!(fields.get("action"), Some(DataValue::String(action)) if !action.trim().is_empty()))
            }));
        if !valid || bounded_arguments(call).1 {
            return Err("Provide a title and 1 to 12 steps with an action each. Keep the whole plan under 16 KiB so the owner can review it.");
        }
        let Some(phase) = &self.0 else {
            return Err("Plan review unavailable");
        };
        let mut phase = phase.lock().unwrap_or_else(|p| p.into_inner());
        if *phase != Phase::Inspecting {
            return Err("A plan has already been submitted. Wait for its decision.");
        }
        *phase = Phase::Reviewing;
        Ok(())
    }

    pub(super) fn finish(&self, started: bool) {
        if let Some(phase) = &self.0 {
            *phase.lock().unwrap_or_else(|p| p.into_inner()) = if started {
                Phase::Started
            } else {
                Phase::Inspecting
            };
        }
    }
}
