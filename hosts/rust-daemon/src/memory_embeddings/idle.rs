//! Keeps a local model in memory only while something uses it.

use std::io;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tracing::{info, warn};

type Open<T> = Box<dyn Fn() -> io::Result<T> + Send + Sync>;

/// A model that leaves memory after `idle` without use and reopens on the next
/// call. Clones share the one loaded copy.
pub(super) struct IdleModel<T> {
    shared: Arc<Shared<T>>,
}

struct Shared<T> {
    slot: Mutex<Slot<T>>,
    idle: Duration,
    open: Open<T>,
}

struct Slot<T> {
    model: Option<T>,
    last_used: Instant,
}

impl<T> Clone for IdleModel<T> {
    fn clone(&self) -> Self {
        Self {
            shared: Arc::clone(&self.shared),
        }
    }
}

impl<T: Send + 'static> IdleModel<T> {
    pub(super) fn new(
        model: T,
        idle: Duration,
        open: impl Fn() -> io::Result<T> + Send + Sync + 'static,
    ) -> Self {
        let shared = Arc::new(Shared {
            slot: Mutex::new(Slot {
                model: Some(model),
                last_used: Instant::now(),
            }),
            idle,
            open: Box::new(open),
        });
        release_when_idle(&shared);
        Self { shared }
    }

    /// Runs `work` on the model, reopening it first when it was released.
    pub(super) fn with<R>(&self, work: impl FnOnce(&mut T) -> R) -> io::Result<R> {
        let mut slot = self
            .shared
            .slot
            .lock()
            .map_err(|_| io::Error::other("the model stopped during an earlier call"))?;
        let opened = slot.model.is_none();
        if opened {
            slot.model = Some((self.shared.open)()?);
        }
        let model = slot
            .model
            .as_mut()
            .ok_or_else(|| io::Error::other("the model is not loaded"))?;
        let result = work(model);
        slot.last_used = Instant::now();
        drop(slot);
        if opened {
            release_when_idle(&self.shared);
        }
        Ok(result)
    }

    /// Reopens a released model in the background. Never waits.
    pub(super) fn wake(&self) {
        let released = self
            .shared
            .slot
            .try_lock()
            .is_ok_and(|slot| slot.model.is_none());
        if !released {
            return;
        }
        let model = self.clone();
        let opening = thread::Builder::new()
            .name("memory-model-wake".into())
            .spawn(move || {
                if let Err(error) = model.with(|_| ()) {
                    warn!(%error, "could not reopen the memory search model");
                }
            });
        if let Err(error) = opening {
            warn!(%error, "could not start reopening the memory search model");
        }
    }
}

/// Watches one loaded copy and ends when it is released. A thread rather than
/// a task, because models are also used outside the async runtime.
fn release_when_idle<T: Send + 'static>(shared: &Arc<Shared<T>>) {
    let watched = Arc::downgrade(shared);
    let mut wait = shared.idle;
    let watching = thread::Builder::new()
        .name("memory-model-idle".into())
        .spawn(move || loop {
            thread::sleep(wait);
            let Some(shared) = watched.upgrade() else {
                return;
            };
            let Ok(mut slot) = shared.slot.lock() else {
                return;
            };
            let unused = slot.last_used.elapsed();
            if unused >= shared.idle {
                // Dropped under the lock, so two copies are never in memory.
                slot.model = None;
                info!("released the idle memory search model");
                return;
            }
            wait = shared.idle - unused;
        });
    if let Err(error) = watching {
        warn!(%error, "the memory search model stays loaded");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const IDLE: Duration = Duration::from_millis(80);

    fn counted(idle: Duration) -> (IdleModel<usize>, Arc<AtomicUsize>) {
        let opens = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&opens);
        let model = IdleModel::new(0, idle, move || {
            Ok(counter.fetch_add(1, Ordering::SeqCst) + 1)
        });
        (model, opens)
    }

    fn loaded<T>(model: &IdleModel<T>) -> bool {
        model.shared.slot.lock().unwrap().model.is_some()
    }

    fn eventually(check: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !check() {
            assert!(Instant::now() < deadline, "the model never changed state");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn an_idle_model_is_released_and_every_later_copy_is_too() {
        let (model, opens) = counted(IDLE);
        eventually(|| !loaded(&model));
        for copy in 1..=2 {
            assert_eq!(model.with(|copy| *copy).unwrap(), copy);
            assert_eq!(opens.load(Ordering::SeqCst), copy);
            eventually(|| !loaded(&model));
        }
    }

    #[test]
    fn a_used_model_stays_and_is_shared_by_its_clones() {
        let (model, opens) = counted(Duration::from_secs(60));
        let clone = model.clone();
        clone.with(|value| *value = 7).unwrap();
        assert_eq!(model.with(|value| *value).unwrap(), 7);
        assert_eq!(opens.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn waking_opens_a_released_model_once_and_leaves_a_loaded_one_alone() {
        let (model, opens) = counted(Duration::from_secs(60));
        model.wake();
        model.shared.slot.lock().unwrap().model = None;
        model.wake();
        eventually(|| loaded(&model));
        model.wake();
        assert_eq!(opens.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_failed_reopen_is_reported_and_tried_again() {
        let attempts = AtomicUsize::new(0);
        let model = IdleModel::new(1, Duration::from_secs(60), move || {
            match attempts.fetch_add(1, Ordering::SeqCst) {
                0 => Err(io::Error::other("missing")),
                _ => Ok(2),
            }
        });
        model.shared.slot.lock().unwrap().model = None;
        assert!(model.with(|_| ()).is_err());
        assert_eq!(model.with(|value| *value).unwrap(), 2);
    }
}
