//! Only an explicit installation contacts a pinned model or runtime source.
use super::ServiceError;
use reqwest::{redirect, Client, Url};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, SystemTime},
};
use tokio::io::{AsyncWriteExt, BufWriter};

#[derive(Clone, Copy)]
pub(crate) struct Asset {
    pub source: &'static str,
    pub name: &'static str,
    pub size: usize,
    pub digest: &'static str,
}

impl Asset {
    pub(crate) fn path(&self, directory: &Path) -> PathBuf {
        directory.join(self.name.rsplit('/').next().unwrap_or(self.name))
    }

    fn metadata(&self, directory: &Path) -> Option<std::fs::Metadata> {
        let entry = self.path(directory).symlink_metadata().ok()?;
        (entry.is_file() && entry.len() == self.size as u64).then_some(entry)
    }

    pub(crate) fn verify(&self, directory: &Path) -> bool {
        matches_file(&self.path(directory), self.size as u64, self.digest)
    }

    pub(crate) fn read(&self, directory: &Path) -> Result<Vec<u8>, ServiceError> {
        self.metadata(directory).ok_or(ServiceError::Unavailable)?;
        let mut bytes = Vec::with_capacity(self.size + 1);
        std::fs::File::open(self.path(directory))
            .and_then(|file| file.take(self.size as u64 + 1).read_to_end(&mut bytes))
            .map_err(|_| ServiceError::Unavailable)?;
        (bytes.len() == self.size && hex::encode(Sha256::digest(&bytes)) == self.digest)
            .then_some(bytes)
            .ok_or(ServiceError::Unavailable)
    }

    async fn download(
        &self,
        request: reqwest::RequestBuilder,
        directory: &Path,
        received: &AtomicUsize,
    ) -> Result<(), ServiceError> {
        let mut response = request.send().await.map_err(|_| ServiceError::Failed)?;
        if response.status() != reqwest::StatusCode::OK
            || response
                .content_length()
                .is_some_and(|len| len != self.size as u64)
        {
            return Err(ServiceError::Failed);
        }
        let (handle, temp) = tempfile::NamedTempFile::new_in(directory)
            .map_err(|_| ServiceError::Unavailable)?
            .into_parts();
        let mut file = BufWriter::with_capacity(512 * 1024, tokio::fs::File::from_std(handle));
        let mut hash = Sha256::new();
        let mut remaining = self.size;
        while let Some(chunk) = response.chunk().await.map_err(|_| ServiceError::Failed)? {
            remaining = remaining
                .checked_sub(chunk.len())
                .ok_or(ServiceError::Failed)?;
            file.write_all(&chunk)
                .await
                .map_err(|_| ServiceError::Unavailable)?;
            hash.update(&chunk);
            received.fetch_add(chunk.len(), Ordering::Relaxed);
        }
        if remaining != 0 || hex::encode(hash.finalize()) != self.digest {
            return Err(ServiceError::Failed);
        }
        file.flush().await.map_err(|_| ServiceError::Unavailable)?;
        drop(file);
        temp.persist(self.path(directory))
            .map_err(|_| ServiceError::Unavailable)
    }
}

pub(super) fn matches_file(path: &Path, size: u64, digest: &str) -> bool {
    if !path
        .symlink_metadata()
        .is_ok_and(|entry| entry.is_file() && entry.len() == size)
    {
        return false;
    }
    std::fs::File::open(path)
        .and_then(|file| copy_digest(file, io::sink(), size))
        .is_ok_and(|actual| actual == digest)
}

pub(super) fn copy_digest(
    reader: impl Read,
    mut writer: impl Write,
    size: u64,
) -> io::Result<String> {
    let mut reader = reader.take(size + 1);
    let mut hash = Sha256::new();
    let mut block = vec![0; 256 * 1024];
    loop {
        let n = reader.read(&mut block)?;
        if n == 0 {
            if reader.limit() != 1 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            return Ok(hex::encode(hash.finalize()));
        }
        hash.update(&block[..n]);
        writer.write_all(&block[..n])?;
    }
}

