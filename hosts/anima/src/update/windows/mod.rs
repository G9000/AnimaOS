//! Native Windows packages use the installed app's Authenticode identity.
//! Portable archives, keys and rollback markers are never used here.

mod apply;
mod recovery;
#[cfg(test)]
mod tests;
mod trust;

use std::fs::{self, File};
use std::io::{self, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use semver::Version;
use serde::Deserialize;

use super::release::{download, read_body, GITHUB_API, REPO};
use super::verify::sha256_hex;
use super::UpdateError;
use crate::paths::AnimaPaths;

pub(crate) use apply::{apply_update, handoff_started, last_failure, recover_update, Handoff};
pub(crate) use recovery::{before_start, confirm, registered};
pub(crate) use trust::verify_installer;

const MAX_SETUP_BYTES: u64 = 256 * 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const SETUP: &str = "windows-setup.exe";

pub(crate) fn channel(version: &str) -> Option<&'static str> {
    let version = Version::parse(version).ok()?;
    if !version.build.is_empty()
        || [version.major, version.minor, version.patch]
            .iter()
            .any(|&v| v > u16::MAX.into())
    {
        return None;
    }
    if version.pre.is_empty() {
        return Some("stable");
    }
    version
        .pre
        .as_str()
        .strip_prefix("preview.")?
        .parse::<u64>()
        .ok()?;
    Some("preview")
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    name: Option<String>,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
}

#[derive(Debug, PartialEq, Eq)]
struct Candidate {
    version: Version,
    size: u64,
}

fn setup_name(version: &Version) -> String {
    format!("anima_{version}_x64-setup.exe")
}

fn select(release: &Release, current: &Version, track: &str) -> Option<Candidate> {
    if release.draft || !release.prerelease || release.tag_name != format!("windows-{track}") {
        return None;
    }
    let title = release.name.as_deref()?;
    let version =
        Version::parse(title.strip_prefix("Anima ")?.strip_suffix(" for Windows")?).ok()?;
    if version <= *current || channel(&version.to_string()) != Some(track) {
        return None;
    }
    let size = |name: &str, limit| {
        let mut matches = release.assets.iter().filter(|asset| asset.name == name);
        let asset = matches.next()?;
        (matches.next().is_none() && asset.state == "uploaded" && (1..=limit).contains(&asset.size))
            .then_some(asset.size)
    };
    let name = setup_name(&version);
    size(&format!("{name}.sha256"), 512)?;
    Some(Candidate {
        version,
        size: size(&name, MAX_SETUP_BYTES)?,
    })
}

fn checksum(bytes: &[u8], name: &str) -> Result<String, UpdateError> {
    let mut parts = std::str::from_utf8(bytes)
        .map_err(|_| UpdateError::Checksum)?
        .split_ascii_whitespace();
    let digest = parts
        .next()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    if parts.next() != Some(name) || parts.next().is_some() {
        return Err(UpdateError::Checksum);
    }
    digest
        .map(str::to_ascii_lowercase)
        .ok_or(UpdateError::Checksum)
}

#[derive(Debug, Clone)]
pub(crate) struct Staged {
    pub(crate) version: String,
    digest: String,
}

impl Staged {
    pub(crate) fn newer(version: String, digest: String) -> io::Result<Self> {
        let current = Version::parse(crate::APP_VERSION).map_err(io::Error::other)?;
        let requested = Version::parse(&version).map_err(io::Error::other)?;
        if requested <= current
            || channel(&version).is_none()
            || channel(&version) != channel(crate::APP_VERSION)
            || digest.len() != 64
            || !digest.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(io::Error::other("Invalid Windows update request"));
        }
        Ok(Self { version, digest })
    }

    // Keep the file locked against writes and replacement through process creation.
    fn open(&self, path: &Path, publisher: &str) -> io::Result<File> {
        let (file, bytes) = locked_bytes(path)?;
        if sha256_hex(&bytes) != self.digest {
            return Err(io::Error::other(UpdateError::Checksum));
        }
        trust::check_setup(path, &bytes, &self.version, publisher)?;
        Ok(file)
    }
}

