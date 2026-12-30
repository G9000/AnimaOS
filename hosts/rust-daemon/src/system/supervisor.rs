//! The link to the `anima` supervisor that started this daemon. The console
//! only talks to the daemon, so `/api/system` relays its status reads and
//! lifecycle actions to the supervisor's control API with the supervisor's
//! bearer token, which the browser never sees.
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{Method, StatusCode};
use tracing::warn;
use zeroize::Zeroizing;

const URL_ENV: &str = "ANIMA_SUPERVISOR_URL";
const TOKEN_ENV: &str = "ANIMA_SUPERVISOR_TOKEN";
/// The token's file, which wins over `TOKEN_ENV`: other processes of the same
/// user can read a process's environment, not a user-only file.
const TOKEN_FILE_ENV: &str = "ANIMA_SUPERVISOR_TOKEN_FILE";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// Where the supervisor's control API is, and the token it expects. No
/// `Debug`: it holds the token.
#[derive(Clone)]
pub(crate) struct SupervisorLink {
    url: String,
    token: Zeroizing<String>,
}

/// The supervisor's answer, status and body as it sent them.
pub(crate) struct Upstream {
    pub(crate) status: StatusCode,
    pub(crate) body: Bytes,
}

/// The supervisor could not be reached, or did not answer in time.
pub(crate) struct Unreachable;

/// The supervisor link read once at startup (`None` when the daemon was not
/// started by a supervisor) and the client that calls it. Shared by the
/// router's clones.
#[derive(Clone)]
pub(crate) struct SupervisorRelay {
    link: Option<SupervisorLink>,
    client: reqwest::Client,
}

impl SupervisorRelay {
    /// Configured only when both `ANIMA_SUPERVISOR_URL` and a token
    /// (`ANIMA_SUPERVISOR_TOKEN_FILE` or `ANIMA_SUPERVISOR_TOKEN`) are set.
    pub(crate) fn from_env() -> Self {
        let read = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        let token = match std::env::var_os(TOKEN_FILE_ENV) {
            Some(path) => std::fs::read_to_string(path)
                .ok()
                .map(|token| token.trim().to_string())
                .filter(|token| !token.is_empty()),
            None => read(TOKEN_ENV),
        };
        match (read(URL_ENV), token) {
            (Some(url), Some(token)) => Self::new(Some((url, token))),
            _ => Self::new(None),
        }
    }

    /// A relay to `(url, token)`; `None` is an unsupervised daemon.
    pub(crate) fn new(link: Option<(String, String)>) -> Self {
        let Some((url, token)) = link else {
            return Self::unsupervised();
        };
        let valid = reqwest::Url::parse(&url)
            .map(|parsed| matches!(parsed.scheme(), "http" | "https"))
            .unwrap_or(false);
        if !valid {
            warn!("{URL_ENV} is not an http(s) URL; the supervisor relay is off");
            return Self::unsupervised();
        }
        // The token goes only to the supervisor: no system proxy sees it and
        // a redirect is the supervisor's answer, not something to follow.
        let client = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build();
        match client {
            Ok(client) => Self {
                link: Some(SupervisorLink {
                    url: url.trim_end_matches('/').to_string(),
                    token: Zeroizing::new(token),
                }),
                client,
            },
            Err(error) => {
                warn!(%error, "the supervisor relay is off: its HTTP client could not be built");
                Self::unsupervised()
            }
        }
    }

    pub(crate) fn unsupervised() -> Self {
        Self {
            link: None,
            client: reqwest::Client::new(),
        }
    }

    pub(crate) fn is_supervised(&self) -> bool {
        self.link.is_some()
    }

    /// `GET /v1/status`.
    pub(crate) async fn status(&self) -> Result<Upstream, Unreachable> {
        self.send(Method::GET, "/v1/status", None).await
    }

    /// `POST /v1/actions/{action}` with the owner's action options.
    pub(crate) async fn action(
        &self,
        action: &str,
        force: bool,
        expected_version: Option<String>,
    ) -> Result<Upstream, Unreachable> {
        let mut body = serde_json::json!({ "force": force });
        if let Some(version) = expected_version {
            body["expectedVersion"] = version.into();
        }
        self.send(Method::POST, &format!("/v1/actions/{action}"), Some(body))
            .await
    }

    /// `PUT /v1/autostart` with `{ "enabled": enabled }`. A supervisor from
    /// before that route answers `404`.
    pub(crate) async fn set_autostart(&self, enabled: bool) -> Result<Upstream, Unreachable> {
        let body = serde_json::json!({ "enabled": enabled });
        self.send(Method::PUT, "/v1/autostart", Some(body)).await
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<Upstream, Unreachable> {
        let link = self.link.as_ref().ok_or(Unreachable)?;
        let url = format!("{}{path}", link.url);
        let mut request = self.client.request(method, url);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .bearer_auth(link.token.as_str())
            .send()
            .await
            .map_err(unreachable)?;
        let status =
            StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let body = response.bytes().await.map_err(unreachable)?;
        Ok(Upstream { status, body })
    }
}

fn unreachable(error: reqwest::Error) -> Unreachable {
    warn!(error = %error.without_url(), "the supervisor did not answer");
    Unreachable
}
