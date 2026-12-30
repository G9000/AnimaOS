//! Update checks, and getting an update ready, beside the lifecycle task.
//!
//! Checks run one at a time. Native Windows packages stage a verified installer
//! before offering it. Portable builds download after approval.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use semver::Version;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::state::UpdateStatus;
use super::{lock, SharedStatus};
use crate::config::Config;
use crate::update::{self, ReleaseInfo, UpdateError};

pub const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

pub enum Prepared {
    Portable {
        version: String,
        binary: Vec<u8>,
    },
    #[cfg(windows_installer)]
    Windows(update::windows::Handoff),
}

impl Prepared {
    pub fn version(&self) -> &str {
        match self {
            Self::Portable { version, .. } => version,
            #[cfg(windows_installer)]
            Self::Windows(handoff) => handoff.version(),
        }
    }
}

/// How getting an update ready goes.
pub enum Progress {
    /// The stage the status shows, e.g. `Downloading v0.2.0`.
    Stage(String),
    /// The binary, or why there is none.
    Done(Result<Prepared, String>),
}

/// A preparation's progress, tagged with its job number.
pub type JobProgress = (u64, Progress);

#[derive(Default)]
struct CheckState {
    shown: Option<String>,
    #[cfg(windows_installer)]
    ready: Option<update::windows::Staged>,
}

/// Checks for updates, keeping `update` in the status current.
#[derive(Clone)]
pub struct Updater {
    status: SharedStatus,
    turn: Arc<tokio::sync::Mutex<CheckState>>,
}

impl Updater {
    pub fn new(status: SharedStatus) -> Self {
        Self {
            status,
            turn: Arc::default(),
        }
    }

    #[cfg(windows_installer)]
    async fn windows_check(&self, manual: bool) -> Result<(), UpdateError> {
        use update::windows;
        let mut state = self.turn.lock().await;
        if lock(&self.status).pending.is_some() {
            lock(&self.status).update.stage = None;
            return Ok(());
        }
        let progress = |stage: &str| lock(&self.status).update.stage = Some(stage.to_owned());
        let result = async {
            let paths = crate::paths::AnimaPaths::discover()?;
            let track =
                windows::channel(crate::APP_VERSION).ok_or(UpdateError::ManagedInstallation)?;
            progress("Checking Windows installation");
            let pin = windows::identity().await?;
            lock(&self.status).update.channel = Some(track.to_string());
            progress("Checking for updates");
            windows::stage(&paths, track, pin, progress).await
        }
        .await;
        let mut status = lock(&self.status);
        let update = &mut status.update;
        update.stage = None;
        match result {
            Ok(offer) => {
                update.available = offer.as_ref().map(|setup| setup.version.clone());
                state.ready = offer;
                if update.last_error == state.shown {
                    update.last_error = None;
                }
                state.shown = None;
                Ok(())
            }
            Err(error) => {
                if manual || update.channel.is_some() {
                    state.shown = Some(error.to_string());
                    update.last_error.clone_from(&state.shown);
                }
                Err(error)
            }
        }
    }

    #[cfg(windows_installer)]
    fn approved(&self, expected: Option<&str>) -> Result<update::windows::Staged, String> {
        let state = self
            .turn
            .try_lock()
            .map_err(|_| "An update check is in progress. Try again when it finishes.")?;
        let setup = state
            .ready
            .as_ref()
            .ok_or("Run `anima check-update` or use Check for updates in Settings first.")?;
        if expected.is_some_and(|version| version != setup.version) {
            return Err(
                "The available update changed. Review the new version before restarting.".into(),
            );
        }
        Ok(setup.clone())
    }

    #[cfg(windows_installer)]
    async fn prepare_installer(
        &self,
        run_folder: &std::path::Path,
        approval: Result<update::windows::Staged, String>,
    ) -> Result<Prepared, String> {
        match update::windows::prepare(run_folder, approval?).await {
            Ok(verified) => Ok(Prepared::Windows(verified)),
            Err(error) => {
                let mut state = self.turn.lock().await;
                state.ready = None;
                lock(&self.status).update.available = None;
                Err(error.to_string())
            }
        }
    }

