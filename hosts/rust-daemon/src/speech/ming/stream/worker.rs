//! The native process receives no daemon credentials. Unix uses a private socket.
//! The pinned Windows build only supports IPv4 and has no client authentication.
use super::super::{
    assets,
    runtime::{Runtime, Scratch},
    VoicePack, VoicePackState,
};
use anima_service_adapters::SpeechError;
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use reqwest::{redirect, Client, ClientBuilder, RequestBuilder, Response};
use serde_json::{json, Value};
use std::{fs, io, path::Path, sync::Arc, time::Duration};
use tokio::{sync::oneshot, task::JoinHandle};
use uuid::Uuid;

pub(in crate::speech::ming) struct Worker {
    pub id: String,
    client: Client,
    endpoint: String,
    close: oneshot::Sender<()>,
    stopped: JoinHandle<()>,
}

impl Worker {
    pub async fn start(pack: &VoicePack) -> Result<Self, SpeechError> {
        if pack.status().await.status != VoicePackState::Ready {
            return Err(SpeechError::Unavailable);
        }
        let [weights, archive] = assets::pack() else {
            return Err(SpeechError::Unavailable);
        };
        let root = pack.directory.clone();
        let model = weights.path(&root);
        let program = tokio::task::spawn_blocking(move || {
            let bytes = archive.read(&root).map_err(|_| SpeechError::Unavailable)?;
            Runtime::streaming(&bytes, archive.name.ends_with(".zip"))
                .map(Arc::new)
                .map_err(|_| SpeechError::Unavailable)
        })
        .await
        .map_err(|_| SpeechError::Failed)??;
        for (attempt, backend) in backends().iter().enumerate() {
            if attempt > 0 {
                let binary = program.clone();
                if !tokio::task::spawn_blocking(move || binary.intact())
                    .await
                    .map_err(|_| SpeechError::Failed)?
                {
                    return Err(SpeechError::Unavailable);
                }
            }
            let worker = Self::launch(program.clone(), &model, backend)
                .map_err(|_| SpeechError::Unavailable)?;
            loop {
                if !worker.alive() {
                    // A missing GPU may stop the process before the first request.
                    // Only in that case can we try the CPU without replaying speech.
                    worker.stop().await;
                    break;
                }
                if worker.status().await?.is_some() {
                    return Ok(worker);
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
            }
        }
        Err(SpeechError::Unavailable)
    }

    fn launch(program: Arc<Runtime>, model: &Path, backend: &str) -> io::Result<Self> {
        let work = Scratch::new("anima-talk-")?;
        let id = Uuid::new_v4().to_string();
        let client = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .retry(reqwest::retry::never())
            .http1_only()
            .connect_timeout(Duration::from_millis(400));
        let (host, port, client) = transport(&work.directory, client)?;
        let endpoint = format!("http://127.0.0.1:{port}");
        let config = config(
            &host,
            port,
            backend,
            &id,
            model.to_str().ok_or(io::ErrorKind::InvalidData)?,
        );
        serde_json::to_writer(
            fs::File::create_new(work.directory.join("server.json"))?,
            &config,
        )?;
        let client = client.build().map_err(io::Error::other)?;
        let mut command = CommandWrap::from(program.server(&work.directory));
        command.wrap(KillOnDrop);
        #[cfg(windows)]
        {
            use process_wrap::tokio::{CreationFlags, JobObject};
            let mut flags = CreationFlags(Default::default());
            flags.0 .0 = 0x0800_0000;
            command.wrap(flags).wrap(JobObject);
        }
        let mut child = command.spawn()?;
        let (close, shutdown) = oneshot::channel();
        let stopped = tokio::spawn(async move {
            tokio::select! {
                _ = child.wait() => (),
                _ = shutdown => {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                },
            }
            drop(child);
            // Windows can only remove the private executable after the child exits.
            let _ = tokio::task::spawn_blocking(move || drop((work, program))).await;
        });
        Ok(Self {
            id,
            client,
            endpoint,
            close,
            stopped,
        })
    }

    pub fn alive(&self) -> bool {
        !self.close.is_closed() && !self.stopped.is_finished()
    }

    pub async fn stop(self) {
        let _ = self.close.send(());
        let _ = self.stopped.await;
    }

    // No connection is normal while starting. A verified but unloaded model
    // can also occur after a long sleep. The native runner reloads it on POST.
    async fn status(&self) -> Result<Option<bool>, SpeechError> {
        let response = self
            .client
            .get(format!("{}/v1/models", self.endpoint))
            .timeout(Duration::from_secs(2))
            .send()
            .await;
        let mut response = match response {
            Err(e) if e.is_connect() => return Ok(None),
            Err(_) => return Err(SpeechError::Unavailable),
            Ok(r) => r,
        };
        validate(&response, "application/json")?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| SpeechError::Unavailable)?
        {
            if bytes.len() + chunk.len() > 16 * 1024 {
                return Err(SpeechError::InvalidResponse);
            }
            bytes.extend_from_slice(&chunk);
        }
        let loaded = verified_state(&bytes, &self.id).ok_or(SpeechError::InvalidResponse)?;
        if !self.alive() {
            return Err(SpeechError::InvalidResponse);
        }
        Ok(Some(loaded))
    }

