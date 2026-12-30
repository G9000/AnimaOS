//! The embedded web console, served as the daemon router's fallback.

use axum::http::{header, HeaderMap, HeaderValue};
use axum::Router;

/// Forbids every page from framing the console, so no site can lay it under
/// its own content and steer the owner's clicks.
#[cfg_attr(not(feature = "bundled-ui"), allow(dead_code))]
fn deny_framing(headers: &mut HeaderMap) {
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("frame-ancestors 'none'"),
    );
}

/// How the console answers a request path that no daemon route claimed.
#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(not(feature = "bundled-ui"), allow(dead_code))] // only the bundled console consults it
enum Fallback {
    /// API and health paths that matched no route stay 404 instead of returning the app shell.
    NotFound,
    /// Anything else: the exact file if it exists, otherwise `index.html` (client-side routing).
    Page,
}

#[cfg_attr(not(feature = "bundled-ui"), allow(dead_code))]
fn classify(path: &str) -> Fallback {
    let is_api = path == "/api" || path.starts_with("/api/");
    let is_health = path == "/health" || path.starts_with("/health/");
    if is_api || is_health {
        Fallback::NotFound
    } else {
        Fallback::Page
    }
}

/// The console router, or `None` when this build doesn't bundle the web console.
pub fn ui_router(supervised_port: Option<u16>) -> Option<Router> {
    #[cfg(feature = "bundled-ui")]
    {
        Some(bundled::router(supervised_port))
    }
    #[cfg(not(feature = "bundled-ui"))]
    {
        let _ = supervised_port;
        None
    }
}

#[cfg(feature = "bundled-ui")]
mod bundled {
    use axum::body::Body;
    use axum::extract::{Request, State};
    use axum::http::{header, HeaderValue, Method, StatusCode, Uri};
    use axum::response::{IntoResponse, Redirect, Response};
    use axum::Router;
    use rust_embed::RustEmbed;

    use super::{classify, deny_framing, Fallback};

    #[derive(RustEmbed)]
    #[folder = "../../apps/web/dist"]
    struct Assets;

    pub(super) fn router(supervised_port: Option<u16>) -> Router {
        Router::new().fallback(serve).with_state(supervised_port)
    }

    async fn serve(State(port): State<Option<u16>>, request: Request) -> Response {
        let mut response = respond(port, request);
        deny_framing(response.headers_mut());
        response
    }

    fn respond(port: Option<u16>, request: Request) -> Response {
        let uri: &Uri = request.uri();
        let path = uri.path();
        if classify(path) == Fallback::NotFound {
            return StatusCode::NOT_FOUND.into_response();
        }
        // Bookmarks should use the same browser storage as the tray's console.
        if request.method() == Method::GET && path == "/" && uri.query().is_none() {
            if let Some(port) = port {
                let host = request
                    .headers()
                    .get(header::HOST)
                    .and_then(|v| v.to_str().ok());
                if host.is_some_and(|h| {
                    h.eq_ignore_ascii_case(&format!("localhost:{port}"))
                        || (port == 80 && h.eq_ignore_ascii_case("localhost"))
                }) {
                    return Redirect::to(&format!("http://127.0.0.1:{port}/")).into_response();
                }
            }
        }
        let wanted = path.trim_start_matches('/');
        if !wanted.is_empty() {
            if let Some(file) = Assets::get(wanted) {
                let cache = if wanted.starts_with("assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                };
                return file_response(file, cache);
            }
        }
        match Assets::get("index.html") {
            Some(index) => file_response(index, "no-cache"),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    }

    fn file_response(file: rust_embed::EmbeddedFile, cache: &'static str) -> Response {
        let mime = file.metadata.mimetype().to_string();
        let mut response = Response::new(Body::from(file.data.into_owned()));
        let headers = response.headers_mut();
        if let Ok(value) = HeaderValue::from_str(&mime) {
            headers.insert(header::CONTENT_TYPE, value);
        }
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        response
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use axum::http::Request;
        use tower::ServiceExt;

        async fn get(path: &str) -> Response {
            router(Some(8080))
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap()
        }

        async fn body_text(response: Response) -> String {
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            String::from_utf8_lossy(&bytes).into_owned()
        }

        #[tokio::test]
        async fn only_plain_localhost_bookmarks_use_the_supervisors_console_origin() {
            for (port, host, path, redirected) in [
                (Some(9090), "localhost:9090", "/", true),
                (
                    Some(9090),
                    "localhost:9090",
                    "/?anima-login=one-time",
                    false,
                ),
                (Some(9090), "localhost:9090", "/api/unknown", false),
                (Some(9090), "localhost:9091", "/", false),
                (Some(9090), "127.0.0.1:9090", "/", false),
                (None, "localhost:9090", "/", false),
            ] {
                let request = Request::get(path)
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap();
                let response = router(port).oneshot(request).await.unwrap();
                assert_eq!(
                    response.status().is_redirection(),
                    redirected,
                    "{host}{path}"
                );
                if redirected {
                    assert_eq!(
                        response.headers()[header::LOCATION],
                        "http://127.0.0.1:9090/"
                    );
                }
            }
        }

        #[tokio::test]
        async fn ui_router_falls_back_to_index() {
            let response = get("/some/deep/path").await;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");
            assert!(body_text(response).await.contains("<div id=\"root\""));
        }

        #[tokio::test]
        async fn ui_responses_cannot_be_framed() {
            let index = get("/").await;
            let asset_path = Assets::iter()
                .find(|path| path.starts_with("assets/"))
                .expect("the console has assets");
            let asset = get(&format!("/{asset_path}")).await;
            assert_eq!(
                asset.headers()[header::CACHE_CONTROL],
                "public, max-age=31536000, immutable"
            );
            for response in [index, asset, get("/some/deep/path").await] {
                assert_eq!(response.headers()[header::X_FRAME_OPTIONS], "DENY");
                assert_eq!(
                    response.headers()[header::CONTENT_SECURITY_POLICY],
                    "frame-ancestors 'none'"
                );
            }
        }

        #[tokio::test]
        async fn ui_router_404s_api_paths() {
            for path in ["/api/nope", "/api", "/health/nope", "/health"] {
                let response = get(path).await;
                assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
                assert!(!body_text(response).await.contains("<div id=\"root\""));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "bundled-ui"))]
    #[test]
    fn ui_router_none_without_feature() {
        assert!(ui_router(Some(8080)).is_none());
    }

    #[test]
    fn framing_is_denied() {
        let mut headers = HeaderMap::new();
        deny_framing(&mut headers);
        assert_eq!(headers[header::X_FRAME_OPTIONS], "DENY");
        assert_eq!(
            headers[header::CONTENT_SECURITY_POLICY],
            "frame-ancestors 'none'"
        );
    }

    #[test]
    fn api_and_health_paths_never_fall_back_to_the_app_shell() {
        for path in ["/api", "/api/x", "/api/x/y", "/health", "/health/ready"] {
            assert_eq!(classify(path), Fallback::NotFound, "{path}");
        }
        for path in [
            "/",
            "/agents",
            "/apis",
            "/healthy",
            "/assets/a.js",
            "/x/api/y",
        ] {
            assert_eq!(classify(path), Fallback::Page, "{path}");
        }
    }
}
