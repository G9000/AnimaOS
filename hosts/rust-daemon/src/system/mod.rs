//! Drain and shutdown for a supervisor (`/api/system/*`): before Stop,
//! Restart, Quit or Update it begins a drain, polls the in-flight counts
//! until they reach zero (or the owner forces it), then asks for shutdown.
//! `supervisor` is the link back to that supervisor, which the console's
//! status reads and lifecycle actions are relayed over.
mod drain;
#[cfg(test)]
mod drain_tests;
mod supervisor;

pub(crate) use drain::DrainController;
pub use drain::InFlight;
pub(crate) use supervisor::{SupervisorRelay, Unreachable, Upstream};

/// Exclude daemons using this data directory, even on other ports, while
/// the Windows installer snapshots or restores the offline stores.
#[cfg(windows)]
pub fn lock_profile_for_update(data: &std::path::Path) -> std::io::Result<impl Send + Sync> {
    use crate::profile_owner::{ProfileOwner, ProfileResource};
    ProfileOwner::acquire_resources([ProfileResource::Directory(data.to_owned())])
}

#[cfg(all(test, windows))]
#[test]
fn installer_and_daemon_cannot_own_the_same_stores() {
    use crate::profile_owner::ProfileOwner;
    let home = tempfile::tempdir().unwrap();
    let data = home.path().join("data");
    let database = data.join("history.sqlite");
    let daemon = ProfileOwner::acquire([database.clone()]).unwrap();
    assert!(lock_profile_for_update(&data).is_err());
    drop(daemon);
    let helper = lock_profile_for_update(&data).unwrap();
    assert!(ProfileOwner::acquire([database.clone()]).is_err());
    drop(helper);
    ProfileOwner::acquire([database]).unwrap();
}
