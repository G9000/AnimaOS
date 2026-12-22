//! Directory custody shared by project knowledge, local skill runtimes and saved output receipts.
use crate::tools::workspace_bytes::WorkspaceBytes;
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc};
pub(crate) mod workspace_boundary;

/// Called only within the declared profile-directory initialization gate.
/// Existing roots are verified and never have their permissions reset.
pub(crate) fn initialize_owned_directory(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Private directory path must be absolute".into());
    }
    let parent_path = path
        .parent()
        .ok_or("Private directory parent is unavailable")?;
    let name = path
        .file_name()
        .ok_or("Private directory name is invalid")?;
    reject_reparse_directory(parent_path)?;
    let parent =
        WorkspaceBytes::open(parent_path).map_err(|_| "Private directory parent is unavailable")?;
    verify_private_directory(parent_path, &parent, true)?;
    let directory = parent
        .held_directory()
        .map_err(|_| "Private directory parent is unavailable")?;
    #[cfg(windows)]
    let created = {
        use win_custody::{current_user_sid_string, SecurityDescriptor};
        let user =
            current_user_sid_string().map_err(|_| "Private directory owner is unavailable")?;
        SecurityDescriptor::from_sddl(&format!("O:{user}D:P(A;OICI;FA;;;{user})(A;OICI;FA;;;SY)"))
            .map_err(|_| "Private permissions are invalid")?
            .create_directory(path)
    };
    #[cfg(not(windows))]
    let created = {
        #[cfg(unix)]
        let mut builder = cap_std::fs::DirBuilder::new();
        #[cfg(not(unix))]
        let builder = cap_std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use cap_std::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        directory.create_dir_with(name, &builder)
    };
    match created {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err("Private directory could not be created".into()),
    }
    let named = directory
        .symlink_metadata(name)
        .map_err(|_| "Private directory is unavailable")?;
    if !named.is_dir() || crate::tools::workspace_bytes::linked(&named) {
        return Err("Private directory is unsupported".into());
    }
    let held = WorkspaceBytes::open(path).map_err(|_| "Private directory is unavailable")?;
    use cap_fs_ext::MetadataExt;
    let captured = held
        .held_directory()
        .and_then(|directory| directory.dir_metadata())
        .map_err(|_| "Private directory is unavailable")?;
    if (named.dev(), named.ino()) != (captured.dev(), captured.ino()) {
        return Err("Private directory changed".into());
    }
    verify_private_directory(path, &held, false)?;
    verify_private_directory(parent_path, &parent, true)
}

pub(crate) fn verify_private_directory(
    path: &Path,
    held: &WorkspaceBytes,
    parent: bool,
) -> Result<(), String> {
    use cap_fs_ext::MetadataExt;
    let directory = held
        .held_directory()
        .map_err(|_| "Private directory is unavailable")?;
    let before = directory
        .dir_metadata()
        .map_err(|_| "Private directory is unavailable")?;
    #[cfg(windows)]
    {
        use win_custody::{current_user_sid_string, ObjectSecurityDescriptor, OwnedSid};
        let _ = path;
        let file = directory
            .try_clone()
            .map_err(|_| "Private directory is unavailable")?
            .into_std_file();
        let descriptor = ObjectSecurityDescriptor::query_file_handle(&file)
            .map_err(|_| "Private permissions are unavailable")?;
        let user = OwnedSid::from_string(
            &current_user_sid_string().map_err(|_| "Private owner is unavailable")?,
        )
        .map_err(|_| "Private owner is invalid")?;
        verify_windows_descriptor(&descriptor, &user, parent)?;
    }
    #[cfg(unix)]
    {
        use cap_std::fs::PermissionsExt;
        let _ = (path, parent);
        if before.permissions().mode() & 0o077 != 0 {
            return Err("Private directory is not private to its owner".into());
        }
    }
    let after = directory
        .dir_metadata()
        .map_err(|_| "Private directory is unavailable")?;
    if (before.dev(), before.ino()) != (after.dev(), after.ino()) {
        return Err("Private directory changed".into());
    }
    Ok(())
}

