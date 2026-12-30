use std::io;
use std::path::Path;

use verifysign::{CodeSignVerifier, Revocation, VerifyPolicy};

use super::locked_bytes;

pub(super) fn publisher(path: &Path) -> io::Result<String> {
    let verifier = CodeSignVerifier::new(VerifyPolicy::new().revocation(Revocation::Chain))
        .map_err(io::Error::other)?;
    let signature = verifier.verify_file(path).map_err(|error| {
        io::Error::other(format!(
            "Windows could not verify the Authenticode signature of {} ({error})",
            path.file_name().unwrap_or_default().to_string_lossy()
        ))
    })?;
    Ok(signature.sha256_thumbprint())
}

pub(super) fn check_publisher(actual: &str, expected: &str) -> io::Result<()> {
    if actual.is_empty() || actual != expected {
        return Err(io::Error::other(
            "The Windows signing certificate does not match this installation",
        ));
    }
    Ok(())
}

pub(super) fn check_metadata(bytes: &[u8], version: &str) -> io::Result<()> {
    let invalid = || {
        io::Error::other(
            "The signed installer does not match the expected Anima Windows x64 release",
        )
    };
    let image = pelite::PeFile::from_bytes(bytes).map_err(|_| invalid())?;
    let resources = image.resources().map_err(|_| invalid())?;
    let info = resources.version_info().map_err(|_| invalid())?;
    let languages = info.translation();
    let name = format!("anima_{version}_x64-setup.exe");
    if languages.is_empty()
        || !languages.iter().all(|&lang| {
            [
                ("ProductName", "Anima"),
                ("InternalName", "dev.animaos.anima.windows-x64.setup"),
                ("OriginalFilename", name.as_str()),
                ("ProductVersion", version),
                ("FileVersion", version),
            ]
            .into_iter()
            .all(|(key, value)| info.value(lang, key).as_deref() == Some(value))
        })
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn check_setup(
    path: &Path,
    bytes: &[u8],
    version: &str,
    expected: &str,
) -> io::Result<()> {
    check_publisher(&publisher(path)?, expected)?;
    check_metadata(bytes, version)
}

pub(crate) fn verify_installer(path: &Path) -> io::Result<()> {
    let (_lock, bytes) = locked_bytes(path)?;
    let pin = publisher(&std::env::current_exe()?)?;
    check_setup(path, &bytes, crate::APP_VERSION, &pin)
}
