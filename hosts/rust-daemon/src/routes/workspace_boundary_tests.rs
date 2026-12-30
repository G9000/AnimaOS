use super::*;
use crate::private_storage::test_support::private_directory;
use crate::private_storage::PrivateDirectory;
use crate::state::DaemonState;
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Clone, Copy, Debug)]
enum Relation {
    Equal,
    Ancestor,
    Descendant,
    MissingDescendant,
}

#[derive(Clone, Copy, Debug)]
enum Operation {
    Put,
    Bootstrap,
    Resume,
    Restore,
}

fn private_tree(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn visit(root: &Path, path: &Path, entries: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in std::fs::read_dir(path).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path).unwrap();
            assert!(!metadata.file_type().is_symlink());
            let name = path.strip_prefix(root).unwrap().to_path_buf();
            if metadata.is_dir() {
                entries.insert(name, None);
                visit(root, &path, entries);
            } else {
                assert!(metadata.is_file());
                entries.insert(name, Some(std::fs::read(path).unwrap()));
            }
        }
    }
    let mut entries = BTreeMap::new();
    visit(root, root, &mut entries);
    entries
}

async fn rejects_private_store_workspace(operation: Operation, relation: Relation) {
    let private = private_directory();
    let safe_workspace = tempfile::tempdir().unwrap();
    std::fs::write(safe_workspace.path().join("public.txt"), b"public fixture").unwrap();
    let store_root = private.path().join("private-archive");
    crate::private_storage::initialize_owned_directory(&store_root).unwrap();
    let store = PrivateDirectory::open_existing(&store_root).unwrap();
    let target = match relation {
        Relation::Equal => store_root.clone(),
        Relation::Ancestor => private.path().to_path_buf(),
        Relation::Descendant => {
            let path = store_root.join("nested-workspace");
            std::fs::create_dir(&path).unwrap();
            path
        }
        Relation::MissingDescendant => store_root.join("missing-workspace"),
    };
    let evidence = br#"{"proposal_id":"proposal","owner_approval":{"id":"archived"}}"#.to_vec();
    std::fs::write(store_root.join("proof_proposal.json"), &evidence).unwrap();
    if matches!(relation, Relation::Descendant) {
        std::fs::write(target.join("proof_proposal.json"), &evidence).unwrap();
    }
    if matches!(operation, Operation::Resume) {
        std::fs::write(
            target.join("anima.yaml"),
            "name: Boundary fixture\nmission: Keep private storage separate\nmodel: boundary-test\nprovider: deterministic\nagents:\n  - name: Boundary agent\n    bio: Isolated fixture\n    system: Work only on the fixture\n    tools: [read_file]\n",
        )
        .unwrap();
    }
    let control_plane = private.path().join("control-plane.json");
    let mut daemon = DaemonState::new();
    daemon.publication_store = Some(store);
    if matches!(operation, Operation::Put | Operation::Restore) {
        daemon.workspace = Some(WorkspaceConfig {
            root_path: safe_workspace.path().to_path_buf(),
            company_name: "Safe fixture".into(),
            mission: "Keep private storage separate".into(),
            values: vec![],
        });
    }
    daemon.set_control_plane_store(Some(
        crate::control_plane_store::ControlPlaneStoreConfig::Json(control_plane.clone()),
    ));
    let state = Arc::new(RwLock::new(daemon));
    let persist_request = state.write().await.control_plane_persist_request();
    persist_request.save().await.unwrap();
    let before_state = serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap();
    let before_tree = private_tree(private.path());
    let workspace = serde_json::json!({
        "rootPath": target,
        "companyName": "Boundary fixture",
        "mission": "Keep private storage separate",
        "values": [],
    });
    let rejected = match operation {
        Operation::Put => handle_put_workspace(serde_json::to_vec(&workspace).unwrap(), &state)
            .await
            .is_err(),
        Operation::Bootstrap => {
            let body = serde_json::json!({
                "workspace": workspace,
                "agent": {
                    "name": "Boundary lead",
                    "bio": "Isolated fixture",
                    "system": "Work only on the fixture",
                    "provider": "deterministic",
                    "model": "boundary-test",
                    "tools": ["read_file"],
                },
            });
            handle_bootstrap_workspace(serde_json::to_vec(&body).unwrap(), &state)
                .await
                .is_err()
        }
        Operation::Resume => {
            let review = handle_inspect_workspace(target.to_str().unwrap(), &state)
                .await
                .unwrap();
            let body = serde_json::json!({ "rootPath": target, "access": "ask", "reviewRevision": review.review_revision });
            handle_resume_workspace(serde_json::to_vec(&body).unwrap(), &state)
                .await
                .is_err()
        }
        Operation::Restore => {
            let mut snapshot = state.read().await.control_plane_snapshot();
            snapshot.workspace = Some(WorkspaceConfig {
                root_path: target,
                company_name: "Boundary fixture".into(),
                mission: "Keep private storage separate".into(),
                values: vec![],
            });
            state
                .write()
                .await
                .restore_control_plane_snapshot(snapshot)
                .is_err()
        }
    };
    let evidence_path = match relation {
        Relation::Ancestor => "private-archive/proof_proposal.json",
        Relation::Equal | Relation::Descendant | Relation::MissingDescendant => {
            "proof_proposal.json"
        }
    };
    let evidence_readable =
        match crate::routes::workspace_files::preview(&state, evidence_path.into()).await {
            Ok(preview) => {
                let preview = serde_json::to_value(preview).unwrap();
                let observed: serde_json::Value =
                    serde_json::from_str(preview["content"].as_str().unwrap()).unwrap();
                assert!(observed["proposal_id"] == "proposal");
                assert!(observed["owner_approval"].is_object());
                assert!(
                    observed == serde_json::from_slice::<serde_json::Value>(&evidence).unwrap(),
                    "generic preview returned different private proof bytes"
                );
                true
            }
            Err(_) => false,
        };
    let evidence_listed = crate::routes::workspace_files::list(&state)
        .await
        .ok()
        .is_some_and(|listing| {
            serde_json::to_string(&listing)
                .unwrap()
                .contains("proof_proposal.json")
        });
    assert!(
        rejected,
        "{operation:?} accepted {relation:?} private storage overlap"
    );
    assert!(
        !evidence_readable,
        "generic workspace preview exposed private fixture evidence"
    );
    assert!(
        !evidence_listed,
        "generic workspace listing exposed private fixture evidence"
    );
    assert!(
        serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap() == before_state,
        "rejected {operation:?} changed workspace or agent state"
    );
    assert!(
        private_tree(private.path()) == before_tree,
        "rejected {operation:?} changed persisted state or private archive"
    );
}

