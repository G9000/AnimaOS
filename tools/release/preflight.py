"""Read-only portable release checks. Requires Python 3.11+, no third-party packages."""

import argparse
import base64
import hashlib
import json
import os
import stat
import subprocess
import sys
import tarfile
import tomllib
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PUBLIC_KEY = ROOT / "hosts/anima/release-key.pub"
UPSTREAM = "G9000/animaos"
# Keep in sync with hosts/anima/src/update/{release,verify}.rs.
MAX_ARCHIVE = 200 * 1024 * 1024
MAX_BINARY = 512 * 1024 * 1024
MAX_SIDECAR = 4 * 1024 * 1024
TARGETS = {
    "anima-aarch64-apple-darwin.tar.gz": "aarch64-apple-darwin",
    "anima-x86_64-pc-windows-msvc.zip": "x86_64-pc-windows-msvc",
}


def check_key(text):
    lines = text.splitlines()
    try:
        if (
            len(lines) == 2
            and lines[0].startswith("untrusted comment: ")
            and "placeholder" not in text.lower()
        ):
            packet = base64.b64decode(lines[1], validate=True)
            if len(lines[1]) == 56 and len(packet) == 42 and packet[:2] == b"Ed" and any(packet[10:]):
                return lines[1].encode("ascii")
    except ValueError:
        pass
    raise ValueError(
        "hosts/anima/release-key.pub is a placeholder or malformed. "
        "Commit a two-line Ed25519 minisign public key before tagging. "
        "See tools/release/README.md. Never commit the private key."
    )


def check_identity(version, tag, repository, slug):
    if not version or tag != f"v{version}":
        raise ValueError(f"Expected tag v{version} from Cargo.toml, got {tag!r}")
    if slug.lower() != UPSTREAM.lower() or repository.lower() != f"https://github.com/{UPSTREAM}".lower():
        raise ValueError(f"Release repository and hosts/anima/Cargo.toml must both match {UPSTREAM}")


def check_plan(plan, tag):
    if plan.get("announcement_tag") != tag:
        raise ValueError(f"Release plan must announce {tag}")
    releases = plan.get("releases", [])
    if (
        len(releases) != 1
        or releases[0].get("app_name") != "anima"
        or releases[0].get("app_version") != tag[1:]
    ):
        raise ValueError(f"Release plan must contain only anima {tag[1:]}")
    expected = set(TARGETS) | {name + ".sha256" for name in TARGETS}
    missing = expected.difference(releases[0].get("artifacts", []))
    if missing:
        raise ValueError(f"Release plan missing {', '.join(sorted(missing))}")


def check_file(path, limit):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Missing regular file {path.name}")
    if not 0 < path.stat().st_size <= limit:
        raise ValueError(f"{path.name} size must be between 1 and {limit} bytes")


def portable_marker(version):
    # Emitted by hosts/anima/src/main.rs only for portable builds with the bundled UI.
    return f"ANIMAOS-PORTABLE-BUNDLED-UI[{version}]".encode("ascii")


def check_binary(stream, size, windows, public_key, version):
    if not 0 < size <= MAX_BINARY:
        raise ValueError(f"binary size must be between 1 and {MAX_BINARY} bytes")
    header = stream.read(4096)
    if windows:
        offset = int.from_bytes(header[60:64], "little")
        if not header.startswith(b"MZ") or header[offset:offset + 6] != b"PE\0\0\x64\x86":
            raise ValueError("expected a Windows x64 executable")
    elif not header.startswith(bytes.fromhex("cffaedfe 0c000001")):
        raise ValueError("expected a macOS arm64 executable")
    # Either string can cross a read boundary. Keep draining the executable
    # after finding both so truncation and archive integrity checks still run.
    marker = portable_marker(version)
    overlap = max(len(public_key), len(marker)) - 1
    total = len(header)
    found_key = public_key in header
    found_build = marker in header
    tail = header[-overlap:]
    while chunk := stream.read(1024 * 1024):
        total += len(chunk)
        if not (found_key and found_build):
            window = tail + chunk
            found_key = found_key or public_key in window
            found_build = found_build or marker in window
            tail = window[-overlap:]
    if total != size:
        raise ValueError("truncated executable")
    if not found_key:
        raise ValueError("executable does not embed the committed release-key.pub. Rebuild both targets.")
    if not found_build:
        raise ValueError(f"expected portable build {version} with bundled-ui and without native-install")


def check_archive(path, public_key, version):
    windows = path.suffix == ".zip"
    binary = "anima.exe" if windows else "anima"
    found = 0
    container = zipfile.ZipFile(path) if windows else tarfile.open(path, "r:gz")
    with container as archive:
        entries = archive.infolist() if windows else archive
        for entry in entries:
            name = (entry.filename if windows else entry.name).replace("\\", "/")
            if name.startswith("/") or name[1:2] == ":" or ".." in name.split("/"):
                raise ValueError(f"unsafe path {name!r}")
            directory = entry.is_dir() if windows else entry.isdir()
            if directory:
                continue
            if windows:
                if stat.S_ISLNK(entry.external_attr >> 16) or entry.flag_bits & 1:
                    raise ValueError(f"linked or encrypted file {name!r}")
                if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    raise ValueError("unsupported ZIP compression")
            elif not entry.isfile():
                raise ValueError(f"expected a regular file at {name!r}")
            if name.split("/")[-1] == binary:
                found += 1
                if not windows and not entry.mode & 0o111:
                    raise ValueError("anima is missing execute permission")
                member = archive.open(entry) if windows else archive.extractfile(entry)
                with member as stream:
                    check_binary(stream, entry.file_size if windows else entry.size, windows, public_key, version)
            elif windows:
                with archive.open(entry) as stream:
                    while stream.read(1024 * 1024):
                        pass
        if not windows:
            # Tar ends at zero blocks. Reach the gzip trailer to check its CRC and length.
            while archive.fileobj.read(1024 * 1024):
                pass
    if found != 1:
        raise ValueError(f"expected exactly one {binary}, found {found}")


