//! Voice models offered by the local engine host, which runs one at a time.
use reqwest::{redirect::Policy, Client, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use utoipa::ToSchema;

const MAX_LIST: usize = 64 * 1024;
const MAX_MODELS: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveModel {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) detail: String,
    /// Dedicated graphics memory it needs, in GiB.
    pub(crate) memory_gib: u32,
    /// Whether it can send tasks to chat and end the call by voice.
    pub(crate) tasks: bool,
    pub(crate) installed: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, ToSchema)]
pub(crate) struct LiveModels {
    /// Whether this computer turned Live on.
    #[serde(default)]
    pub(crate) enabled: bool,
    pub(crate) active: Option<String>,
    pub(crate) models: Vec<LiveModel>,
}

pub(crate) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'))
}

impl LiveModels {
    fn valid(&self) -> bool {
        let short = |text: &str, max| {
            !text.trim().is_empty()
                && text.chars().count() <= max
                && !text.chars().any(char::is_control)
        };
        self.models.len() <= MAX_MODELS
            && self
                .models
                .iter()
                .all(|m| valid_id(&m.id) && short(&m.name, 60) && short(&m.detail, 160))
            && self
                .active
                .as_deref()
                .is_none_or(|id| self.find(id).is_some())
    }

    fn find(&self, id: &str) -> Option<&LiveModel> {
        self.models.iter().find(|m| m.id == id)
    }
}

fn client(timeout: Duration) -> Option<Client> {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(timeout)
        .build()
        .ok()
}

async fn read(mut response: Response) -> Option<LiveModels> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_LIST {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<LiveModels>(&bytes)
        .ok()
        .filter(LiveModels::valid)
}

/// `None` when the engine runs on its own, without a host to swap models.
pub(super) async fn list(port: u16) -> Option<LiveModels> {
    let response = client(Duration::from_secs(3))?
        .get(format!("http://127.0.0.1:{port}/models"))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    read(response).await
}

/// Loads the requested model and reports whether it can use tools.
pub(super) async fn prepare(port: u16, wanted: Option<&str>) -> Result<bool, &'static str> {
    let Some(list) = list(port).await else {
        // Why: an engine started on its own is the original model, which has tools.
        return match wanted {
            None => Ok(true),
            Some(_) => Err("unavailable"),
        };
    };
    let Some(id) = wanted.or(list.active.as_deref()) else {
        return Err("unavailable");
    };
    let model = list.find(id).filter(|m| m.installed).ok_or("model")?;
    if list.active.as_deref() != Some(id) {
        let status = client(Duration::from_secs(60))
            .ok_or("unavailable")?
            .post(format!("http://127.0.0.1:{port}/select"))
            .json(&json!({ "model": id }))
            .send()
            .await
            .map_err(|_| "unavailable")?
            .status();
        match status {
            StatusCode::OK => {}
            StatusCode::CONFLICT => return Err("busy"),
            StatusCode::NOT_FOUND => return Err("model"),
            _ => return Err("unavailable"),
        }
    }
    Ok(model.tasks)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str) -> LiveModel {
        LiveModel {
            id: id.into(),
            name: "Voice".into(),
            detail: "Local.".into(),
            memory_gib: 10,
            tasks: false,
            installed: true,
        }
    }

    #[test]
    fn only_a_small_plain_list_from_the_engine_host_is_accepted() {
        let list = |active: Option<&str>, models: Vec<LiveModel>| LiveModels {
            enabled: true,
            active: active.map(Into::into),
            models,
        };
        assert!(list(Some("light-4.5"), vec![model("light-4.5")]).valid());
        assert!(list(None, vec![]).valid());
        assert!(!list(Some("gone"), vec![model("light")]).valid());
        assert!(!list(None, vec![model("../light")]).valid());
        assert!(!list(None, vec![model("light"); MAX_MODELS + 1]).valid());
        let mut noisy = model("light");
        noisy.name = "Voice\nmodel".into();
        assert!(!list(None, vec![noisy]).valid());
    }
}
