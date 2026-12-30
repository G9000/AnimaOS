"""Sign a preflighted portable archive on an isolated macOS runner."""

import base64
import hashlib
import json
import os
import secrets
import shlex
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ARCHIVE = "anima-aarch64-apple-darwin.tar.gz"
MANIFEST = "aarch64-apple-darwin-dist-manifest.json"
IDENTIFIER = "dev.animaos.anima"
CERTIFICATE_SHA256 = "f12533f4adafde9de1b2dd44435bfd41e31fb6afe50fc11a77655122d7f980d8"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def security(command, *args):
    # Never include a password-bearing command or its output in a traceback.
    result = subprocess.run(["/usr/bin/security", command, *args], capture_output=True)
    if result.returncode:
        raise ValueError(f"security {command} failed")
    return result.stdout


def signing_identity(keychain, identity):
    pem = security("find-certificate", "-c", identity, "-p", keychain)
    leaf = ssl.PEM_cert_to_DER_cert(pem.decode("ascii").strip())
    if hashlib.sha256(leaf).hexdigest() != CERTIFICATE_SHA256:
        raise ValueError("Unexpected imported macOS signing certificate")
    # codesign uses a SHA-1 selector. Only the SHA-256 pin above establishes trust.
    selector = hashlib.sha1(leaf, usedforsecurity=False).hexdigest().upper()
    identities = security("find-identity", "-p", "codesigning", keychain)
    if selector.encode("ascii") not in identities.upper().split():
        raise ValueError("The pinned certificate has no matching signing identity in the temporary keychain")
    return selector


def sign(binary):
    certificate = base64.b64decode(os.environ.pop("CODESIGN_CERTIFICATE"), validate=True)
    password = os.environ.pop("CODESIGN_CERTIFICATE_PASSWORD")
    identity = os.environ.pop("CODESIGN_IDENTITY").strip()
    if not certificate or not password or not identity:
        raise ValueError("Missing macOS signing credentials")
    with tempfile.TemporaryDirectory() as folder:
        bundle = Path(folder) / "identity.p12"
        keychain = Path(folder).resolve() / "signing.keychain-db"
        unlock = secrets.token_urlsafe(32)
        bundle.write_bytes(certificate)
        original = shlex.split(security("list-keychains", "-d", "user").decode("utf-8"))
        security("create-keychain", "-p", unlock, keychain)
        try:
            security("unlock-keychain", "-p", unlock, keychain)
            security("import", bundle, "-f", "pkcs12", "-k", keychain, "-P", password, "-T", "/usr/bin/codesign")
            bundle.unlink()
            security("set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", unlock, keychain)
            security("list-keychains", "-d", "user", "-s", keychain)
            selector = signing_identity(keychain, identity)
            subprocess.run([
                "/usr/bin/codesign", "--force", "--sign", selector, "--timestamp=none", binary,
            ], check=True)
        finally:
            try:
                security("list-keychains", "-d", "user", "-s", *original)
            finally:
                security("delete-keychain", keychain)


def verify(binary):
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", binary], check=True)
    result = subprocess.run(
        ["/usr/bin/codesign", "--display", "--verbose=4", "--extract-certificates", binary],
        cwd=binary.parent, capture_output=True, text=True, check=True,
    )
    if f"Identifier={IDENTIFIER}" not in result.stderr.splitlines():
        raise ValueError(f"Expected signing identifier {IDENTIFIER}")
    leaf = binary.parent / "codesign0"
    if not leaf.is_file() or digest(leaf) != CERTIFICATE_SHA256:
        raise ValueError("Unexpected macOS signing certificate")
    print(f"Verified {IDENTIFIER} with certificate SHA-256 {CERTIFICATE_SHA256}")


def sign_archive(assets):
    archive = assets / ARCHIVE
    manifest = assets / MANIFEST
    plan = json.loads(manifest.read_text("utf-8"))
    artifact = plan["artifacts"][ARCHIVE]
    if artifact["checksums"] != {"sha256": digest(archive)} or artifact["checksum"] != ARCHIVE + ".sha256":
        raise ValueError("The macOS dist manifest does not match the unsigned archive")
    # Write only to fixed paths. No member name controls an extraction path.
    with tempfile.TemporaryDirectory(dir=assets) as folder:
        binary = Path(folder).resolve() / "anima"
        output = binary.parent / ARCHIVE
        with tarfile.open(archive, "r:gz") as source:
            entries = source.getmembers()
            matches = [item for item in entries if item.name.split("/")[-1] == "anima"]
            if len(matches) != 1 or not matches[0].isfile() or any(
                not (item.isfile() or item.isdir()) for item in entries
            ):
                raise ValueError("Expected one macOS executable and no links")
            executable = matches[0]
            with source.extractfile(executable) as stream, binary.open("xb") as target:
                shutil.copyfileobj(stream, target)
            binary.chmod(0o700)
            sign(binary)
            verify(binary)
            executable.size = binary.stat().st_size
            executable.pax_headers.pop("size", None)
            with tarfile.open(output, "w:gz") as dest:
                for item in entries:
                    if item.isdir():
                        dest.addfile(item)
                        continue
                    with binary.open("rb") if item is executable else source.extractfile(item) as stream:
                        dest.addfile(item, stream)
        with tarfile.open(output, "r:gz") as result, result.extractfile(executable.name) as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest(binary):
                raise ValueError("Signed binary changed while repacking")
        output.replace(archive)
    # dist builds the unified checksum file and the installers from this manifest.
    checksum = digest(archive)
    artifact["checksums"]["sha256"] = checksum
    (assets / artifact["checksum"]).write_text(f"{checksum} *{ARCHIVE}\n", "ascii")
    manifest.write_text(json.dumps(plan) + "\n", "utf-8")


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2:
        sys.exit("Run sign_macos.py <assets> on the protected macOS runner after preflight")
    try:
        sign_archive(Path(sys.argv[1]))
    except (OSError, KeyError, ValueError, subprocess.CalledProcessError, tarfile.TarError) as error:
        sys.exit(f"macOS release signing failed: {error}")
