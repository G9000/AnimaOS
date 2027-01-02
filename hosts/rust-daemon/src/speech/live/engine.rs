use super::{models, protocol, Frame, LiveInput, LiveOutcome, Session};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures::{SinkExt, StreamExt};
use serde_json::Value;
use std::{net::Ipv4Addr, time::Duration};
use tokio::{
    net::TcpStream,
    sync::mpsc,
    time::{timeout, Instant},
};
use tokio_websockets::{ClientBuilder, Limits, Message, WebSocketStream};
use uuid::Uuid;

const MAX_REFERENCE: usize = 512 * 1024;
type Socket = WebSocketStream<TcpStream>;
type Failure = &'static str;

#[derive(Clone, Copy)]
pub(super) struct Ports {
    pub(super) voice: u16,
    /// Lists the voice models and swaps them.
    pub(super) host: u16,
}

async fn reference(port: u16) -> Option<String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let mut response = client
        .get(format!("http://127.0.0.1:{port}/reference.wav"))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_REFERENCE {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"))
        .then(|| STANDARD.encode(bytes))
}

async fn connect(port: u16) -> Result<Socket, Failure> {
    let tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|_| "unavailable")?;
    let client = ClientBuilder::new()
        .uri(&format!("ws://127.0.0.1:{port}/backend"))
        .map_err(|_| "unavailable")?
        .limits(Limits::default().max_payload_len(Some(1024 * 1024)));
    let (socket, _) = client.connect_on(tcp).await.map_err(|_| "unavailable")?;
    Ok(socket)
}

async fn send(socket: &mut Socket, value: Value) -> Result<(), Failure> {
    timeout(
        Duration::from_secs(5),
        socket.send(Message::text(value.to_string())),
    )
    .await
    .map_err(|_| "timeout")?
    .map_err(|_| "connection")
}

pub(super) async fn run(
    session: &Session,
    input: mpsc::Receiver<LiveInput>,
    output: &mpsc::Sender<Frame>,
    ports: Ports,
) -> Result<(), Failure> {
    let stopped = async {
        tokio::select! {
            () = session.active.cancel.cancelled() => Ok(()),
            () = output.closed() => Ok(()),
            () = tokio::time::sleep(Duration::from_secs(30 * 60)) => Err("expired"),
        }
    };
    tokio::pin!(stopped);
    let tools = tokio::select! {
        biased;
        result = &mut stopped => return result,
        tools = models::prepare(ports.host, session.model.as_deref()) => tools?,
    };
    let mut socket = tokio::select! {
        biased;
        result = &mut stopped => return result,
        connected = timeout(Duration::from_secs(4), connect(ports.voice)) => connected.map_err(|_| "unavailable")??,
    };
    let outcome = tokio::select! {
        biased;
        result = &mut stopped => result,
        result = async {
            let init = if tools {
                protocol::init(reference(ports.voice).await, session.screen)
            } else {
                protocol::init_plain(session.screen, &session.local_time().await)
            };
            send(&mut socket, init).await?;
            exchange(session, input, output, &mut socket, tools).await
        } => result,
    };
    // Why: the engine frees session media only when told, even on tab close.
    let _ = timeout(Duration::from_millis(600), async {
        socket
            .send(Message::text(r#"{"type":"session.close"}"#))
            .await?;
        socket.close().await
    })
    .await;
    outcome
}

async fn exchange(
    session: &Session,
    mut input: mpsc::Receiver<LiveInput>,
    output: &mpsc::Sender<Frame>,
    socket: &mut Socket,
    tools: bool,
) -> Result<(), Failure> {
    let mut dialogue = protocol::Dialogue::new(tools);
    let mut expires = Instant::now() + Duration::from_secs(150);
    let mut check = tokio::time::interval(Duration::from_secs(2));
    loop {
        tokio::select! {
            _ = check.tick() => {
                if !session.current().await { return Err("scope"); }
            }
            () = tokio::time::sleep_until(expires) => return Err("timeout"),
            incoming = socket.next() => {
                let message = incoming.ok_or("connection")?.map_err(|_| "connection")?;
                if message.is_close() { return Err("connection"); }
                let Some(text) = message.as_text() else { continue };
                let event: Value = serde_json::from_str(text).map_err(|_| "protocol")?;
                if event["type"] == "session.closed" && event["reason"] == "session_limit_reached" {
                    return Err("busy");
                }
                let frames = dialogue.event(&event).map_err(|_| "protocol")?;
                if event["type"] == "session.created" || !dialogue.outstanding {
                    expires = Instant::now() + Duration::from_secs(210);
                }
                if !frames.is_empty() && !session.current().await { return Err("scope"); }
                for frame in frames {
                    output.try_send(frame).map_err(|_| "slow")?;
                }
                if !dialogue.outstanding {
                    for id in std::mem::take(&mut dialogue.clock) {
                        send(socket, protocol::time(&id, &session.local_time().await)).await?;
                    }
                }
            }
            item = input.recv(), if dialogue.ready && !dialogue.outstanding => {
                if !session.current().await { return Err("scope"); }
                let packet = match item.ok_or("connection")? {
                    audio @ LiveInput::Audio { .. } => {
                        expires = Instant::now() + Duration::from_secs(12);
                        dialogue.push(&audio).ok_or("protocol")?
                    }
                    LiveInput::Resolve { key, outcome } => {
                        let call = Uuid::parse_str(&key).map_err(|_| "protocol")?;
                        match dialogue.pending.remove(&call).ok_or("protocol")? {
                            protocol::Pending::EndCall { id } => protocol::farewell(&id, outcome),
                            // Why: an accepted stop replaces this connection with an audio-only one.
                            protocol::Pending::StopSharing { id } => protocol::result(&id, LiveOutcome::Declined, None),
                            protocol::Pending::Task { id, request } => {
                                let reply = if matches!(outcome, LiveOutcome::Completed) {
                                    timeout(Duration::from_secs(4), session.answer(&key, &request))
                                        .await.ok().flatten()
                                } else { None };
                                if !session.current().await { return Err("scope"); }
                                protocol::result(&id, outcome, reply)
                            }
                        }
                    }
                };
                send(socket, packet).await?;
            }
        }
    }
}
