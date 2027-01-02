use super::*;
use crate::runs::{RunRecord, RunSource, RunStart, RunStatus};
use axum::{body::BodyDataStream, http::StatusCode, response::Response, Router};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{net::TcpListener, time::timeout};
use tokio_websockets::{Message, ServerBuilder};
use tower::ServiceExt;
use uuid::Uuid;

const CHAT: &str = "chat:speech";
const TASK: &str = "Inspect the build.";
const JPEG: &str = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==";

fn path(agent: &str, operation: Uuid) -> String {
    format!("/api/agents/{agent}/sessions/chat%3Aspeech/voice/live/{operation}")
}

async fn send(app: &Router, method: &str, uri: &str, body: Value) -> Response {
    let response = app
        .clone()
        .oneshot(request(method, uri, body.to_string(), true))
        .await
        .unwrap();
    assert_eq!(response.headers()["cache-control"], "no-store");
    response
}

async fn frame(stream: &mut BodyDataStream) -> Value {
    loop {
        let bytes = timeout(Duration::from_secs(6), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let Some(data) = std::str::from_utf8(&bytes).unwrap().strip_prefix("data:") {
            return serde_json::from_str(data.trim()).unwrap();
        }
    }
}

#[tokio::test]
async fn live_offers_and_opens_nothing_while_it_is_off() {
    let (state, agent) = fixture().await;
    let mut service = SpeechService::disabled();
    service.live_host_port = model_host(StatusCode::OK).await.0;
    let app =
        crate::app::app_with_state_and_speech(state, crate::app::DaemonConfig::default(), service);
    let listed = send(&app, "GET", "/api/voice/live/models", Value::Null).await;
    let listed = axum::body::to_bytes(listed.into_body(), 4096)
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&listed).unwrap(),
        json!({"enabled":false,"active":null,"models":[]})
    );
    let uri = path(&agent, Uuid::new_v4());
    assert_eq!(
        send(&app, "POST", &uri, json!({"consent":true}))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn owner_consent_closed_inputs_and_pre_cancel_are_required() {
    let (state, agent) = fixture().await;
    let service = SpeechService::disabled().with_live_voice(true);
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service.clone(),
    );
    let id = Uuid::new_v4();
    let uri = path(&agent, id);
    for method in ["POST", "PUT"] {
        let denied = app
            .clone()
            .oneshot(request(method, &uri, "{}".into(), false))
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }
    for (method, body) in [
        ("POST", json!({"consent":false})),
        (
            "POST",
            json!({"consent":true,"url":"https://example.invalid"}),
        ),
        ("PUT", json!({"type":"audio","index":0,"pcm":"AA=="})),
        (
            "PUT",
            json!({"type":"resolve","key":id,"outcome":"completed","answer":"Invented"}),
        ),
        ("PUT", json!({"type":"resolve","key":id,"outcome":"done"})),
        (
            "PUT",
            json!({"type":"audio","index":1,"pcm":"A".repeat(50_000)}),
        ),
    ] {
        assert_eq!(
            send(&app, method, &uri, body).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        send(
            &app,
            "PUT",
            &uri,
            json!({"type":"resolve","key":id,"outcome":"declined"})
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    service.cancel(&agent, CHAT, id).unwrap();
    assert_eq!(
        send(&app, "POST", &uri, json!({"consent":true}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
}

fn complete(agent: &str, key: &str, text: &str) -> RunRecord {
    let mut run = RunRecord::running(
        RunStart {
            agent_id: agent.to_owned(),
            session_id: CHAT.into(),
            source: RunSource::Web,
            source_ref: None,
            idempotency_key: Some(key.to_owned()),
            text: text.into(),
            model: "test-model".into(),
            provider: None,
            parent_run_id: None,
        },
        1,
    );
    run.reply_message_id = Some("reply-1".into());
    run.finish(RunStatus::Completed, None, 2);
    run
}

async fn connect_peer(
    listener: TcpListener,
    screen: bool,
) -> tokio_websockets::WebSocketStream<tokio::net::TcpStream> {
    let (tcp, _) = listener.accept().await.unwrap();
    let (request, mut ws) = ServerBuilder::new().accept(tcp).await.unwrap();
    assert_eq!(request.uri().path(), "/backend");
    drop(listener.accept().await.unwrap());
    let init = ws.next().await.unwrap().unwrap();
    let init: Value = serde_json::from_str(init.as_text().unwrap()).unwrap();
    assert_eq!(init["payload"]["mode"], "full_duplex");
    assert_eq!(
        init["payload"]["input_mode"],
        if screen { "omni" } else { "audio" }
    );
    let tools = init["payload"]["system"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools.iter().map(|t| &t["function"]["name"]).collect();
    assert_eq!(
        names,
        ["ask_agent", "get_current_time", "end_call", "stop_sharing"]
    );
    for tool in &tools[1..] {
        assert_eq!(
            tool["function"]["parameters"]["additionalProperties"],
            false
        );
        assert_eq!(tool["function"]["parameters"]["properties"], json!({}));
    }
    ws.send(Message::text(r#"{"type":"session.created"}"#))
        .await
        .unwrap();
    ws
}

async fn peer(listener: TcpListener) -> Value {
    let mut ws = connect_peer(listener, false).await;
    for unit in 0..2 {
        let message = ws.next().await.unwrap().unwrap();
        let event: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
        assert_eq!(event["type"], "input.append");
        assert!(event["input"].get("video_frames").is_none());
        assert_eq!(event["input"]["input_id"], format!("u{unit}"));
        assert_eq!(
            STANDARD
                .decode(event["input"]["audio"].as_str().unwrap())
                .unwrap()
                .len(),
            64000
        );
        if unit == 0 {
            let offer = json!({"type":"response.tool_call.done","tool_call_id":"external","call":{"name":"ask_agent","arguments":{"request":TASK}}});
            for _ in 0..2 {
                ws.send(Message::text(offer.to_string())).await.unwrap();
            }
        } else {
            let delta = json!({"type":"response.spoken.delta","unit_index":1,"steps":[
                {"kind":"think","text":"private"},{"kind":"text","text":"Forty-two."}],
                "sample_rate":24000,"audio": STANDARD.encode(0.5f32.to_le_bytes())});
            ws.send(Message::text(delta.to_string())).await.unwrap();
        }
        ws.send(Message::text(
            json!({"type":"response.unit.committed","unit_index":unit}).to_string(),
        ))
        .await
        .unwrap();
    }
    let result = ws.next().await.unwrap().unwrap();
    let event: Value = serde_json::from_str(result.as_text().unwrap()).unwrap();
    assert_eq!(event["type"], "input.tool_result");
    assert_eq!(event["tool_call_id"], "external");
    serde_json::from_str(event["content"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn live_keeps_streaming_during_a_run_and_only_returns_the_verified_reply() {
    for valid in [true, false] {
        let (state, agent) = fixture().await;
        let cloud = FakePort::new(0);
        let mut service = service(cloud.clone());
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        service.live_port = listener.local_addr().unwrap().port();
        service.live_voice = true;
        let engine = tokio::spawn(peer(listener));
        let app = crate::app::app_with_state_and_speech(
            state.clone(),
            crate::app::DaemonConfig::default(),
            service.clone(),
        );
        let uri = path(&agent, Uuid::new_v4());
        let response = send(&app, "POST", &uri, json!({"consent":true})).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body().into_data_stream();
        assert_eq!(frame(&mut body).await, json!({"type":"ready"}));
        let other = path(&agent, Uuid::new_v4());
        assert_eq!(
            send(&app, "POST", &other, json!({"consent":true}))
                .await
                .status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        let audio =
            |index: u32| json!({"type":"audio","index":index,"pcm":STANDARD.encode([0;32000])});
        let mut unexpected = audio(0);
        unexpected["jpeg"] = json!(JPEG);
        assert_eq!(
            send(&app, "PUT", &uri, unexpected).await.status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            send(&app, "PUT", &other, audio(0)).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send(&app, "PUT", &uri, audio(0)).await.status(),
            StatusCode::NO_CONTENT
        );
        let offer = frame(&mut body).await;
        assert_eq!(offer["type"], "offer");
        let key = offer["key"].as_str().unwrap();
        Uuid::parse_str(key).unwrap();
        assert_eq!(offer["text"], TASK);
        assert_eq!(
            send(&app, "PUT", &uri, audio(1)).await.status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            frame(&mut body).await,
            json!({"type":"caption","text":"Forty-two."})
        );
        assert_eq!(
            frame(&mut body).await,
            json!({"type":"audio","unit":1,"pcm":"AEA="})
        );
        state.write().await.runs.insert(complete(
            &agent,
            key,
            if valid { TASK } else { "Wrong request" },
        ));
        let outcome = json!({"type":"resolve","key":key,"outcome":"completed"});
        assert_eq!(
            send(&app, "PUT", &uri, outcome).await.status(),
            StatusCode::NO_CONTENT
        );
        let response = timeout(Duration::from_secs(6), engine)
            .await
            .unwrap()
            .unwrap();
        if valid {
            assert_eq!(response["status"], "completed");
            assert_eq!(response["answer"], TEXT.trim());
        } else {
            assert_eq!(response["status"], "failed");
            assert!(response.get("answer").is_none());
        }
        drop(body);
        terminal(&service).await;
        assert_eq!(service.outputs.available_permits(), 2);
        assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
    }
}

/// Stands in for the program that swaps voice models on this computer.
async fn model_host(select: StatusCode) -> (u16, Arc<Mutex<Vec<Value>>>) {
    use axum::{routing, Json};
    let picked = Arc::new(Mutex::new(Vec::new()));
    let seen = picked.clone();
    let model = |id: &str, tasks: bool, installed: bool| json!({"id":id,"name":id,"detail":"Local.","memoryGib":10,"tasks":tasks,"installed":installed,"file":"private"});
    let list = json!({"active":"full","models":[
        model("full", true, true), model("light", false, true), model("absent", false, false)]});
    let host = Router::new()
        .route("/models", routing::get(move || async move { Json(list) }))
        .route(
            "/select",
            routing::post(move |Json(body): Json<Value>| async move {
                seen.lock().unwrap().push(body);
                select
            }),
        );
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, host).await });
    (port, picked)
}

#[tokio::test]
async fn the_owner_can_swap_to_a_voice_model_that_only_talks() {
    let (state, agent) = fixture().await;
    let mut service = service(FakePort::new(0));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    service.live_port = listener.local_addr().unwrap().port();
    service.live_voice = true;
    let (port, picked) = model_host(StatusCode::OK).await;
    service.live_host_port = port;
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service.clone(),
    );
    let denied = app
        .clone()
        .oneshot(request(
            "GET",
            "/api/voice/live/models",
            String::new(),
            false,
        ))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let listed = send(&app, "GET", "/api/voice/live/models", Value::Null).await;
    let listed = axum::body::to_bytes(listed.into_body(), 4096)
        .await
        .unwrap();
    let listed: Value = serde_json::from_slice(&listed).unwrap();
    assert_eq!(listed["enabled"], true);
    assert_eq!(listed["active"], "full");
    assert_eq!(
        listed["models"][1],
        json!({"id":"light","name":"light","detail":"Local.","memoryGib":10,"tasks":false,"installed":true})
    );
    let engine = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let (_, mut ws) = ServerBuilder::new().accept(tcp).await.unwrap();
        let init = ws.next().await.unwrap().unwrap();
        let init: Value = serde_json::from_str(init.as_text().unwrap()).unwrap();
        assert!(init["payload"].get("system").is_none());
        assert!(init["payload"].get("voice").is_none());
        for event in [
            json!({"type":"session.created"}),
            json!({"type":"response.output.delta","kind":"text","text":"Hi."}),
            json!({"type":"response.output.delta","kind":"audio","audio":STANDARD.encode(0.5f32.to_le_bytes())}),
            json!({"type":"response.done"}),
        ] {
            if event["kind"] == "text" {
                ws.next().await.unwrap().unwrap();
            }
            ws.send(Message::text(event.to_string())).await.unwrap();
        }
        ws
    });
    let uri = path(&agent, Uuid::new_v4());
    let invalid = json!({"consent":true,"model":"../light"});
    assert_eq!(
        send(&app, "POST", &uri, invalid).await.status(),
        StatusCode::BAD_REQUEST
    );
    let start = json!({"consent":true,"model":"light"});
    let mut body = send(&app, "POST", &uri, start)
        .await
        .into_body()
        .into_data_stream();
    assert_eq!(frame(&mut body).await, json!({"type":"ready"}));
    assert_eq!(*picked.lock().unwrap(), [json!({"model":"light"})]);
    let audio = json!({"type":"audio","index":0,"pcm":STANDARD.encode([0;32000])});
    assert_eq!(
        send(&app, "PUT", &uri, audio).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        frame(&mut body).await,
        json!({"type":"caption","text":"Hi."})
    );
    assert_eq!(
        frame(&mut body).await,
        json!({"type":"audio","unit":0,"pcm":"AEA="})
    );
    drop(engine.await.unwrap());
    drop(body);
    terminal(&service).await;
}

#[tokio::test]
async fn a_voice_model_that_cannot_load_never_starts_another_one() {
    for (model, status, reason, asked) in [
        ("absent", StatusCode::OK, "model", 0),
        ("unknown", StatusCode::OK, "model", 0),
        ("light", StatusCode::CONFLICT, "busy", 1),
        ("light", StatusCode::SERVICE_UNAVAILABLE, "unavailable", 1),
    ] {
        let (state, agent) = fixture().await;
        let mut service = service(FakePort::new(0));
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        service.live_port = listener.local_addr().unwrap().port();
        service.live_voice = true;
        let (port, picked) = model_host(status).await;
        service.live_host_port = port;
        let app = crate::app::app_with_state_and_speech(
            state,
            crate::app::DaemonConfig::default(),
            service,
        );
        let start = json!({"consent":true,"model":model});
        let mut body = send(&app, "POST", &path(&agent, Uuid::new_v4()), start)
            .await
            .into_body()
            .into_data_stream();
        assert_eq!(
            frame(&mut body).await,
            json!({"type":"error","reason":reason})
        );
        assert_eq!(picked.lock().unwrap().len(), asked);
        assert!(timeout(Duration::from_millis(50), listener.accept())
            .await
            .is_err());
    }
}

#[tokio::test]
async fn local_call_actions_never_read_or_schedule_chat_tasks() {
    let (state, agent) = fixture().await;
    let cloud = FakePort::new(0);
    let mut service = service(cloud.clone());
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    service.live_port = listener.local_addr().unwrap().port();
    service.live_voice = true;
    let engine = tokio::spawn(async move {
        let mut ws = connect_peer(listener, false).await;
        let clock = json!({"type":"response.tool_call.done","tool_call_id":"clock","unit_index":0,"call":{"name":"get_current_time","arguments":{}}});
        ws.send(Message::text(clock.to_string())).await.unwrap();
        let reply = ws.next().await.unwrap().unwrap();
        let reply: Value = serde_json::from_str(reply.as_text().unwrap()).unwrap();
        assert_eq!(reply["tool_call_id"], "clock");
        let body: Value = serde_json::from_str(reply["content"].as_str().unwrap()).unwrap();
        assert!(body["now"].as_str().unwrap().contains("M on "));
        for (name, status) in [("stop_sharing", "cancelled"), ("end_call", "ending")] {
            let call = json!({"type":"response.tool_call.done","tool_call_id":name,"unit_index":1,"call":{"name":name,"arguments":{}}});
            ws.send(Message::text(call.to_string())).await.unwrap();
            let reply = ws.next().await.unwrap().unwrap();
            let reply: Value = serde_json::from_str(reply.as_text().unwrap()).unwrap();
            assert_eq!(reply["type"], "input.tool_result");
            assert_eq!(reply["tool_call_id"], name);
            let body: Value = serde_json::from_str(reply["content"].as_str().unwrap()).unwrap();
            assert_eq!(body["status"], status);
            assert!(body.get("answer").is_none());
        }
        let last = json!({"type":"response.spoken.delta","unit_index":2,"steps":[{"kind":"text","text":"再见。"}],"sample_rate":24000,"audio": STANDARD.encode(0.5f32.to_le_bytes())});
        ws.send(Message::text(last.to_string())).await.unwrap();
    });
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service.clone(),
    );
    let uri = path(&agent, Uuid::new_v4());
    let response = send(&app, "POST", &uri, json!({"consent":true})).await;
    let mut body = response.into_body().into_data_stream();
    assert_eq!(frame(&mut body).await, json!({"type":"ready"}));
    for (action, outcome) in [("stopSharing", "declined"), ("endCall", "completed")] {
        let event = frame(&mut body).await;
        assert_eq!(event["type"], action);
        assert_eq!(event["unit"], 1);
        assert!(event.get("text").is_none());
        let data = json!({"type":"resolve","key":event["key"],"outcome":outcome});
        assert_eq!(
            send(&app, "PUT", &uri, data).await.status(),
            StatusCode::NO_CONTENT
        );
    }
    assert_eq!(
        frame(&mut body).await,
        json!({"type":"caption","text":"再见。"})
    );
    assert_eq!(
        frame(&mut body).await,
        json!({"type":"audio","unit":2,"pcm":"AEA="})
    );
    timeout(Duration::from_secs(6), engine)
        .await
        .unwrap()
        .unwrap();
    drop(body);
    terminal(&service).await;
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn live_screen_requires_explicit_consent_and_one_bounded_jpeg_per_second() {
    let (state, agent) = fixture().await;
    let mut service = SpeechService::disabled();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    service.live_port = listener.local_addr().unwrap().port();
    service.live_voice = true;
    let engine = tokio::spawn(async move {
        let mut ws = connect_peer(listener, true).await;
        let message = ws.next().await.unwrap().unwrap();
        let event: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
        assert_eq!(event["type"], "input.append");
        assert_eq!(event["input"]["input_id"], "u0");
        assert_eq!(event["input"]["video_frames"], json!([JPEG]));
    });
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service.clone(),
    );
    let uri = path(&agent, Uuid::new_v4());
    for start in [
        json!({"screen":true}),
        json!({"consent":false,"screen":true}),
        json!({"consent":true,"screen":"true"}),
    ] {
        assert_eq!(
            send(&app, "POST", &uri, start).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let response = send(&app, "POST", &uri, json!({"consent":true,"screen":true})).await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body().into_data_stream();
    assert_eq!(frame(&mut body).await, json!({"type":"ready"}));
    let mut audio = json!({"type":"audio","index":0,"pcm":STANDARD.encode([0;32000])});
    assert_eq!(
        send(&app, "PUT", &uri, audio.clone()).await.status(),
        StatusCode::BAD_REQUEST
    );
    let mut wide = STANDARD.decode(JPEG).unwrap();
    let header = wide.windows(2).position(|v| v == [0xff, 0xc0]).unwrap();
    wide[header + 7..header + 9].copy_from_slice(&897_u16.to_be_bytes());
    for bad in [
        "https://example.invalid/screen.jpg".to_owned(),
        STANDARD.encode(wide),
        STANDARD.encode([255, 216, 255, 217]),
        "A".repeat(350_000),
        JPEG[..800].to_owned(),
    ] {
        audio["jpeg"] = json!(bad);
        assert_eq!(
            send(&app, "PUT", &uri, audio.clone()).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    audio["jpeg"] = json!(JPEG);
    assert_eq!(
        send(&app, "PUT", &uri, audio).await.status(),
        StatusCode::NO_CONTENT
    );
    timeout(Duration::from_secs(6), engine)
        .await
        .unwrap()
        .unwrap();
    drop(body);
    terminal(&service).await;
}

#[tokio::test]
async fn end_disconnect_and_chat_removal_close_the_engine_and_release_capacity() {
    for cause in ["end", "disconnect", "removed"] {
        let (state, agent) = fixture().await;
        let mut service = SpeechService::disabled();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        service.live_port = listener.local_addr().unwrap().port();
        service.live_voice = true;
        let peer = tokio::spawn(async move {
            let mut socket = connect_peer(listener, false).await;
            let close = socket.next().await.unwrap().unwrap();
            let data: Value = serde_json::from_str(close.as_text().unwrap()).unwrap();
            assert_eq!(data, json!({"type":"session.close"}));
        });
        let app = crate::app::app_with_state_and_speech(
            state.clone(),
            crate::app::DaemonConfig::default(),
            service.clone(),
        );
        let operation = Uuid::new_v4();
        let uri = path(&agent, operation);
        let response = send(&app, "POST", &uri, json!({"consent":true})).await;
        let mut body = response.into_body().into_data_stream();
        assert_eq!(frame(&mut body).await, json!({"type":"ready"}));
        match cause {
            "end" => {
                let cancel = uri.replace("/voice/live/", "/voice/speech/");
                assert_eq!(
                    send(&app, "DELETE", &cancel, Value::Null).await.status(),
                    StatusCode::NO_CONTENT
                );
            }
            "disconnect" => drop(body),
            _ => {
                state.write().await.sessions.remove(&agent, CHAT);
                assert_eq!(
                    frame(&mut body).await,
                    json!({"type":"error","reason":"scope"})
                );
            }
        }
        timeout(Duration::from_secs(4), peer)
            .await
            .unwrap()
            .unwrap();
        terminal(&service).await;
        assert_eq!(service.outputs.available_permits(), 2);
    }
}