    pub async fn loaded(&self) -> Result<bool, SpeechError> {
        self.status().await?.ok_or(SpeechError::Unavailable)
    }

    pub async fn request(&self) -> Result<RequestBuilder, SpeechError> {
        self.loaded().await?;
        Ok(self
            .client
            .post(format!("{}/v1/audio/speech", self.endpoint)))
    }
}

fn backends() -> &'static [&'static str] {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        &["metal", "cpu"]
    } else if cfg!(all(not(target_os = "macos"), target_arch = "x86_64")) {
        &["vulkan", "cpu"]
    } else {
        &["cpu"]
    }
}

#[cfg(unix)]
fn transport(work: &Path, client: ClientBuilder) -> io::Result<(String, u16, ClientBuilder)> {
    let socket = work.join("tts.sock");
    let path = socket.to_str().ok_or(io::ErrorKind::InvalidData)?;
    Ok((format!("unix:{path}"), 80, client.unix_socket(socket)))
}

#[cfg(windows)]
fn transport(_: &Path, client: ClientBuilder) -> io::Result<(String, u16, ClientBuilder)> {
    use std::net::{Ipv4Addr, TcpListener};
    let address = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?;
    Ok((address.ip().to_string(), address.port(), client))
}

fn config(host: &str, port: u16, backend: &str, id: &str, model: &str) -> Value {
    json!({
        "host": host, "port": port, "backend": backend,
        "ui": false, "ui_management": false, "cors_origins": "",
        "max_request_body_bytes": 4096, "max_loaded_models": 1,
        "busy_timeout_ms": 5000, "idle_unload_ms": 310_000,
        "models": [{
            "id": id, "family": "ming3_tts", "path": model,
            "task": "tts", "mode": "streaming", "lazy": false
        }]
    })
}

fn verified_state(bytes: &[u8], id: &str) -> Option<bool> {
    let data = serde_json::from_slice::<Value>(bytes).ok()?;
    let [model] = data["data"].as_array()?.as_slice() else {
        return None;
    };
    let loaded = model["loaded"].as_bool()?;
    (model["id"] == id
        && model["family"] == "ming3_tts"
        && model["mode"] == "streaming"
        && model["task"] == "tts"
        && model["configured"] == true)
        .then_some(loaded)
}

pub(super) fn validate(response: &Response, mime: &str) -> Result<(), SpeechError> {
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next());
    if response.status() != reqwest::StatusCode::OK
        || content_type != Some(mime)
        || response
            .headers()
            .contains_key("access-control-allow-origin")
    {
        return Err(SpeechError::InvalidResponse);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Worker {
        pub(in crate::speech::ming::stream) async fn check_browser_isolation(&self) {
            let endpoint = |path: &str| format!("{}{path}", self.endpoint);
            let origin = "https://untrusted.invalid";
            let get = self.client.get(endpoint("/v1/models"));
            let options = self
                .client
                .request(reqwest::Method::OPTIONS, endpoint("/v1/audio/speech"))
                .header("access-control-request-method", "POST")
                .header("access-control-request-headers", "content-type");
            for probe in [get, options] {
                let response = probe
                    .header("origin", origin)
                    .timeout(Duration::from_secs(3))
                    .send()
                    .await
                    .unwrap();
                assert!(!response
                    .headers()
                    .contains_key("access-control-allow-origin"));
            }
            let post = self
                .client
                .post(endpoint("/v1/audio/speech"))
                .header("origin", origin)
                .header("content-type", "text/plain")
                .body(r#"{"input":"Hello."}"#)
                .timeout(Duration::from_secs(3))
                .send()
                .await
                .unwrap();
            assert!(!post.status().is_success());
            assert!(!post.headers().contains_key("access-control-allow-origin"));
        }
    }

    #[test]
    fn one_configured_model_and_no_management_or_cross_origin_grant() {
        let config = config("127.0.0.1", 61234, "cpu", "fresh-id", "weights.gguf");
        assert_eq!(config["ui"], false);
        assert_eq!(config["ui_management"], false);
        assert_eq!(config["cors_origins"], "");
        let mut reply = json!({"data": config["models"]});
        assert!(verified_state(&serde_json::to_vec(&reply).unwrap(), "fresh-id").is_none());
        reply["data"][0]["loaded"] = json!(true);
        reply["data"][0]["configured"] = json!(true);
        let bytes = serde_json::to_vec(&reply).unwrap();
        assert_eq!(verified_state(&bytes, "fresh-id"), Some(true));
        assert_eq!(verified_state(&bytes, "stale-id"), None);
        reply["data"][0]["loaded"] = json!(false);
        assert_eq!(
            verified_state(&serde_json::to_vec(&reply).unwrap(), "fresh-id"),
            Some(false)
        );
        reply["data"][0]["mode"] = json!("offline");
        assert!(verified_state(&serde_json::to_vec(&reply).unwrap(), "fresh-id").is_none());
    }
}
