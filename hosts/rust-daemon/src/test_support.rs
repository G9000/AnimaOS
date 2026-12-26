//! Preconditions shared by unit-test fixtures.
use std::path::PathBuf;

/// A fresh temporary directory only its owner can open. Unix temporary
/// directories follow the umask and are usually world readable, which the
/// private stores under test correctly refuse as a root or parent.
pub(crate) fn private_tempdir() -> std::io::Result<tempfile::TempDir> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new()
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()
    }
    #[cfg(not(unix))]
    tempfile::tempdir()
}

/// The built example `name` from the profile directory of this test binary.
/// Cargo has moved test binaries between `deps/` and `build/<package>/<hash>/out/`,
/// while examples stay in `<profile>/examples/`, so search upwards for them.
pub(crate) fn example_peer(name: &str) -> PathBuf {
    let harness = std::env::current_exe().expect("test executable path");
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    harness
        .ancestors()
        .skip(1)
        .map(|directory| directory.join("examples").join(&file))
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| panic!("build the {name} example before the tests that launch it"))
}