#[tokio::test]
async fn workspace_boundary_put_rejects_equal_private_store() {
    rejects_private_store_workspace(Operation::Put, Relation::Equal).await;
}
#[tokio::test]
async fn workspace_boundary_put_rejects_private_store_ancestor() {
    rejects_private_store_workspace(Operation::Put, Relation::Ancestor).await;
}
#[tokio::test]
async fn workspace_boundary_put_rejects_private_store_descendant() {
    rejects_private_store_workspace(Operation::Put, Relation::Descendant).await;
}
#[tokio::test]
async fn workspace_boundary_bootstrap_rejects_equal_private_store() {
    rejects_private_store_workspace(Operation::Bootstrap, Relation::Equal).await;
}
#[tokio::test]
async fn workspace_boundary_bootstrap_rejects_private_store_ancestor() {
    rejects_private_store_workspace(Operation::Bootstrap, Relation::Ancestor).await;
}
#[tokio::test]
async fn workspace_boundary_bootstrap_rejects_private_store_descendant() {
    rejects_private_store_workspace(Operation::Bootstrap, Relation::Descendant).await;
}
#[tokio::test]
async fn workspace_boundary_resume_rejects_equal_private_store() {
    rejects_private_store_workspace(Operation::Resume, Relation::Equal).await;
}
#[tokio::test]
async fn workspace_boundary_resume_rejects_private_store_ancestor() {
    rejects_private_store_workspace(Operation::Resume, Relation::Ancestor).await;
}
#[tokio::test]
async fn workspace_boundary_resume_rejects_private_store_descendant() {
    rejects_private_store_workspace(Operation::Resume, Relation::Descendant).await;
}

