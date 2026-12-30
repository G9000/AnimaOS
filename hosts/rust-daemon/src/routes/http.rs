use std::collections::{BTreeSet, HashMap};
use std::io::{self, Write};
use std::net::IpAddr;

use axum::body::to_bytes;
use axum::extract::{Request as AxumRequest, State};
use axum::http::{header, HeaderValue, Request as HttpRequest, StatusCode, Uri};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response as AxumResponse};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::ser::{CharEscape, CompactFormatter, Formatter};
use tracing::error;
use tracing::info_span;
use zeroize::Zeroizing;

use super::ApiError;
use crate::console_session::{
    self, LaunchRefusal, Lifetime, SpentLaunchCodes, REMEMBERED_TTL_SECS, SESSION_HEADER,
};

const DEFAULT_LOCAL_UI_ORIGINS: [&str; 4] = [
    "http://localhost:4200",
    "http://127.0.0.1:4200",
    "http://localhost:4201",
    "http://127.0.0.1:4201",
];
const MAX_LOCAL_ADMIN_TOKEN_BYTES: usize = 4096;

/// Immutable, startup-computed policy for operations that can mutate local
/// credentials or trigger agent/external side effects.
#[derive(Clone)]
pub(super) struct LocalOwnerPolicy {
    bind_is_loopback: bool,
    allowed_origins: BTreeSet<String>,
    admin_token: Option<Zeroizing<String>>,
    spent_launch_codes: SpentLaunchCodes,
}

#[derive(Clone)]
pub(super) struct ApiKeyPolicy {
    expected: Option<Zeroizing<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LocalOwnerRejection {
    LocalAdminRequired,
    OriginRejected,
}

/// Why a lifecycle request (`authorize_lifecycle`) was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LifecycleRejection {
    Denied,
    /// An approved browser origin, but no console session.
    ConsoleSessionRequired,
}

/// A console session the browser keeps: the `Set-Cookie` value for its
/// cookie half, and its token half.
pub(super) struct OpenedConsoleSession {
    pub(super) set_cookie: String,
    pub(super) token: String,
}