def check_signature_format(text, tag, name):
    lines = text.splitlines()
    expected = f"trusted comment: anima {tag[1:]} {TARGETS[name]} file:{name}"
    if (
        len(lines) != 4
        or lines[2] != expected
        or not base64.b64decode(lines[1], validate=True).startswith(b"ED")
    ):
        raise ValueError(f"{name}.minisig must be prehashed and carry {expected!r}")


def check_assets(directory, public_key, tag, *, signed=False):
    expected = set(TARGETS)
    if signed:
        expected.update(name + ".minisig" for name in TARGETS)
    for path in directory.iterdir():
        if path.name.endswith((".tar.gz", ".zip", ".minisig")) and path.name not in expected:
            raise ValueError(f"Refusing unexpected release asset {path.name}")
    for name in TARGETS:
        archive = directory / name
        check_file(archive, MAX_ARCHIVE)
        sidecar = directory / (name + ".sha256")
        check_file(sidecar, MAX_SIDECAR)
        with archive.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        fields = sidecar.read_text("ascii").split()
        if fields not in ([digest, name], [digest, "*" + name]):
            raise ValueError(f"{sidecar.name} must identify and match {name}")
        try:
            check_archive(archive, public_key, tag[1:])
        except (ValueError, OSError, EOFError, tarfile.TarError, zipfile.BadZipFile, zlib.error) as error:
            raise ValueError(f"{name}: {error}") from error
        if signed:
            signature = directory / (name + ".minisig")
            check_file(signature, MAX_SIDECAR)
            subprocess.run(
                ["minisign", "-V", "-p", PUBLIC_KEY, "-m", archive, "-x", signature], check=True
            )
            check_signature_format(signature.read_text("utf-8"), tag, name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="proposed v<workspace version> tag")
    parser.add_argument("--ci", action="store_true", help="require a tag push and a matching repository")
    parser.add_argument("--assets", type=Path, help="check both portable archives and SHA-256 files")
    parser.add_argument("--signed", action="store_true", help="also require and verify both minisign signatures")
    args = parser.parse_args()
    if args.signed and not args.assets:
        parser.error("--signed requires --assets")
    if args.ci and (
        args.tag is not None
        or os.getenv("GITHUB_EVENT_NAME") != "push"
        or os.getenv("GITHUB_REF_TYPE") != "tag"
    ):
        parser.error("--ci requires the actual GitHub tag push")

    version = tomllib.loads((ROOT / "Cargo.toml").read_text("utf-8"))["workspace"]["package"]["version"]
    package = tomllib.loads((ROOT / "hosts/anima/Cargo.toml").read_text("utf-8"))["package"]
    dist = tomllib.loads((ROOT / "dist-workspace.toml").read_text("utf-8"))["dist"]
    tag = args.tag if args.tag is not None else f"v{version}"
    if args.ci:
        tag = os.environ["GITHUB_REF_NAME"]
    slug = os.environ["GITHUB_REPOSITORY"] if args.ci else UPSTREAM
    check_identity(version, tag, package["repository"], slug)
    if dist.get("msvc-crt-static") is not False:
        raise ValueError("Set msvc-crt-static = false for the shared Windows runtime used by ONNX Runtime")
    check_file(PUBLIC_KEY, MAX_SIDECAR)
    public_key = check_key(PUBLIC_KEY.read_text("utf-8"))
    if (
        set(dist["targets"]) != set(TARGETS.values())
        or dist["checksum"] != "sha256"
        or dist["windows-archive"] != ".zip"
        or dist["unix-archive"] != ".tar.gz"
    ):
        raise ValueError("Align dist-workspace.toml targets, archive types and checksum with the updater")
    if dist.get("macos-sign") is not False or "./sign-release" not in dist.get("global-artifacts-jobs", []):
        raise ValueError("Keep both signing keys in the protected sign-release workflow, outside dist builds")
    settings = package["metadata"]["dist"]
    features = settings["features"]
    if (
        not settings.get("dist")
        or settings.get("all-features")
        or "bundled-ui" not in features
        or "native-install" in features
    ):
        raise ValueError("Portable dist features must enable bundled-ui and exclude native-install")
    if args.assets:
        if args.ci:
            check_plan(json.loads(os.environ["DIST_PLAN"]), tag)
        check_assets(args.assets, public_key, tag, signed=args.signed)
    scope = "signed archives" if args.signed else "unsigned archives" if args.assets else "configuration"
    print(f"Portable release {tag} {scope} passed preflight")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"release preflight: {error}")