fn reject_reparse_directory(path: &Path) -> Result<(), String> {
    let metadata =
        std::fs::symlink_metadata(path).map_err(|_| "Private directory is unavailable")?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Private directory is unsupported".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("Private directory is unsupported".into());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn verify_windows_descriptor(
    descriptor: &win_custody::ObjectSecurityDescriptor,
    user: &win_custody::OwnedSid,
    parent: bool,
) -> Result<(), String> {
    use win_custody::OwnedSid;
    let system = OwnedSid::from_string("S-1-5-18").map_err(|_| "System owner is invalid")?;
    let admins =
        OwnedSid::from_string("S-1-5-32-544").map_err(|_| "Administrator owner is invalid")?;
    let creator = OwnedSid::from_string("S-1-3-0").map_err(|_| "Creator owner is invalid")?;
    let owner = descriptor
        .owner()
        .map_err(|_| "Private owner is unavailable")?;
    if !owner.matches(user) && !owner.matches(&system) && !owner.matches(&admins) {
        return Err("Private directory owner is untrusted".into());
    }
    let dacl = descriptor
        .dacl()
        .map_err(|_| "Private permissions are unavailable")?;
    let mut user_access = 0;
    for ace in dacl.allowed_aces() {
        if ace.trustee_matches(user) {
            if ace.flags() & 0x08 == 0 {
                user_access |= map_generic_file_access(ace.mask());
            }
        } else if ace.trustee_matches(&system)
            || (parent && ace.trustee_matches(&admins))
            // An inherit-only CREATOR OWNER entry resolves to our explicit
            // owner on the fresh child; it grants nobody control of the parent.
            || (parent && ace.flags() & 0x08 != 0 && ace.trustee_matches(&creator))
        {
            continue;
        } else if !parent || !parent_read_only_access(ace.mask()) {
            return Err("Private directory is not private to its owner".into());
        }
    }
    if user_access & 0x001f01ff != 0x001f01ff
        || (!parent
            && descriptor
                .control()
                .map_err(|_| "Private permissions are unavailable")?
                & 0x1000
                == 0)
    {
        return Err("Private directory is not private to its owner".into());
    }
    Ok(())
}

#[cfg(windows)]
fn map_generic_file_access(mut mask: u32) -> u32 {
    for (generic, mapped) in [
        (0x80000000, 0x00120089), // GENERIC_READ
        (0x40000000, 0x00120116), // GENERIC_WRITE
        (0x20000000, 0x001200a0), // GENERIC_EXECUTE
        (0x10000000, 0x001f01ff), // GENERIC_ALL
    ] {
        if mask & generic != 0 {
            mask = (mask & !generic) | mapped;
        }
    }
    mask
}

#[cfg(windows)]
fn parent_read_only_access(mask: u32) -> bool {
    // Unknown rights fail closed, including inheritable ACEs. Only list/read,
    // read EA/attributes, traverse, READ_CONTROL and SYNCHRONIZE are harmless
    // on the parent of an atomically protected private child.
    mask & (0x40000000 | 0x10000000) == 0 && map_generic_file_access(mask) & !0x001200a9 == 0
}

#[derive(Clone)]
pub(crate) struct PrivateDirectory {
    root: Arc<WorkspaceBytes>,
    owner: Option<crate::profile_owner::ProfileOwner>,
}

impl PrivateDirectory {
    pub(crate) fn with_owner(
        mut self,
        owner: crate::profile_owner::ProfileOwner,
    ) -> Result<Self, String> {
        owner
            .ensure_owned()
            .map_err(|_| "Profile ownership was lost")?;
        self.owner = Some(owner);
        Ok(self)
    }
    fn ensure_owner(&self) -> Result<(), String> {
        self.owner.as_ref().map_or(Ok(()), |owner| {
            owner
                .ensure_owned()
                .map_err(|_| "Profile ownership was lost".into())
        })
    }
    pub(crate) fn canonical_root(&self) -> Result<&Path, String> {
        use cap_fs_ext::MetadataExt;
        self.ensure_owner()?;
        let named = WorkspaceBytes::open(&self.root.canonical_root)
            .map_err(|_| "Private directory custody is unavailable")?;
        let named = named
            .held_directory()
            .and_then(|directory| directory.dir_metadata())
            .map_err(|_| "Private directory custody is unavailable")?;
        let held = self
            .root
            .held_directory()
            .and_then(|directory| directory.dir_metadata())
            .map_err(|_| "Private directory custody is unavailable")?;
        if (named.dev(), named.ino()) != (held.dev(), held.ino()) {
            return Err("Private directory custody changed".into());
        }
        verify_private_directory(&self.root.canonical_root, &self.root, false)?;
        Ok(&self.root.canonical_root)
    }
    pub(crate) fn profile_key(&self) -> String {
        hex::encode(Sha256::digest(
            self.root
                .canonical_root
                .as_os_str()
                .to_string_lossy()
                .as_bytes(),
        ))
    }

    pub(crate) fn open_existing(root: &Path) -> Result<Self, String> {
        if !root.is_absolute() {
            return Err("Private directory requires an absolute owned directory".into());
        }
        reject_reparse_directory(root)?;
        let root = WorkspaceBytes::open(root).map_err(|_| "Private directory is unavailable")?;
        verify_private_directory(&root.canonical_root, &root, false)?;
        Ok(Self {
            root: Arc::new(root),
            owner: None,
        })
    }
}

#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;
#[cfg(all(test, windows))]
mod windows_tests;