    /// Asks for a newer release, after any check already under way.
    pub async fn check(&self) -> Result<Option<ReleaseInfo>, UpdateError> {
        let mut state = self.turn.lock().await;
        let outcome = find_release().await;
        record(&mut lock(&self.status).update, &outcome, &mut state.shown);
        outcome
    }
}

async fn find_release() -> Result<Option<ReleaseInfo>, UpdateError> {
    if cfg!(feature = "native-install") {
        return Err(UpdateError::ManagedInstallation);
    }
    // An unconfigured build says so on every platform.
    if !update::release_key_configured() {
        return Err(UpdateError::NotConfigured);
    }
    let target = update::current_target().ok_or(UpdateError::Unsupported)?;
    let current = Version::parse(env!("CARGO_PKG_VERSION"))
        .map_err(|error| UpdateError::Io(std::io::Error::other(error)))?;
    update::check(&update::http_client()?, update::REPO, &current, target).await
}

/// Puts a check's outcome in `update`. `shown` is the error the checks last put
/// there: a successful check clears only that one, so an error from elsewhere
/// (an update that failed or was rolled back) stays.
fn record(
    update: &mut UpdateStatus,
    outcome: &Result<Option<ReleaseInfo>, UpdateError>,
    shown: &mut Option<String>,
) {
    match outcome {
        Ok(release) => {
            update.available = release.as_ref().map(|release| release.version.to_string());
            if shown.is_some() && update.last_error == *shown {
                update.last_error = None;
            }
            *shown = None;
        }
        Err(error) => {
            let message = error.to_string();
            update.last_error = Some(message.clone());
            *shown = Some(message);
        }
    }
}

/// Checks at start and then periodically while `[updates] check`
/// is on in `config_file`, and whenever `now` asks. A check that can never
/// succeed in this build (installer managed, no key, or unsupported platform) ends
/// the schedule; asking still answers.
pub async fn run_checks(updater: Updater, config_file: PathBuf, mut now: mpsc::Receiver<()>) {
    // Installer-managed upgrades are normal, not an automatic-check error.
    // Explicit requests still receive the matching-package instructions.
    let mut due = (!cfg!(feature = "native-install") || cfg!(windows_installer)).then(Instant::now);
    loop {
        let periodic = async move {
            match due {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending().await,
            }
        };
        let asked = tokio::select! {
            () = periodic => false,
            asked = now.recv() => match asked {
                Some(()) => true,
                None => return,
            },
        };
        if !asked {
            let interval = if cfg!(windows_installer) {
                Duration::from_secs(15 * 60)
            } else {
                CHECK_INTERVAL
            };
            due = Some(Instant::now() + interval);
            if !Config::load(&config_file).is_ok_and(|cfg| cfg.updates.check) {
                lock(&updater.status).update.stage = None;
                continue;
            }
        }
        #[cfg(windows_installer)]
        let outcome = updater.windows_check(asked).await;
        #[cfg(not(windows_installer))]
        let outcome = updater.check().await;
        if let Err(error) = outcome {
            if error.is_permanent() {
                due = None;
            }
        }
    }
}

/// Gets the newest release ready to install, while the server keeps running:
/// checks, then downloads it, verifies it and checks that it runs, reporting each stage as job `job`.
pub fn prepare(
    updater: Updater,
    job: u64,
    events: mpsc::UnboundedSender<JobProgress>,
    run_folder: PathBuf,
    _expected_version: Option<&str>,
) -> JoinHandle<()> {
    // Capture both version and digest synchronously while the action is pending.
    // A racing check must never substitute its result for an approved package.
    #[cfg(windows_installer)]
    let approval = {
        let enabled = lock(&updater.status).update.channel.is_some();
        enabled.then(|| updater.approved(_expected_version))
    };
    tokio::spawn(async move {
        let stage = |stage: String| {
            let _ = events.send((job, Progress::Stage(stage)));
        };
        #[cfg(windows_installer)]
        if let Some(approval) = approval {
            stage("Verifying Windows installer".to_owned());
            let outcome = updater.prepare_installer(&run_folder, approval).await;
            let _ = events.send((job, Progress::Done(outcome)));
            return;
        }
        // find_release refuses every installer-managed build before portable preflight.
        let outcome = fetch(&updater, &stage, run_folder).await;
        let _ = events.send((job, Progress::Done(outcome)));
    })
}

