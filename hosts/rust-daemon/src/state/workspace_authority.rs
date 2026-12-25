use anima_core::CancelSignal;
use std::sync::Mutex;

#[derive(Debug, Default)]
pub(crate) struct WorkspaceAuthority {
    scope: Mutex<CancelSignal>,
}

impl WorkspaceAuthority {
    pub(crate) fn scope_lease(&self) -> CancelSignal {
        self.scope
            .lock()
            .expect("workspace lease lock poisoned")
            .clone()
    }

    pub(crate) fn revoke_all(&self) {
        let previous =
            std::mem::take(&mut *self.scope.lock().expect("workspace lease lock poisoned"));
        previous.cancel();
    }
}
