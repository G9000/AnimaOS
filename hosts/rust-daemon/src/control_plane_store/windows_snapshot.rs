//! Keep a fully flushed checkpoint while a short-lived Windows handle prevents
//! replacement. Retry only the move of that same file, never the operation.
use crate::profile_owner::ProfileOwner;
use std::fs::File;
use std::io;
use std::path::Path;
use std::time::Duration;

pub(super) async fn publish(
    path: &Path,
    owner: Option<&ProfileOwner>,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let stage = tempfile::Builder::new()
        .prefix(".atomicwrite")
        .tempdir_in(super::snapshot_parent(path))?;
    let pending = stage.path().join("snapshot.tmp");
    {
        let mut file = File::create_new(&pending)?;
        write(&mut file)?;
        file.sync_all()?;
    }

    let mut delays = [5, 15, 30, 60, 120].into_iter();
    loop {
        if let Some(owner) = owner {
            owner.ensure_owned()?;
        }
        let Err(error) = atomicwrites::replace_atomic(&pending, path) else {
            return Ok(());
        };
        // A missing source could mean publication took effect. Never replay it.
        if !matches!(pending.try_exists(), Ok(true)) {
            return Err(super::durability_uncertain_error());
        }
        if !matches!(error.raw_os_error(), Some(5 | 32 | 33)) {
            return Err(error);
        }
        let Some(ms) = delays.next() else {
            return Err(error);
        };
        tokio::time::sleep(Duration::from_millis(ms)).await;
    }
}

#[cfg(test)]
mod tests {
    use crate::control_plane_store::{
        save_control_plane_snapshot, ControlPlaneSnapshot, ControlPlaneStoreConfig,
    };
    use std::fs::{self, File, OpenOptions};
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::Path;
    use std::time::Duration;

    fn hold_snapshot(path: &Path) -> File {
        fs::write(path, b"original").unwrap();
        // A short-lived reader permits reads and writes but not replacement.
        OpenOptions::new()
            .read(true)
            .share_mode(1 | 2)
            .open(path)
            .unwrap()
    }

    #[tokio::test]
    async fn a_brief_reader_does_not_lose_the_checkpoint() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control.json");
        let reader = hold_snapshot(&path);
        let config = ControlPlaneStoreConfig::Json(path.clone());
        let snapshot = ControlPlaneSnapshot::new(vec![], vec![]);
        let release = async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            assert_eq!(fs::read(&path).unwrap(), b"original");
            drop(reader);
        };
        let (saved, ()) = tokio::join!(
            biased;
            save_control_plane_snapshot(Some(&config), &snapshot),
            release
        );
        saved.unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            serde_json::to_vec_pretty(&snapshot).unwrap()
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_lost_owner_cannot_publish_an_interrupted_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control.json");
        let owner = crate::profile_owner::ProfileOwner::acquire([path.clone()]).unwrap();
        let config = ControlPlaneStoreConfig::Json(path.clone())
            .with_owner(owner.clone())
            .unwrap();
        let reader = hold_snapshot(&path);
        let snapshot = ControlPlaneSnapshot::new(vec![], vec![]);
        let release = async {
            owner.mark_lost();
            drop(reader);
        };
        let (saved, ()) = tokio::join!(
            biased;
            save_control_plane_snapshot(Some(&config), &snapshot),
            release
        );
        assert_eq!(
            saved.unwrap_err().to_string(),
            crate::profile_owner::ownership_lost_error().to_string()
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }

    #[tokio::test]
    async fn cancelling_a_pending_move_cleans_up_without_publishing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control.json");
        let reader = hold_snapshot(&path);
        let config = ControlPlaneStoreConfig::Json(path.clone());
        let snapshot = ControlPlaneSnapshot::new(vec![], vec![]);
        tokio::select! {
            biased;
            result = save_control_plane_snapshot(Some(&config), &snapshot) => {
                panic!("save should still be waiting for the reader: {result:?}")
            }
            _ = std::future::ready(()) => {}
        }
        drop(reader);
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_persistent_reader_keeps_the_previous_checkpoint_and_returns_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control.json");
        let reader = hold_snapshot(&path);
        let config = ControlPlaneStoreConfig::Json(path.clone());
        let snapshot = ControlPlaneSnapshot::new(vec![], vec![]);
        let error = tokio::time::timeout(
            Duration::from_secs(3),
            save_control_plane_snapshot(Some(&config), &snapshot),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert!(matches!(error.raw_os_error(), Some(5 | 32 | 33)));
        drop(reader);
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