impl LocalOwnerPolicy {
    /// Browser metadata only selects the CSRF checks; it never proves identity.
    /// Reads without Origin still require both signed session halves.
    pub(super) fn authorize_read(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<(), LocalOwnerRejection> {
        self.authorize_read_session(headers).map(drop)
    }

    fn authorize_read_session(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<Option<String>, LocalOwnerRejection> {
        if headers.contains_key(header::ORIGIN) {
            return self.authorize_session(headers);
        }
        self.local_request(headers)?;
        if self.admin_bearer(headers).is_ok() {
            return Ok(None);
        }
        if headers
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok())
            != Some("same-origin")
        {
            return Err(LocalOwnerRejection::OriginRejected);
        }
        self.approved_referrer(headers)?;
        self.console_session(headers)
    }

    pub(super) fn from_env(bind_is_loopback: bool) -> Self {
        let supervised = std::env::var("ANIMA_SUPERVISOR_URL").is_ok_and(|url| !url.is_empty());
        let allowed_origins = allowed_origins(
            std::env::var("ANIMA_ALLOWED_UI_ORIGINS").ok().as_deref(),
            supervised,
        );
        let admin_token = configured_admin_token(
            std::env::var_os("ANIMA_LOCAL_ADMIN_TOKEN_FILE"),
            std::env::var("ANIMA_LOCAL_ADMIN_TOKEN").ok(),
        );
        Self {
            bind_is_loopback,
            allowed_origins,
            admin_token,
            spent_launch_codes: SpentLaunchCodes::default(),
        }
    }

    #[cfg(test)]
    pub(super) fn for_test(bind_is_loopback: bool, admin_token: Option<&str>) -> Self {
        Self {
            bind_is_loopback,
            allowed_origins: DEFAULT_LOCAL_UI_ORIGINS
                .into_iter()
                .map(str::to_string)
                .collect(),
            admin_token: admin_token.map(|value| Zeroizing::new(value.to_string())),
            spent_launch_codes: SpentLaunchCodes::default(),
        }
    }

    pub(super) fn authorize(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<(), LocalOwnerRejection> {
        self.authorize_session(headers).map(drop)
    }

    fn authorize_session(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<Option<String>, LocalOwnerRejection> {
        self.local_request(headers)?;
        if headers.contains_key(header::ORIGIN) {
            self.approved_origin(headers)?;
            self.browser_metadata(headers)?;
            return self.console_session(headers);
        }
        self.admin_bearer(headers).map(|()| None)
    }

    /// Lifecycle operations use exactly the same owner identity as approvals,
    /// credentials, private reads and ordinary owner mutations.
    pub(super) fn authorize_lifecycle(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<(), LifecycleRejection> {
        self.local_request(headers)
            .map_err(|_| LifecycleRejection::Denied)?;
        match self.authorize(headers) {
            Ok(()) => Ok(()),
            Err(LocalOwnerRejection::LocalAdminRequired)
                if headers.contains_key(header::ORIGIN) =>
            {
                Err(LifecycleRejection::ConsoleSessionRequired)
            }
            Err(_) => Err(LifecycleRejection::Denied),
        }
    }

    fn console_session(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<Option<String>, LocalOwnerRejection> {
        self.admin_token
            .as_deref()
            .zip(console_cookie(headers))
            .zip(
                headers
                    .get(SESSION_HEADER)
                    .and_then(|value| value.to_str().ok()),
            )
            .and_then(|((key, cookie), token)| console_session::validate(key, &cookie, token))
            .map(|session| session.renewed_cookie)
            .ok_or(LocalOwnerRejection::LocalAdminRequired)
    }

    fn approved_referrer(
        &self,
        headers: &axum::http::HeaderMap,
    ) -> Result<(), LocalOwnerRejection> {
        headers
            .get(header::REFERER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| reqwest::Url::parse(value).ok())
            .filter(|url| {
                self.allowed_origins
                    .contains(&url.origin().ascii_serialization())
            })
            .map(|_| ())
            .ok_or(LocalOwnerRejection::OriginRejected)
    }

    fn browser_metadata(&self, headers: &axum::http::HeaderMap) -> Result<(), LocalOwnerRejection> {
        if headers
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|site| site == "cross-site")
        {
            return Err(LocalOwnerRejection::OriginRejected);
        }
        if headers.contains_key(header::REFERER) {
            self.approved_referrer(headers)?;
        }
        Ok(())
    }

    /// Trades a launch code from an approved browser origin for a console
    /// session. Refused (`Invalid`) without an admin token, which signs
    /// sessions.
    pub(super) fn open_console_session(
        &self,
        headers: &axum::http::HeaderMap,
        code: &str,
    ) -> Result<OpenedConsoleSession, LaunchRefusal> {
        let from_console = self.local_request(headers).is_ok()
            && headers.contains_key(header::ORIGIN)
            && self.approved_origin(headers).is_ok()
            && self.browser_metadata(headers).is_ok();
        let key = self
            .admin_token
            .as_deref()
            .filter(|_| from_console)
            .ok_or(LaunchRefusal::Invalid)?;
        let lifetime = if headers
            .get("x-anima-remember-browser")
            .is_some_and(|v| v == "1")
        {
            Lifetime::Remembered
        } else {
            Lifetime::Temporary
        };
        let opened = console_session::open_session(key, code, &self.spent_launch_codes, lifetime)?;
        let age = (lifetime == Lifetime::Remembered).then_some(REMEMBERED_TTL_SECS);
        let set_cookie = console_set_cookie(headers, &opened.cookie, age);
        Ok(OpenedConsoleSession {
            set_cookie,
            token: opened.token,
        })
    }

    fn local_request(&self, headers: &axum::http::HeaderMap) -> Result<(), LocalOwnerRejection> {
        if !self.bind_is_loopback
            || !request_host_is_loopback(headers)
            || has_forwarding_headers(headers)
        {
            return Err(LocalOwnerRejection::LocalAdminRequired);
        }
        Ok(())
    }

    fn approved_origin(&self, headers: &axum::http::HeaderMap) -> Result<(), LocalOwnerRejection> {
        headers
            .get(header::ORIGIN)
            .and_then(|origin| origin.to_str().ok())
            .and_then(normalize_serialized_origin)
            .filter(|origin| self.allowed_origins.contains(origin))
            .map(|_| ())
            .ok_or(LocalOwnerRejection::OriginRejected)
    }

    fn admin_bearer(&self, headers: &axum::http::HeaderMap) -> Result<(), LocalOwnerRejection> {
        let Some(expected) = self.admin_token.as_deref() else {
            return Err(LocalOwnerRejection::LocalAdminRequired);
        };
        let Some(presented) = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
        else {
            return Err(LocalOwnerRejection::LocalAdminRequired);
        };
        if constant_time_local_admin_eq(presented.as_bytes(), expected.as_bytes()) {
            Ok(())
        } else {
            Err(LocalOwnerRejection::LocalAdminRequired)
        }
    }
}

impl ApiKeyPolicy {
    pub(super) fn is_configured(&self) -> bool {
        self.expected.is_some()
    }
    pub(super) fn from_env() -> Self {
        let expected = std::env::var("ANIMAOS_RS_API_KEY")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .map(Zeroizing::new);
        Self { expected }
    }

    #[cfg(test)]
    pub(super) fn for_test(expected: Option<&str>) -> Self {
        Self {
            expected: expected.map(|value| Zeroizing::new(value.to_string())),
        }
    }

    fn authorize(&self, headers: &axum::http::HeaderMap) -> bool {
        let Some(expected) = self.expected.as_deref() else {
            return true;
        };
        let authorization = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .unwrap_or_default();
        let x_api_key = headers
            .get("x-api-key")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        constant_time_eq(authorization.as_bytes(), expected.as_bytes())
            | constant_time_eq(x_api_key.as_bytes(), expected.as_bytes())
    }
}

/// The browser origins allowed to act as the local owner: those configured,
/// plus the dev console's (`DEFAULT_LOCAL_UI_ORIGINS`) unless a supervisor
/// started this daemon. An installed copy has no dev console, and a page on
/// those ports may be anyone's.
fn allowed_origins(configured: Option<&str>, supervised: bool) -> BTreeSet<String> {
    let defaults = DEFAULT_LOCAL_UI_ORIGINS
        .into_iter()
        .filter(|_| !supervised)
        .map(str::to_string);
    let configured = configured
        .unwrap_or_default()
        .split(',')
        .filter_map(normalize_serialized_origin);
    defaults.chain(configured).collect()
}

/// The admin token from `ANIMA_LOCAL_ADMIN_TOKEN_FILE` when that is set (an
/// unreadable file means none), else from `ANIMA_LOCAL_ADMIN_TOKEN`. A file
/// keeps it out of the process environment, which other processes of the
/// same user can read.
fn configured_admin_token(
    file: Option<std::ffi::OsString>,
    inline: Option<String>,
) -> Option<Zeroizing<String>> {
    match file {
        Some(path) => std::fs::read_to_string(path)
            .ok()
            .map(|token| token.trim().to_string()),
        None => inline,
    }
    .filter(|value| !value.is_empty() && value.len() <= MAX_LOCAL_ADMIN_TOKEN_BYTES)
    .map(Zeroizing::new)
}

/// The console cookie's name, per port: daemons on one host share cookies.
fn console_cookie_name(headers: &axum::http::HeaderMap) -> String {
    let port = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| host.parse::<axum::http::uri::Authority>().ok())
        .and_then(|authority| authority.port_u16())
        .unwrap_or(80);
    format!("anima_console_{port}")
}

pub(super) fn console_set_cookie(
    headers: &axum::http::HeaderMap,
    value: &str,
    max_age: Option<u64>,
) -> String {
    let name = console_cookie_name(headers);
    let age = max_age.map_or_else(String::new, |secs| format!("; Max-Age={secs}"));
    format!("{name}={value}; Path=/api; HttpOnly; SameSite=Strict{age}")
}

fn console_cookie(headers: &axum::http::HeaderMap) -> Option<String> {
    let name = console_cookie_name(headers);
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.to_string())
}

pub(crate) fn configured_bind_is_loopback() -> bool {
    let host = std::env::var("ANIMAOS_RS_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    host_is_loopback(host.trim())
}

fn normalize_serialized_origin(origin: &str) -> Option<String> {
    let origin = origin.trim();
    if origin.is_empty() || origin == "null" || origin.contains('*') {
        return None;
    }
    let parsed = reqwest::Url::parse(origin).ok()?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
    {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

fn request_host_is_loopback(headers: &axum::http::HeaderMap) -> bool {
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Ok(authority) = host.parse::<axum::http::uri::Authority>() else {
        return false;
    };
    host_is_loopback(authority.host())
}

fn host_is_loopback(host: &str) -> bool {
    let host = host
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
        .unwrap_or(host);
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().is_ok_and(|address| match address {
        IpAddr::V4(address) => address.is_loopback(),
        IpAddr::V6(address) => address
            .to_ipv4_mapped()
            .map_or_else(|| address.is_loopback(), |address| address.is_loopback()),
    })
}

fn has_forwarding_headers(headers: &axum::http::HeaderMap) -> bool {
    headers.keys().any(|name| {
        let name = name.as_str();
        name == "forwarded"
            || name == "via"
            || name.starts_with("x-forwarded-")
            || matches!(
                name,
                "x-real-ip" | "client-ip" | "true-client-ip" | "cf-connecting-ip"
            )
    })
}

fn constant_time_local_admin_eq(presented: &[u8], expected: &[u8]) -> bool {
    if presented.len() > MAX_LOCAL_ADMIN_TOKEN_BYTES || expected.len() > MAX_LOCAL_ADMIN_TOKEN_BYTES
    {
        return false;
    }
    let mut diff = presented.len() ^ expected.len();
    for index in 0..MAX_LOCAL_ADMIN_TOKEN_BYTES {
        diff |= usize::from(
            presented.get(index).copied().unwrap_or_default()
                ^ expected.get(index).copied().unwrap_or_default(),
        );
    }
    diff == 0
}

/// Every private API route uses the owner credential boundary, including legacy
/// agent/configuration endpoints that do not have an additional route-specific gate.
pub(super) async fn enforce_owner(
    State(policy): State<LocalOwnerPolicy>,
    request: AxumRequest,
    next: Next,
) -> Result<AxumResponse, AxumResponse> {
    let path = request.uri().path();
    let method = request.method();
    let public = matches!(
        path,
        "/health"
            | "/api/health"
            | "/ready"
            | "/api/ready"
            | "/metrics"
            | "/openapi.json"
            | "/docs"
            | "/docs/"
    ) || super::conversation_shares::is_shared_read_request(&request)
        || (*method == axum::http::Method::POST && path == "/api/system/session")
        || (*method == axum::http::Method::GET
            && matches!(
                path,
                "/api/connectors/gdrive/callback"
                    | "/api/connectors/microsoft-files/callback"
                    | "/api/connectors/gcalendar/callback"
                    | "/api/connectors/mail/gmail/callback"
                    | "/api/connectors/mail/outlook/callback"
            ));
    if public || !path.starts_with("/api/") {
        return Ok(next.run(request).await);
    }
    let authorized = if matches!(*method, axum::http::Method::GET | axum::http::Method::HEAD) {
        policy.authorize_read_session(request.headers())
    } else {
        policy.authorize(request.headers()).map(|()| None)
    };
    if let Ok(renewal) = authorized {
        let cookie = renewal.and_then(|value| {
            HeaderValue::from_str(&console_set_cookie(
                request.headers(),
                &value,
                Some(REMEMBERED_TTL_SECS),
            ))
            .ok()
        });
        let mut response = next.run(request).await;
        if let Some(cookie) = cookie.filter(|_| response.status().is_success()) {
            response.headers_mut().append(header::SET_COOKIE, cookie);
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
        Ok(response)
    } else {
        let missing_session = matches!(authorized, Err(LocalOwnerRejection::LocalAdminRequired))
            && request.headers().contains_key(header::ORIGIN);
        let body = if missing_session {
            serde_json::json!({ "error": "local owner authorization required", "code": "console_session_required" })
        } else {
            serde_json::json!({ "error": "local owner authorization required" })
        };
        let mut response = json_response(StatusCode::FORBIDDEN, &body);
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        Err(response)
    }
}

/// Optional API-key gate. The immutable policy is computed once while the
/// router is built.
///
/// - If the env var is **unset or empty**, all requests pass through (default,
///   matches prior behavior).
/// - If the env var is set, every request must carry a matching credential in
///   either `Authorization: Bearer <key>` or `X-Api-Key: <key>`. Health
///   probes (`/health`, `/api/health`, `/ready`, `/api/ready`, `/metrics`,
///   `/openapi.json`, `/docs`, `/docs/`) are exempt so external monitoring
///   keeps working.
pub(super) async fn enforce_api_key(
    State(policy): State<ApiKeyPolicy>,
    request: AxumRequest,
    next: Next,
) -> Result<AxumResponse, AxumResponse> {
    if super::conversation_shares::is_shared_read_request(&request) {
        return Ok(next.run(request).await);
    }
    let path = request.uri().path();
    // This exact endpoint authenticates with a signed, expiring, single-use
    // launch code. Requiring the optional API key first would prevent a locked
    // browser from establishing its owner session.
    if request.method() == axum::http::Method::POST && path == "/api/system/session" {
        return Ok(next.run(request).await);
    }
    // OAuth redirects cannot carry the API key. These exact GET callbacks
    // authenticate using their expiring, single-use OAuth state instead.
    if request.method() == axum::http::Method::GET
        && matches!(
            path,
            "/api/connectors/gdrive/callback"
                | "/api/connectors/microsoft-files/callback"
                | "/api/connectors/gcalendar/callback"
                | "/api/connectors/mail/gmail/callback"
                | "/api/connectors/mail/outlook/callback"
        )
    {
        return Ok(next.run(request).await);
    }
    if matches!(
        path,
        "/health"
            | "/api/health"
            | "/ready"
            | "/api/ready"
            | "/metrics"
            | "/openapi.json"
            | "/docs"
            | "/docs/"
    ) {
        return Ok(next.run(request).await);
    }

    if policy.authorize(request.headers()) {
        Ok(next.run(request).await)
    } else {
        Err(json_response(
            StatusCode::UNAUTHORIZED,
            &super::contracts::ErrorBody {
                error: "unauthorized".into(),
            },
        ))
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = a.len() ^ b.len();
    for index in 0..max_len {
        diff |= usize::from(
            a.get(index).copied().unwrap_or_default() ^ b.get(index).copied().unwrap_or_default(),
        );
    }
    diff == 0
}

const INTERNAL_SERVER_ERROR_JSON: &str = "{\"error\":\"internal server error\"}";

pub(super) fn make_http_span<B>(request: &HttpRequest<B>) -> tracing::Span {
    let request_id = request
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();

    info_span!(
        "http_request",
        method = %request.method(),
        // OAuth codes and state arrive in query strings. Never log them.
        uri = %request.uri().path(),
        request_id = %request_id,
    )
}

pub(in super::super) fn parse_json_body<T: DeserializeOwned>(body: Vec<u8>) -> Result<T, ApiError> {
    let body = std::str::from_utf8(&body)
        .map_err(|_| ApiError::bad_request_static("request body must be valid UTF-8"))?;
    serde_json::from_str(body)
        .map_err(|_| ApiError::bad_request_static("request body must be valid JSON"))
}

pub(super) async fn read_limited_body(
    request: AxumRequest,
    limit: usize,
) -> Result<Vec<u8>, AxumResponse> {
    to_bytes(request.into_body(), limit)
        .await
        .map(|body| body.to_vec())
        .map_err(|_| ApiError::malformed_request().into_response())
}

pub(in super::super) fn serialize_json<T: Serialize>(value: &T) -> String {
    match try_serialize_json(value) {
        Ok(body) => body,
        Err(error) => {
            error!(error = %error, "failed to serialize JSON payload");
            INTERNAL_SERVER_ERROR_JSON.to_string()
        }
    }
}

pub(super) fn json_response<T: Serialize>(status: StatusCode, value: &T) -> AxumResponse {
    match try_serialize_json(value) {
        Ok(body) => json_response_with_body(status, body),
        Err(error) => {
            error!(error = %error, "failed to serialize JSON response body");
            json_response_with_body(
                StatusCode::INTERNAL_SERVER_ERROR,
                INTERNAL_SERVER_ERROR_JSON.to_string(),
            )
        }
    }
}

fn try_serialize_json<T: Serialize>(value: &T) -> Result<String, String> {
    let mut body = Vec::new();
    let mut serializer =
        serde_json::Serializer::with_formatter(&mut body, ContractJsonFormatter::default());
    value
        .serialize(&mut serializer)
        .map_err(|error| error.to_string())?;
    String::from_utf8(body).map_err(|error| error.to_string())
}

fn json_response_with_body(status: StatusCode, body: String) -> AxumResponse {
    (
        status,
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        body,
    )
        .into_response()
}

pub(super) fn request_query(uri: &Uri) -> Result<HashMap<String, String>, ()> {
    parse_query_string(uri.query().unwrap_or_default())
}

fn parse_query_string(query: &str) -> Result<HashMap<String, String>, ()> {
    let mut params = HashMap::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        params.insert(percent_decode(key)?, percent_decode(value)?);
    }
    Ok(params)
}

fn percent_decode(value: &str) -> Result<String, ()> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::new();
    let mut index = 0;

    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            b'%' => {
                if index + 2 >= bytes.len() {
                    return Err(());
                }
                decoded.push((hex_value(bytes[index + 1])? << 4) | hex_value(bytes[index + 2])?);
                index += 3;
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }

    String::from_utf8(decoded).map_err(|_| ())
}

fn hex_value(byte: u8) -> Result<u8, ()> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(()),
    }
}

#[derive(Default)]
struct ContractJsonFormatter {
    inner: CompactFormatter,
}

#[cfg(test)]
mod owner_read_tests {
    use super::*;
    use axum::{
        body::Body,
        http::{HeaderMap, HeaderValue, Request},
        Router,
    };
    use tower::ServiceExt;

    fn browser_headers() -> HeaderMap {
        HeaderMap::from_iter([
            (header::HOST, HeaderValue::from_static("127.0.0.1:8080")),
            (
                header::REFERER,
                HeaderValue::from_static("http://localhost:4200/"),
            ),
            (
                axum::http::HeaderName::from_static("sec-fetch-site"),
                HeaderValue::from_static("same-origin"),
            ),
        ])
    }

    #[test]
    fn browser_metadata_never_authenticates_the_owner() {
        for policy in [
            LocalOwnerPolicy::for_test(true, None),
            LocalOwnerPolicy::for_test(true, Some("admin")),
        ] {
            let headers = browser_headers();
            assert!(policy.authorize_read(&headers).is_err());
            assert!(policy.authorize(&headers).is_err());
            let mut forged = headers;
            forged.insert(
                header::ORIGIN,
                HeaderValue::from_static("http://localhost:4200"),
            );
            assert!(policy.authorize_read(&forged).is_err());
            assert!(policy.authorize(&forged).is_err());
        }
    }

    fn session_headers(policy: &LocalOwnerPolicy, key: &str) -> HeaderMap {
        let mut headers = browser_headers();
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://localhost:4200"),
        );
        let opened = policy
            .open_console_session(&headers, &console_session::launch_code(key))
            .unwrap();
        assert!(opened.set_cookie.contains("Path=/api;"));
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(opened.set_cookie.split(';').next().unwrap()).unwrap(),
        );
        headers.insert(
            SESSION_HEADER,
            HeaderValue::from_str(&opened.token).unwrap(),
        );
        headers
    }

    #[test]
    fn owner_reads_and_writes_require_matching_session_halves() {
        let policy = LocalOwnerPolicy::for_test(true, Some("admin"));
        let valid = session_headers(&policy, "admin");
        assert!(policy.authorize(&valid).is_ok());
        assert!(policy.authorize_read(&valid).is_ok());
        let mut read_without_origin = valid.clone();
        read_without_origin.remove(header::ORIGIN);
        assert!(policy.authorize_read(&read_without_origin).is_ok());
        assert!(policy.authorize(&read_without_origin).is_err());
        for missing in [header::COOKIE.as_str(), SESSION_HEADER] {
            let mut headers = valid.clone();
            headers.remove(missing);
            assert!(policy.authorize_read(&headers).is_err(), "{missing}");
            assert!(policy.authorize(&headers).is_err(), "{missing}");
        }
        for (name, value) in [
            ("sec-fetch-site", "cross-site"),
            ("referer", "https://untrusted.example/"),
            ("host", "untrusted.example"),
            ("x-forwarded-for", "127.0.0.1"),
            ("origin", "https://untrusted.example"),
        ] {
            let mut headers = valid.clone();
            headers.insert(
                axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
            assert!(policy.authorize_read(&headers).is_err(), "{name}");
        }
        let mut mixed = valid;
        mixed.insert(
            SESSION_HEADER,
            session_headers(&policy, "admin")[SESSION_HEADER].clone(),
        );
        assert!(policy.authorize_read(&mixed).is_err());
        assert!(policy.authorize(&mixed).is_err());
    }

    #[test]
    fn native_owner_bearer_authenticates_without_browser_metadata() {
        let policy = LocalOwnerPolicy::for_test(true, Some("admin"));
        let headers = HeaderMap::from_iter([
            (header::HOST, HeaderValue::from_static("127.0.0.1:8080")),
            (
                header::AUTHORIZATION,
                HeaderValue::from_static("Bearer admin"),
            ),
        ]);
        assert!(policy.authorize_read(&headers).is_ok());
        assert!(policy.authorize(&headers).is_ok());
    }

    #[test]
    fn a_supervised_daemon_drops_the_dev_console_origins() {
        let installed = "http://127.0.0.1:8787,http://localhost:8787";
        let dev = allowed_origins(Some(installed), false);
        assert!(dev.contains("http://localhost:4200"));
        assert!(dev.contains("http://127.0.0.1:8787"));
        let supervised = allowed_origins(Some(installed), true);
        assert_eq!(
            supervised.into_iter().collect::<Vec<_>>(),
            vec!["http://127.0.0.1:8787", "http://localhost:8787"]
        );
        assert!(allowed_origins(None, true).is_empty());
        assert_eq!(
            allowed_origins(None, false).len(),
            DEFAULT_LOCAL_UI_ORIGINS.len()
        );
    }

    #[test]
    fn the_admin_token_file_wins_over_the_environment() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("admin-token");
        std::fs::write(&file, "  from-file\n").unwrap();
        let token = |file: Option<&std::path::Path>, inline: Option<&str>| {
            configured_admin_token(
                file.map(|path| path.as_os_str().to_owned()),
                inline.map(str::to_string),
            )
            .map(|token| token.to_string())
        };
        assert_eq!(
            token(Some(&file), Some("inline")).as_deref(),
            Some("from-file")
        );
        assert_eq!(token(None, Some("inline")).as_deref(), Some("inline"));
        // A named file that can't be read is no token, not a fallback.
        assert_eq!(
            token(Some(&dir.path().join("missing")), Some("inline")),
            None
        );
        assert_eq!(token(None, Some("")), None);
    }

    #[tokio::test]
    async fn only_exact_get_oauth_callbacks_bypass_the_api_key() {
        let app = Router::new().fallback(|| async { "callback" }).layer(
            axum::middleware::from_fn_with_state(
                ApiKeyPolicy::for_test(Some("key")),
                enforce_api_key,
            ),
        );
        for provider in [
            "mail/gmail",
            "mail/outlook",
            "gcalendar",
            "gdrive",
            "microsoft-files",
        ] {
            let path = format!("/api/connectors/{provider}/callback");
            for (method, uri, expected) in [
                ("GET", path.clone(), StatusCode::OK),
                ("POST", path.clone(), StatusCode::UNAUTHORIZED),
                ("HEAD", path.clone(), StatusCode::UNAUTHORIZED),
                ("GET", format!("{path}/"), StatusCode::UNAUTHORIZED),
                ("GET", format!("{path}/extra"), StatusCode::UNAUTHORIZED),
            ] {
                let response = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method(method)
                            .uri(uri)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), expected);
            }
        }
    }

    #[tokio::test]
    async fn only_exact_get_microsoft_callback_bypasses_the_owner_boundary() {
        let app = Router::new().fallback(|| async { "callback" }).layer(
            axum::middleware::from_fn_with_state(
                LocalOwnerPolicy::for_test(false, None),
                enforce_owner,
            ),
        );
        for (method, uri, expected) in [
            (
                "GET",
                "/api/connectors/microsoft-files/callback?state=nonce&code=code",
                StatusCode::OK,
            ),
            (
                "POST",
                "/api/connectors/microsoft-files/callback",
                StatusCode::FORBIDDEN,
            ),
            (
                "HEAD",
                "/api/connectors/microsoft-files/callback",
                StatusCode::FORBIDDEN,
            ),
            (
                "GET",
                "/api/connectors/microsoft-files/callback/",
                StatusCode::FORBIDDEN,
            ),
            (
                "GET",
                "/api/connectors/microsoft-files/callback/extra",
                StatusCode::FORBIDDEN,
            ),
            (
                "GET",
                "/api/agents/a/connectors/microsoft-files",
                StatusCode::FORBIDDEN,
            ),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected, "{method} {uri}");
        }
    }
}

impl Formatter for ContractJsonFormatter {
    fn write_char_escape<W>(&mut self, writer: &mut W, char_escape: CharEscape) -> io::Result<()>
    where
        W: ?Sized + Write,
    {
        match char_escape {
            CharEscape::Backspace => writer.write_all(b"\\u0008"),
            CharEscape::FormFeed => writer.write_all(b"\\u000c"),
            CharEscape::AsciiControl(byte) => {
                write!(writer, "\\u{byte:04x}")
            }
            _ => self.inner.write_char_escape(writer, char_escape),
        }
    }
}
