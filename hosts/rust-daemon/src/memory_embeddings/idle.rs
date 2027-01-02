//! Keeps a local model in memory only while something uses it.

use std::io;
use std::sync::{Arc, Mutex, MutexGuard};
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
    /// Whether a thread is waiting to release the model.
    watched: bool,
}

impl<T> Shared<T> {
    /// A call that panicked may have left the model half changed, so that copy
    /// is dropped and the next call opens a fresh one.
    fn slot(&self) -> MutexGuard<'_, Slot<T>> {
        self.slot.lock().unwrap_or_else(|poisoned| {
            let mut slot = poisoned.into_inner();
            self.slot.clear_poison();
            slot.model = None;
            warn!("dropped the memory search model after a failed call");
            slot
        })
    }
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
                watched: false,
            }),
            idle,
            open: Box::new(open),
        });
        release_when_idle(&shared, &mut shared.slot());
        Self { shared }
    }

    /// Runs `work` on the model, reopening it first when it was released.
    pub(super) fn with<R>(&self, work: impl FnOnce(&mut T) -> R) -> io::Result<R> {
        let mut guard = self.shared.slot();
        let slot = &mut *guard;
        if slot.model.is_none() {
            slot.model = Some((self.shared.open)()?);
            slot.last_used = Instant::now();
        }
        // Why: a call that panics must not leave a loaded copy that nothing releases.
        release_when_idle(&self.shared, slot);
        let model = slot
            .model
            .as_mut()
            .ok_or_else(|| io::Error::other("the model is not loaded"))?;
        let result = work(model);
        slot.last_used = Instant::now();
        Ok(result)
    }
}

/// Starts the one thread that releases the loaded copy, unless it is already
/// waiting. A thread rather than a task, because models are also used outside
/// the async runtime.
fn release_when_idle<T: Send + 'static>(shared: &Arc<Shared<T>>, slot: &mut Slot<T>) {
    if slot.watched {
        return;
    }
    let watched = Arc::downgrade(shared);
    let mut wait = shared.idle;
    let watching = thread::Builder::new()
        .name("memory-model-idle".into())
        .spawn(move || loop {
            thread::sleep(wait);
            let Some(shared) = watched.upgrade() else {
                return;
            };
            let mut slot = shared.slot();
            let unused = slot.last_used.elapsed();
            if slot.model.is_some() && unused < shared.idle {
                wait = shared.idle - unused;
                continue;
            }
            slot.watched = false;
            // Dropped under the lock, so two copies are never in memory.
            if slot.model.take().is_some() {
                info!("released the idle memory search model");
            }
            return;
        });
    match watching {
        Ok(_) => slot.watched = true,
        Err(error) => warn!(%error, "the memory search model stays loaded for now"),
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

    /// Fails the way inference would: a panic while the model is in use.
    fn panic_in_use(model: &IdleModel<usize>) {
        let model = model.clone();
        let call = thread::spawn(move || model.with(|_| panic!("inference failed")));
        assert!(call.join().is_err());
    }

    #[test]
    fn a_failed_call_costs_one_copy_and_the_next_call_opens_another() {
        let (model, opens) = counted(Duration::from_secs(60));
        panic_in_use(&model);
        assert_eq!(model.with(|copy| *copy).unwrap(), 1);
        assert_eq!(model.with(|copy| *copy).unwrap(), 1);
        assert_eq!(opens.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_copy_whose_first_call_fails_is_still_released() {
        let (model, opens) = counted(IDLE);
        eventually(|| !loaded(&model));
        panic_in_use(&model);
        assert_eq!(opens.load(Ordering::SeqCst), 1);
        // Why: nothing calls the model again, so only its own thread can clear this.
        eventually(|| {
            let slot = model.shared.slot.lock();
            slot.is_ok_and(|slot| slot.model.is_none() && !slot.watched)
        });
        assert_eq!(model.with(|copy| *copy).unwrap(), 2);
        eventually(|| !loaded(&model));
    }

    #[test]
    fn calls_at_the_same_time_after_a_release_open_one_copy() {
        let (model, opens) = counted(Duration::from_secs(60));
        model.shared.slot().model = None;
        let calls: Vec<_> = (0..8)
            .map(|_| {
                let model = model.clone();
                thread::spawn(move || model.with(|copy| *copy).unwrap())
            })
            .collect();
        for call in calls {
            assert_eq!(call.join().unwrap(), 1);
        }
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