#[tokio::test]
async fn workspace_boundary_restore_rejects_equal_private_store() {
    rejects_private_store_workspace(Operation::Restore, Relation::Equal).await;
}
#[tokio::test]
async fn workspace_boundary_restore_rejects_private_store_ancestor() {
    rejects_private_store_workspace(Operation::Restore, Relation::Ancestor).await;
}
#[tokio::test]
async fn workspace_boundary_restore_rejects_private_store_descendant() {
    rejects_private_store_workspace(Operation::Restore, Relation::Descendant).await;
}
#[tokio::test]
async fn workspace_boundary_put_rejects_before_creating_private_store_descendant() {
    rejects_private_store_workspace(Operation::Put, Relation::MissingDescendant).await;
}
#[tokio::test]
async fn workspace_boundary_bootstrap_rejects_before_creating_private_store_descendant() {
    rejects_private_store_workspace(Operation::Bootstrap, Relation::MissingDescendant).await;
}

async fn metadata_workspace_change(operation: Operation, excludes_metadata: bool) {
    let private = private_directory();
    let safe_workspace = tempfile::tempdir().unwrap();
    let archive_parent = private.path().join("archive-area");
    let metadata_parent = private.path().join("work-area");
    // The archive's parent must itself be private: `initialize_owned_directory`
    // checks it. On Windows it inherits the private ACL of `private`.
    let archive_builder = &mut std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(archive_builder, 0o700);
    archive_builder.create(&archive_parent).unwrap();
    std::fs::create_dir(&metadata_parent).unwrap();
    let store_root = archive_parent.join("private-archive");
    crate::private_storage::initialize_owned_directory(&store_root).unwrap();
    let store = PrivateDirectory::open_existing(&store_root).unwrap();
    let metadata_file = metadata_parent.join("meeting-notes.json");
    let target = if excludes_metadata {
        let target = metadata_parent.join("team-workspace");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("public.txt"), b"public fixture").unwrap();
        target
    } else {
        metadata_parent
    };
    assert!(!crate::private_storage::workspace_boundary::overlaps(
        store.canonical_root().unwrap(),
        Some(&target),
    )
    .unwrap());
    if matches!(operation, Operation::Resume) {
        std::fs::write(
            target.join("anima.yaml"),
            "name: Metadata boundary fixture\nmission: Keep private reviews separate\nmodel: boundary-test\nprovider: deterministic\nagents:\n  - name: Boundary agent\n    bio: Isolated fixture\n    system: Work only on the fixture\n    tools: [read_file]\n",
        )
        .unwrap();
    }
    let mut daemon = DaemonState::new();
    daemon.publication_store = Some(store);
    daemon.published_files = crate::published_files::archived_fixture();
    if matches!(operation, Operation::Put | Operation::Restore) {
        daemon.workspace = Some(WorkspaceConfig {
            root_path: safe_workspace.path().to_path_buf(),
            company_name: "Safe fixture".into(),
            mission: "Keep private reviews separate".into(),
            values: vec![],
        });
    }
    daemon.set_control_plane_store(Some(
        crate::control_plane_store::ControlPlaneStoreConfig::Json(metadata_file.clone()),
    ));
    let state = Arc::new(RwLock::new(daemon));
    let request = state.write().await.control_plane_persist_request();
    request.save().await.unwrap();
    let persisted: crate::control_plane_store::ControlPlaneSnapshot =
        serde_json::from_slice(&std::fs::read(&metadata_file).unwrap()).unwrap();
    assert_eq!(
        persisted.published_files,
        crate::published_files::archived_fixture()
    );
    assert_eq!(
        metadata_file
            .canonicalize()
            .unwrap()
            .starts_with(target.canonicalize().unwrap()),
        !excludes_metadata,
    );
    let before_state = serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap();
    let before_tree = private_tree(private.path());
    let before_archive = private_tree(&archive_parent);
    let workspace = serde_json::json!({
        "rootPath": target,
        "companyName": "Metadata boundary fixture",
        "mission": "Keep private reviews separate",
        "values": [],
    });
    let accepted = match operation {
        Operation::Put => handle_put_workspace(serde_json::to_vec(&workspace).unwrap(), &state)
            .await
            .is_ok(),
        Operation::Bootstrap => {
            let body = serde_json::json!({
                "workspace": workspace,
                "agent": {
                    "name": "Boundary lead",
                    "bio": "Isolated fixture",
                    "system": "Work only on the fixture",
                    "provider": "deterministic",
                    "model": "boundary-test",
                    "tools": ["read_file"],
                },
            });
            handle_bootstrap_workspace(serde_json::to_vec(&body).unwrap(), &state)
                .await
                .is_ok()
        }
        Operation::Resume => {
            let review = handle_inspect_workspace(target.to_str().unwrap(), &state)
                .await
                .unwrap();
            let body = serde_json::json!({ "rootPath": target, "access": "ask", "reviewRevision": review.review_revision });
            handle_resume_workspace(serde_json::to_vec(&body).unwrap(), &state)
                .await
                .is_ok()
        }
        Operation::Restore => {
            let mut snapshot = state.read().await.control_plane_snapshot();
            snapshot.workspace = Some(WorkspaceConfig {
                root_path: target.clone(),
                company_name: "Metadata boundary fixture".into(),
                mission: "Keep private reviews separate".into(),
                values: vec![],
            });
            state
                .write()
                .await
                .restore_control_plane_snapshot(snapshot)
                .is_ok()
        }
    };
    let metadata_readable =
        match crate::routes::workspace_files::preview(&state, "meeting-notes.json".into()).await {
            Ok(preview) => {
                let preview = serde_json::to_value(preview).unwrap();
                let observed: crate::control_plane_store::ControlPlaneSnapshot =
                    serde_json::from_str(preview["content"].as_str().unwrap()).unwrap();
                assert_eq!(
                    observed.published_files,
                    crate::published_files::archived_fixture()
                );
                true
            }
            Err(_) => false,
        };
    let metadata_listed = crate::routes::workspace_files::list(&state)
        .await
        .ok()
        .is_some_and(|listing| {
            serde_json::to_string(&listing)
                .unwrap()
                .contains("meeting-notes.json")
        });
    assert_eq!(
        accepted, excludes_metadata,
        "{operation:?} did not enforce the configured metadata file boundary"
    );
    assert!(
        !metadata_readable,
        "generic preview exposed private review text"
    );
    assert!(
        !metadata_listed,
        "generic listing exposed configured metadata"
    );
    assert!(
        private_tree(&archive_parent) == before_archive,
        "workspace change altered separate private archive"
    );
    if excludes_metadata {
        let guard = state.read().await;
        assert!(guard.workspace.as_ref().unwrap().root_path == target.canonicalize().unwrap());
        drop(guard);
        let public = crate::routes::workspace_files::preview(&state, "public.txt".into())
            .await
            .unwrap();
        assert!(serde_json::to_value(public).unwrap()["content"] == "public fixture");
    } else {
        assert!(
            serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap()
                == before_state,
            "rejected {operation:?} changed workspace, agents, or private metadata"
        );
        assert!(
            private_tree(private.path()) == before_tree,
            "rejected {operation:?} changed metadata or private archive"
        );
    }
}

#[tokio::test]
async fn workspace_boundary_metadata_put_rejects_workspace_containing_configured_file() {
    metadata_workspace_change(Operation::Put, false).await;
}
#[tokio::test]
async fn workspace_boundary_metadata_bootstrap_rejects_workspace_containing_configured_file() {
    metadata_workspace_change(Operation::Bootstrap, false).await;
}
#[tokio::test]
async fn workspace_boundary_metadata_resume_rejects_workspace_containing_configured_file() {
    metadata_workspace_change(Operation::Resume, false).await;
}
#[tokio::test]
async fn workspace_boundary_metadata_restore_rejects_workspace_containing_configured_file() {
    metadata_workspace_change(Operation::Restore, false).await;
}
#[tokio::test]
async fn workspace_boundary_metadata_allows_subdirectory_excluding_configured_file() {
    metadata_workspace_change(Operation::Put, true).await;
}
