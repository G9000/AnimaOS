use super::*;
use std::{path::PathBuf, time::Duration};

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(90)
}

fn prompt() -> SpeechText {
    SpeechText::new(
        "Here is the first thing we can do. We can work through the rest together.".into(),
    )
    .unwrap()
}

#[tokio::test]
async fn interrupted_and_busy_turns_never_load_the_pack() {
    let root = tempfile::tempdir().unwrap();
    let model = Arc::new(Ming::new(root.path().into()));
    let (tx, rx) = mpsc::channel(1);
    let cancel = CancelSignal::new();
    cancel.cancel();
    assert_eq!(
        model.warm(cancel, deadline()).await,
        Err(SpeechError::Cancelled)
    );
    assert_eq!(
        model.warm(CancelSignal::new(), Instant::now()).await,
        Err(SpeechError::TimedOut)
    );
    let lock = model.worker.lock().await;
    assert_eq!(
        model
            .stream(
                MingVoice::UsEmma,
                prompt(),
                CancelSignal::new(),
                deadline(),
                tx.clone()
            )
            .await,
        Err(SpeechError::Busy)
    );
    drop(lock);
    drop(rx);
    assert_eq!(
        model
            .stream(
                MingVoice::UsEmma,
                prompt(),
                CancelSignal::new(),
                deadline(),
                tx
            )
            .await,
        Err(SpeechError::Cancelled)
    );
    assert_eq!(
        model.warm(CancelSignal::new(), deadline()).await,
        Err(SpeechError::Unavailable)
    );
    assert_eq!(root.path().read_dir().unwrap().count(), 0);
}

#[tokio::test]
async fn a_reply_waiting_for_warmup_can_be_cancelled() {
    let root = tempfile::tempdir().unwrap();
    let model = Arc::new(Ming::new(root.path().into()));
    let _gate = model.warming.lock().await;
    let cancel = CancelSignal::new();
    let (tx, _rx) = mpsc::channel(1);
    let reply = model.stream(MingVoice::UsEmma, prompt(), cancel.clone(), deadline(), tx);
    let (result, ()) = tokio::join!(reply, async {
        tokio::task::yield_now().await;
        cancel.cancel();
    });
    assert_eq!(result, Err(SpeechError::Cancelled));
}

impl Ming {
    pub(in crate::speech) async fn stop_test_worker(&self) {
        let Some((_, Cached::Talk(session))) = self.worker.lock().await.take() else {
            panic!("expected the cached Talk worker")
        };
        session.stop().await;
    }
}

async fn session_id(model: &Ming) -> String {
    let slot = model.worker.lock().await;
    let Some((_, Cached::Talk(session))) = &*slot else {
        panic!("no cached Ming worker")
    };
    assert!(session.alive());
    session.id.clone()
}

#[tokio::test]
#[ignore = "uses the existing, verified voice pack in ANIMAOS_MING_TEST_DIR"]
async fn offline_ming_stream_reuses_worker_and_recovers_after_interrupt() {
    let directory = PathBuf::from(std::env::var_os("ANIMAOS_MING_TEST_DIR").unwrap());
    let model = Arc::new(Ming::new(directory));
    let started = Instant::now();
    model.warm(CancelSignal::new(), deadline()).await.unwrap();
    let id = session_id(&model).await;
    eprintln!("Ming cold warm-up {:?}", started.elapsed());
    if let Some((_, Cached::Talk(worker))) = &*model.worker.lock().await {
        worker.check_browser_isolation().await;
    }
    for interrupt in [true, false] {
        let (tx, mut rx) = mpsc::channel(1);
        let cancel = CancelSignal::new();
        let turn = model.clone();
        let signal = cancel.clone();
        let start = Instant::now();
        let reply = tokio::spawn(async move {
            turn.stream(MingVoice::UsJames, prompt(), signal, deadline(), tx)
                .await
        });
        let first = rx.recv().await.expect("missing first audio frame");
        eprintln!(
            "Ming first frame {:?} ({} bytes)",
            start.elapsed(),
            first.len()
        );
        assert!(!first.is_empty() && first.len().is_multiple_of(2));
        if interrupt {
            let stop = Instant::now();
            cancel.cancel();
            assert_eq!(reply.await.unwrap(), Err(SpeechError::Cancelled));
            eprintln!("Ming interrupt {:?}", stop.elapsed());
        } else {
            let mut bytes = first.len();
            while let Some(chunk) = rx.recv().await {
                assert!(chunk.len().is_multiple_of(2));
                bytes += chunk.len();
            }
            reply.await.unwrap().unwrap();
            assert!((44_100..=audio::MAX_PCM).contains(&bytes));
            eprintln!("Ming full reply {:?} ({bytes} bytes)", start.elapsed());
        }
        assert_eq!(session_id(&model).await, id);
    }
    // Saved playback must reclaim the same lease and still use the offline CLI.
    let saved = model
        .port(MingVoice::UkGeorge)
        .synthesize(
            SpeechText::new("Here is a saved reply.".into()).unwrap(),
            CancelSignal::new(),
            deadline(),
        )
        .await
        .unwrap();
    assert!(saved.duration_ms() > 0);
    assert!(saved.wav_bytes().starts_with(b"RIFF"));
    assert!(matches!(
        &*model.worker.lock().await,
        Some((_, Cached::Offline(_)))
    ));
}