fn trusted_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            matches!(
                host,
                "huggingface.co"
                    | "cdn-lfs.huggingface.co"
                    | "cdn-lfs.hf.co"
                    | "cas-bridge.xethub.hf.co"
                    | "release-assets.githubusercontent.com"
            ) || host.ends_with(".cdn.hf.co")
        })
}

pub(super) async fn install(
    pack: &[Asset],
    directory: &Path,
    received: &AtomicUsize,
) -> Result<(), ServiceError> {
    let client = Client::builder()
        .no_proxy()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() <= 4 && trusted_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| ServiceError::Unavailable)?;
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|_| ServiceError::Unavailable)?;
    for &asset in pack {
        let root = directory.to_owned();
        if tokio::task::spawn_blocking(move || asset.verify(&root))
            .await
            .map_err(|_| ServiceError::Failed)?
        {
            received.fetch_add(asset.size, Ordering::Relaxed);
        } else {
            let request = client.get(format!("{}/{}", asset.source, asset.name));
            asset.download(request, directory, received).await?;
        }
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Verification(Option<(Vec<SystemTime>, bool)>);

impl Verification {
    pub(super) fn ready(&mut self, pack: &[Asset], directory: &Path) -> bool {
        let mut times = Vec::with_capacity(pack.len());
        for asset in pack {
            let Some(metadata) = asset.metadata(directory) else {
                return false;
            };
            if let Ok(time) = metadata.modified() {
                times.push(time);
            }
        }
        if let Some((previous, ready)) = &self.0 {
            if *previous == times {
                return *ready;
            }
        }
        let ready = pack.iter().all(|asset| asset.verify(directory));
        self.0 = (times.len() == pack.len()).then_some((times, ready));
        ready
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST: Asset = Asset {
        source: "https://huggingface.co",
        name: "voices/test.bin",
        size: 3,
        digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };

    #[test]
    fn exact_bytes_and_size_are_required_for_status_and_loading() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        assert!(TEST.read(root).is_err());
        for bytes in [b"abc".as_slice(), b"bad", b"abcd", b"ab"] {
            std::fs::write(TEST.path(root), bytes).unwrap();
            assert_eq!(TEST.read(root).is_ok(), bytes == b"abc");
            assert_eq!(
                Verification::default().ready(&[TEST], root),
                bytes == b"abc"
            );
        }
    }

    #[tokio::test]
    async fn only_a_complete_verified_transfer_replaces_the_original() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(TEST.path(root), b"old").unwrap();
        let app = axum::Router::new()
            .route("/short", axum::routing::get(|| async { "ab" }))
            .route("/oversize", axum::routing::get(|| async { "abcd" }))
            .route("/wrong", axum::routing::get(|| async { "bad" }))
            .route("/verified", axum::routing::get(|| async { "abc" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = Client::builder().no_proxy().build().unwrap();
        let get = |path| client.get(format!("http://{address}/{path}"));
        for path in ["missing", "short", "oversize", "wrong"] {
            assert!(TEST
                .download(get(path), root, &AtomicUsize::new(0))
                .await
                .is_err());
            assert_eq!(std::fs::read(TEST.path(root)).unwrap(), b"old");
            assert_eq!(std::fs::read_dir(root).unwrap().count(), 1);
        }
        let progress = AtomicUsize::new(0);
        TEST.download(get("verified"), root, &progress)
            .await
            .unwrap();
        assert_eq!(progress.load(Ordering::Relaxed), 3);
        assert_eq!(TEST.read(root).unwrap(), b"abc");
        server.abort();
    }

    #[test]
    fn only_model_and_release_cdn_redirects_are_followed() {
        assert!(trusted_redirect(
            &Url::parse("https://us.aws.cdn.hf.co/blob").unwrap()
        ));
        assert!(trusted_redirect(
            &Url::parse("https://release-assets.githubusercontent.com/file").unwrap()
        ));
        for url in [
            "https://release-assets.githubusercontent.com.evil.test/file",
            "http://huggingface.co",
            "https://evilcdn.hf.co",
            "https://cdn.hf.co.evil.test",
            "https://127.0.0.1",
            "https://user@huggingface.co",
            "https://huggingface.co:444",
        ] {
            assert!(!trusted_redirect(&Url::parse(url).unwrap()));
        }
    }
}