async fn fetch(
    updater: &Updater,
    stage: &impl Fn(String),
    run_folder: PathBuf,
) -> Result<Prepared, String> {
    stage("Checking for updates".to_string());
    let release = updater
        .check()
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "No update is available".to_string())?;
    let fetched = async {
        let client = update::http_client()?;
        let binary =
            update::download_binary(&client, &release, update::RELEASE_PUBLIC_KEY, stage).await?;
        let version = release.version.to_string();
        tokio::task::spawn_blocking(move || {
            update::check_runs(&binary, &version, &run_folder).map(|()| binary)
        })
        .await
        .map_err(|error| UpdateError::Io(std::io::Error::other(error)))?
    };
    let binary = fetched
        .await
        .map_err(|error: UpdateError| error.to_string())?;
    Ok(Prepared::Portable {
        version: release.version.to_string(),
        binary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows_installer)]
    #[tokio::test]
    async fn a_racing_check_or_a_different_offer_needs_new_approval() {
        use crate::commands::status::sample_status;
        use crate::supervisor::ServerState;
        let status = sample_status(ServerState::Running);
        let updater = Updater::new(Arc::new(std::sync::Mutex::new(status)));
        assert!(updater.approved(None).is_err());
        let version = match update::windows::channel(crate::APP_VERSION) {
            Some("preview") => "65535.0.0-preview.1",
            _ => "65535.0.0",
        };
        let mut state = updater.turn.lock().await;
        state.ready =
            Some(update::windows::Staged::newer(version.into(), "11".repeat(32)).unwrap());
        assert!(updater.approved(Some(version)).is_err());
        drop(state);
        assert!(updater.approved(Some("0.1.0")).is_err());
        assert_eq!(updater.approved(Some(version)).unwrap().version, version);
    }

    #[cfg(feature = "native-install")]
    #[tokio::test]
    async fn native_install_supervisor_requires_installer_before_portable_prechecks() {
        let error = find_release().await.unwrap_err();
        assert!(matches!(error, UpdateError::ManagedInstallation));
        assert_eq!(
            error.to_string(),
            "This installation is managed by an installer. Download and install the matching Anima package from https://github.com/G9000/animaos/releases"
        );
        assert!(error.is_permanent());
    }

    fn release(version: &str) -> ReleaseInfo {
        ReleaseInfo {
            version: Version::parse(version).unwrap(),
            target: "aarch64-apple-darwin".into(),
            archive_name: "anima-aarch64-apple-darwin.tar.gz".into(),
            archive_url: "https://example.invalid/a".into(),
            sha256_url: "https://example.invalid/a.sha256".into(),
            sig_url: "https://example.invalid/a.minisig".into(),
        }
    }

    #[test]
    fn a_found_release_is_offered() {
        let mut update = UpdateStatus::default();
        let mut shown = None;
        record(&mut update, &Ok(Some(release("0.2.0"))), &mut shown);
        assert_eq!(update.available.as_deref(), Some("0.2.0"));
        record(&mut update, &Ok(None), &mut shown);
        assert_eq!(update.available, None);
    }

    #[test]
    fn an_unconfigured_build_says_so() {
        let mut update = UpdateStatus::default();
        let mut shown = None;
        let outcome = Err(UpdateError::NotConfigured);
        record(&mut update, &outcome, &mut shown);
        assert_eq!(
            update.last_error.as_deref(),
            Some("Updates are not configured for this build")
        );
        assert!(UpdateError::NotConfigured.is_permanent());
        assert!(!UpdateError::Http("offline".into()).is_permanent());
    }

    #[test]
    fn a_good_check_clears_only_its_own_error() {
        let mut update = UpdateStatus::default();
        let mut shown = None;
        record(
            &mut update,
            &Err(UpdateError::Http("offline".into())),
            &mut shown,
        );
        record(&mut update, &Ok(None), &mut shown);
        assert_eq!(update.last_error, None);

        // A rolled-back update stays visible through a good check.
        let rolled_back = "Update to v0.2.0 failed to start; rolled back".to_string();
        update.last_error = Some(rolled_back.clone());
        record(&mut update, &Ok(Some(release("0.2.0"))), &mut shown);
        assert_eq!(update.last_error, Some(rolled_back));
    }
}