fn locked_bytes(path: &Path) -> io::Result<(File, Vec<u8>)> {
    use std::io::Read;
    let file = File::options().read(true).share_mode(1).open(path)?;
    let len = file.metadata()?.len();
    if !(1..=MAX_SETUP_BYTES).contains(&len) {
        return Err(io::Error::other("Invalid Windows installer size"));
    }
    let mut bytes = Vec::with_capacity(len as usize);
    (&file).take(MAX_SETUP_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != len {
        return Err(io::Error::other("Incomplete Windows installer"));
    }
    Ok((file, bytes))
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, UpdateError> {
    tokio::task::spawn_blocking(job)
        .await
        .map_err(io::Error::other)?
        .map_err(UpdateError::Io)
}

const PROFILE_OVERRIDES: &[&str] = &[
    "ANIMA_HOME",
    "ANIMAOS_RS_CONTROL_PLANE_FILE",
    "ANIMAOS_RS_HISTORY_SQLITE_FILE",
    "ANIMAOS_RS_PROVIDER_KEYS_FILE",
    "ANIMAOS_RS_MEMORY_FILE",
    "ANIMAOS_RS_MEMORY_SQLITE_FILE",
    "ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE",
    "ANIMAOS_RS_DURABLE_PROFILE_FILE",
    "ANIMAOS_RS_CHECKPOINT_ROOT",
    "ANIMAOS_RS_TOOL_RESULTS_DIR",
    "ANIMAOS_RS_DOCUMENT_EDITS_DIR",
];

fn check_profile() -> io::Result<()> {
    if PROFILE_OVERRIDES
        .iter()
        .any(|key| std::env::var_os(key).is_some())
        || std::env::var("ANIMAOS_RS_PERSISTENCE_MODE")
            .is_ok_and(|v| v.eq_ignore_ascii_case("postgres"))
    {
        return Err(io::Error::other(
            "This profile uses custom data locations. Back up your data and update Anima manually.",
        ));
    }
    Ok(())
}

pub(crate) async fn identity() -> Result<String, UpdateError> {
    check_profile()?;
    if !registered() {
        return Err(UpdateError::ManagedInstallation);
    }
    blocking(|| trust::publisher(&std::env::current_exe()?)).await
}

pub(crate) async fn prepare(run: &Path, candidate: Staged) -> Result<Handoff, UpdateError> {
    let signer = identity().await?;
    let run = run.to_owned();
    blocking(move || {
        candidate.open(&run.join(SETUP), &signer)?;
        Handoff::prepare(&run, candidate, &signer)
    })
    .await
}

async fn lookup(
    client: &Client,
    api: &str,
    current: &Version,
    track: &str,
) -> Result<Option<Candidate>, UpdateError> {
    let url = format!("{api}/repos/{REPO}/releases/tags/windows-{track}");
    let response = client
        .get(url)
        .timeout(Duration::from_secs(15))
        .send()
        .await?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let body = read_body(response, MAX_RESPONSE_BYTES).await?;
    let release = serde_json::from_slice(&body)
        .map_err(|_| UpdateError::Http("Invalid Windows release information".into()))?;
    Ok(select(&release, current, track))
}

pub(crate) async fn stage(
    paths: &AnimaPaths,
    track: &str,
    signer: String,
    progress: impl Fn(&str),
) -> Result<Option<Staged>, UpdateError> {
    stage_from(
        paths,
        track,
        signer,
        progress,
        GITHUB_API,
        "https://github.com",
    )
    .await
}

async fn stage_from(
    paths: &AnimaPaths,
    track: &str,
    signer: String,
    progress: impl Fn(&str),
    api: &str,
    host: &str,
) -> Result<Option<Staged>, UpdateError> {
    let current = Version::parse(crate::APP_VERSION).map_err(io::Error::other)?;
    let client = super::http_client()?;
    let Some(candidate) = lookup(&client, api, &current, track).await? else {
        return Ok(None);
    };
    let name = setup_name(&candidate.version);
    // Never use a download URL or a filesystem path supplied by release metadata.
    let url = format!("{host}/{REPO}/releases/download/windows-{track}/{name}");
    let hash = download(&client, &format!("{url}.sha256"), 512).await?;
    let requested = Staged::newer(candidate.version.to_string(), checksum(&hash, &name)?)?;
    let target = paths.run.join(SETUP);
    if target.is_file() {
        let (request, path, pin) = (requested.clone(), target.clone(), signer.clone());
        if blocking(move || Ok(request.open(&path, &pin).is_ok())).await? {
            return Ok(Some(requested));
        }
    }
    progress("Downloading Windows update");
    let bytes = download(&client, &url, candidate.size).await?;
    if bytes.len() as u64 != candidate.size {
        return Err(UpdateError::Checksum);
    }
    progress("Verifying Windows update");
    blocking(move || {
        let pending = target.with_file_name("windows-setup.pending.exe");
        remove_if_present(&pending)?;
        let result = (|| {
            if sha256_hex(&bytes) != requested.digest {
                return Err(io::Error::other(UpdateError::Checksum));
            }
            let mut file = File::options()
                .write(true)
                .create_new(true)
                .open(&pending)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            drop(bytes);
            requested.open(&pending, &signer)?;
            fs::rename(&pending, target)?;
            Ok(Some(requested))
        })();
        if result.is_err() {
            let _ = remove_if_present(&pending);
        }
        result
    })
    .await
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}
