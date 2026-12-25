use super::*;

fn private_root(directory: &test_support::PrivateTestDirectory) -> std::path::PathBuf {
    let root = directory.path().join("private-child");
    initialize_owned_directory(&root).unwrap();
    root
}

#[test]
fn private_initialization_does_not_reset_an_insecure_existing_root() {
    let directory = test_support::private_directory();
    let root = private_root(&directory);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(initialize_owned_directory(&root).is_err());
        assert_eq!(
            std::fs::metadata(&root).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }
    #[cfg(windows)]
    {
        use win_custody::{current_user_sid_string, SecurityDescriptor};
        let user = current_user_sid_string().unwrap();
        SecurityDescriptor::from_sddl(&format!("D:P(A;OICI;FA;;;{user})(A;OICI;FR;;;WD)"))
            .unwrap()
            .apply_to_tree(&root, true)
            .unwrap();
        assert!(initialize_owned_directory(&root).is_err());
        assert!(PrivateDirectory::open_existing(&root).is_err());
    }
}
