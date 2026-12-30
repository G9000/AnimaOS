"""Offline release checks with dummy binaries. Optional CLI checks use disposable keys."""

import base64
import hashlib
import io
import json
import os
import plistlib
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import unittest
import zipfile
from pathlib import Path
from unittest.mock import call, patch

import preflight
import sign_macos


MAC = "anima-aarch64-apple-darwin.tar.gz"
WIN = "anima-x86_64-pc-windows-msvc.zip"
TAG = "v0.2.0"
BUILD = b"ANIMAOS-PORTABLE-BUNDLED-UI[0.2.0]"
KEY_BYTES = base64.b64encode(b"Ed" + bytes(range(40)))
BASH = shutil.which("bash")
if os.name == "nt" and BASH and not Path(BASH).with_name("msys-2.0.dll").exists():
    if not (Path(BASH).parent.parent / "usr/bin/msys-2.0.dll").exists():
        BASH = None
MACH_HEADER = bytes.fromhex("cffaedfe 0c000001") + bytes(128) + BUILD + KEY_BYTES
PE_HEADER = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0\x64\x86" + bytes(128) + BUILD + KEY_BYTES


def encoded(data):
    return base64.b64encode(data).decode("ascii")


class PreflightTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.assets = Path(temp.name)
        self.mac = self.assets / MAC
        self.win = self.assets / WIN
        self.tar([("anima-aarch64-apple-darwin/anima", MACH_HEADER)])
        self.zip([("anima.exe", PE_HEADER)])

    @staticmethod
    def checksum(path):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        path.with_name(path.name + ".sha256").write_text(f"{digest} *{path.name}\n")

    def tar(self, entries, mode=0o755):
        with tarfile.open(self.mac, "w:gz") as archive:
            for name, data in entries:
                info = tarfile.TarInfo(name)
                info.mode = mode
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        self.checksum(self.mac)

    def zip(self, entries):
        with zipfile.ZipFile(self.win, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in entries:
                archive.writestr(name, data)
        self.checksum(self.win)

    def write_mac_manifest(self):
        path = self.assets / sign_macos.MANIFEST
        path.write_text(json.dumps({"artifacts": {MAC: {
            "checksum": MAC + ".sha256", "checksums": {"sha256": sign_macos.digest(self.mac)}
        }}}), "utf-8")
        return path

    def test_macos_signing_replaces_only_the_executable_and_refreshes_dist_hashes(self):
        self.tar([("package/anima", MACH_HEADER), ("package/WHISPER-NOTICE", b"keep this notice")])
        path = self.write_mac_manifest()
        signed = MACH_HEADER + b"signature"

        def sign(binary):
            self.assertEqual(binary.read_bytes(), MACH_HEADER)
            binary.write_bytes(signed)

        with patch.object(sign_macos, "sign", sign), patch.object(sign_macos, "verify") as verify:
            sign_macos.sign_archive(self.assets)
            verify.assert_called_once()
        preflight.check_assets(self.assets, KEY_BYTES, TAG)
        with tarfile.open(self.mac, "r:gz") as archive:
            self.assertEqual(archive.extractfile("package/anima").read(), signed)
            self.assertEqual(archive.extractfile("package/WHISPER-NOTICE").read(), b"keep this notice")
        manifest = json.loads(path.read_text("utf-8"))
        self.assertEqual(manifest["artifacts"][MAC]["checksums"], {"sha256": sign_macos.digest(self.mac)})

    def test_macos_signing_rejects_stale_metadata_and_duplicate_executables(self):
        self.write_mac_manifest()
        self.tar([("another/anima", MACH_HEADER), ("package/anima", MACH_HEADER)])
        with patch.object(sign_macos, "sign") as sign:
            with self.assertRaisesRegex(ValueError, "manifest"):
                sign_macos.sign_archive(self.assets)
            self.write_mac_manifest()
            with self.assertRaisesRegex(ValueError, "one macOS executable"):
                sign_macos.sign_archive(self.assets)
            sign.assert_not_called()

    def test_wrong_macos_certificate_or_identifier_cannot_replace_the_archive(self):
        manifest = self.write_mac_manifest()
        (self.assets / "codesign0").write_bytes(b"other certificate")
        for identity, message in (("wrong", "identifier"), (sign_macos.IDENTIFIER, "certificate")):
            with self.subTest(identity=identity), patch.object(sign_macos, "sign"), patch("subprocess.run") as run:
                run.return_value.stderr = f"Identifier={identity}\n"
                original = self.mac.read_bytes(), manifest.read_bytes()
                with self.assertRaisesRegex(ValueError, message):
                    sign_macos.sign_archive(self.assets)
                self.assertEqual(original, (self.mac.read_bytes(), manifest.read_bytes()))

    def test_keychain_errors_never_echo_credentials(self):
        with patch("subprocess.run") as run:
            run.return_value.returncode = 1
            with self.assertRaisesRegex(ValueError, "^security import failed$"):
                sign_macos.security("import", "-P", "never print a password")

    def test_macos_signing_pins_the_identity_and_restores_the_keychain_search_list(self):
        cert = b"fixture certificate"
        selector = hashlib.sha1(cert, usedforsecurity=False).hexdigest().upper()
        credentials = {
            "CODESIGN_CERTIFICATE": encoded(b"test bundle"),
            "CODESIGN_CERTIFICATE_PASSWORD": "test password",
            "CODESIGN_IDENTITY": "Fixture",
        }
        original = b'    "/Users/test/Login Keychain"\n    "/Library/Keychains/System.keychain"\n'
        for outcome in ("success", "wrong certificate", "missing key", "signing error"):
            with (
                self.subTest(outcome=outcome),
                patch.dict(os.environ, credentials),
                patch.object(sign_macos, "security") as security,
                patch("subprocess.run") as run,
                patch.object(sign_macos, "CERTIFICATE_SHA256", hashlib.sha256(cert).hexdigest()),
            ):
                leaf = b"other" if outcome == "wrong certificate" else cert
                responses = {
                    "list-keychains": original,
                    "find-certificate": ssl.DER_cert_to_PEM_cert(leaf).encode("ascii"),
                    "find-identity": b"" if outcome == "missing key" else f'1) {selector} "Fixture"'.encode(),
                }
                security.side_effect = lambda command, *args: responses.get(command, b"")
                if outcome == "signing error":
                    run.side_effect = subprocess.CalledProcessError(1, "codesign")
                if outcome == "success":
                    sign_macos.sign(self.mac)
                else:
                    with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                        sign_macos.sign(self.mac)
                actions = security.call_args_list
                self.assertEqual(actions[0], call("list-keychains", "-d", "user"))
                keychain = actions[1].args[-1]
                self.assertIn(call("list-keychains", "-d", "user", "-s", keychain), actions)
                self.assertEqual(actions[-2:], [
                    call("list-keychains", "-d", "user", "-s", "/Users/test/Login Keychain",
                         "/Library/Keychains/System.keychain"),
                    call("delete-keychain", keychain),
                ])
                if outcome in ("wrong certificate", "missing key"):
                    run.assert_not_called()
                else:
                    args = run.call_args.args[0]
                    self.assertEqual(args[args.index("--sign") + 1], selector)

    @unittest.skipUnless(sys.platform == "darwin" and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted",
                         "Run the disposable keychain check on a hosted macOS runner")
    def test_macos_signing_smoke(self):
        def execute(*args, data=None):
            return subprocess.run(args, cwd=self.assets, input=data, stdout=subprocess.PIPE, check=True).stdout

        name = "AnimaOS disposable signing fixture"
        (self.assets / "cert.cnf").write_text(
            f"[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN={name}\n"
            "[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
            "extendedKeyUsage=critical,codeSigning\n", "ascii"
        )
        execute("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "1",
                "-config", "cert.cnf", "-keyout", "fixture.key", "-out", "fixture.pem")
        leaf = execute("openssl", "x509", "-in", "fixture.pem", "-outform", "DER")
        bundle = execute("openssl", "pkcs12", "-export", "-inkey", "fixture.key", "-in", "fixture.pem",
                         "-name", name, "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES",
                         "-macalg", "sha1", "-passout", "stdin", data=b"fixture-only\n")
        (self.assets / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": sign_macos.IDENTIFIER}))
        execute("clang", "-x", "c", "-", "-Wl,-sectcreate,__TEXT,__info_plist,Info.plist", "-o", "fixture",
                data=b"int main(void) {return 0;}\n")
        original = sign_macos.security("list-keychains", "-d", "user")
        binary = self.assets.resolve() / "fixture"
        with (
            patch.dict(os.environ, CODESIGN_CERTIFICATE=encoded(bundle), CODESIGN_IDENTITY=name,
                       CODESIGN_CERTIFICATE_PASSWORD="fixture-only"),
            patch.object(sign_macos, "CERTIFICATE_SHA256", hashlib.sha256(leaf).hexdigest()),
        ):
            sign_macos.sign(binary)
            sign_macos.verify(binary)
        self.assertEqual(sign_macos.security("list-keychains", "-d", "user"), original)

    def test_public_key_envelope(self):
        comment = "untrusted comment: fixture\n"
        data = b"Ed" + bytes(range(40))
        text = (comment + encoded(data) + "\n").replace("\n", "\r\n")
        self.assertEqual(preflight.check_key(text), KEY_BYTES)
        for text in (
            "", "untrusted comment: PLACEHOLDER\n", "untrusted comment: PLACEHOLDER\n" + encoded(data),
            comment + "invalid!", comment + encoded(data[:-1]), comment + encoded(b"XX" + data[2:]),
            comment + encoded(b"Ed" + bytes(40)), comment + encoded(data) + "\nextra",
        ):
            with self.subTest(text=text[:30]), self.assertRaisesRegex(ValueError, "release-key.pub"):
                preflight.check_key(text)

    def test_tag_and_repo_must_match_the_updater(self):
        source = "https://github.com/G9000/animaos"
        preflight.check_identity("0.2.0-rc.1", "v0.2.0-rc.1", source, "G9000/AnimaOS")
        for tag in ("0.2.0", "anima/0.2.0", "v0.3.0", "", "v0.2.0\n"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, "v0.2.0"):
                preflight.check_identity("0.2.0", tag, source, "G9000/animaos")
        with self.assertRaisesRegex(ValueError, "repository"):
            preflight.check_identity("0.2.0", "v0.2.0", source, "elsewhere/animaos")

    def test_real_cli_in_a_disposable_checkout(self):
        root = self.assets / "checkout"
        for file in ("Cargo.toml", "hosts/anima/Cargo.toml", "dist-workspace.toml", "tools/release/preflight.py"):
            (root / file).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(preflight.ROOT / file, root / file)
        version = tomllib.loads((root / "Cargo.toml").read_text("utf-8"))["workspace"]["package"]["version"]
        tag = "v" + version
        build = f"ANIMAOS-PORTABLE-BUNDLED-UI[{version}]".encode("ascii")
        self.tar([("anima", MACH_HEADER.replace(BUILD, build))])
        self.zip([("anima.exe", PE_HEADER.replace(BUILD, build))])
        plan = {"announcement_tag": tag, "releases": [{
            "app_name": "anima", "app_version": version,
            "artifacts": [MAC, WIN, MAC + ".sha256", WIN + ".sha256"],
        }]}
        env = {
            "GITHUB_EVENT_NAME": "push", "GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": tag,
            "GITHUB_REPOSITORY": "G9000/AnimaOS", "DIST_PLAN": json.dumps(plan),
        }
        if os.name == "nt":
            env["SystemRoot"] = os.environ["SystemRoot"]

        def run(*args, **overrides):
            return subprocess.run(
                [sys.executable, "-I", "tools/release/preflight.py", *args, "--assets", self.assets],
                cwd=root, env={**env, **overrides}, capture_output=True, text=True, timeout=15,
            )

        key = root / "hosts/anima/release-key.pub"
        key.write_text("untrusted comment: PLACEHOLDER\n")
        blocked = run("--ci")
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn("release-key.pub", blocked.stderr)
        key.write_text("untrusted comment: fixture\n" + KEY_BYTES.decode("ascii") + "\n")
        for args in ((), ("--tag", tag), ("--ci",)):
            valid = run(*args)
            self.assertEqual(valid.returncode, 0, valid.stderr)
        config = root / "dist-workspace.toml"
        original = config.read_text("utf-8")
        for replacement in ("msvc-crt-static = true", ""):
            config.write_text(original.replace("msvc-crt-static = false", replacement), "utf-8")
            blocked = run("--ci")
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("msvc-crt-static", blocked.stderr)
        config.write_text(original.replace("macos-sign = false", "macos-sign = true"), "utf-8")
        blocked = run("--ci")
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn("protected sign-release", blocked.stderr)
        config.write_text(original, "utf-8")
        for invalid in (
            {"GITHUB_REF_TYPE": "branch"}, {"GITHUB_REPOSITORY": "some/fork"},
            {"GITHUB_REF_NAME": "anima/" + version}, {"DIST_PLAN": "{}"},
        ):
            with self.subTest(invalid=invalid):
                self.assertNotEqual(run("--ci", **invalid).returncode, 0)
        self.zip([("anima.exe", PE_HEADER.replace(BUILD, b"ANIMAOS-PORTABLE-BUNDLED-UI[0.0.0-old]"))])
        for args in ((), ("--tag", tag), ("--ci",)):
            blocked = run(*args)
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("portable build", blocked.stderr)

    def test_plan_must_include_both_targets_and_checksums(self):
        artifacts = [MAC, WIN, MAC + ".sha256", WIN + ".sha256", "sha256.sum"]
        release = {"app_name": "anima", "app_version": "0.2.0", "artifacts": artifacts}
        plan = {"announcement_tag": "v0.2.0", "releases": [release]}
        preflight.check_plan(plan, "v0.2.0")
        for invalid in (
            {**plan, "announcement_tag": "v0.3.0"},
            {**plan, "releases": [{**release, "app_name": "other"}]},
            {**plan, "releases": [{**release, "app_version": "0.3.0"}]},
            {**plan, "releases": [{**release, "artifacts": artifacts[1:]}]},
            {**plan, "releases": [{**release, "artifacts": artifacts[:3]}]},
        ):
            with self.subTest(plan=invalid), self.assertRaisesRegex(ValueError, "plan"):
                preflight.check_plan(invalid, "v0.2.0")

    def test_matching_archives_and_dist_sidecars(self):
        preflight.check_assets(self.assets, KEY_BYTES, TAG)
        self.zip([("folder/anima.exe", PE_HEADER), ("README.md", b"readme")])
        preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_key_in_the_executable_must_match_even_across_stream_chunks(self):
        self.tar([("anima", MACH_HEADER.removesuffix(KEY_BYTES) + b"PLACEHOLDER")])
        with self.assertRaisesRegex(ValueError, "does not embed"):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)
        self.tar([("anima", MACH_HEADER[:8] + bytes(4072) + KEY_BYTES + BUILD)])
        preflight.check_assets(self.assets, KEY_BYTES, TAG)
        self.tar([("anima", MACH_HEADER)], mode=0o644)
        with self.assertRaisesRegex(ValueError, "execute permission"):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_same_key_and_fresh_checksum_cannot_substitute_a_stale_or_wrong_mode_binary(self):
        for name, write, path, binary in (
            (MAC, self.tar, "anima", MACH_HEADER),
            (WIN, self.zip, "anima.exe", PE_HEADER),
        ):
            for other in (
                b"", b"ANIMAOS-NATIVE-BUNDLED-UI[0.2.0]", b"ANIMAOS-PORTABLE[0.2.0]",
                b"ANIMAOS-PORTABLE-BUNDLED-UI[0.1.0]", b"ANIMAOS-PORTABLE-BUNDLED-UI[0.2.0-rc.1]",
                b"ANIMAOS-PORTABLE-BUNDLED-UI[0.2.0+other]", b"ANIMAOS-PORTABLE-BUNDLED-UI[0.2.01]",
            ):
                write([(path, binary.replace(BUILD, other)), ("README.txt", BUILD)])
                with self.subTest(name=name, other=other), self.assertRaisesRegex(ValueError, "portable build") as error:
                    preflight.check_assets(self.assets, KEY_BYTES, TAG)
                self.assertIn(name, str(error.exception))
            write([(path, binary)])

    def test_exact_portable_version_can_span_header_and_chunk_boundaries(self):
        version = "0.2.0-rc.1+build." + "a" * 64
        marker = f"ANIMAOS-PORTABLE-BUNDLED-UI[{version}]".encode("ascii")
        self.assertEqual(preflight.portable_marker(version), marker)
        for boundary in (4096, 4096 + 1024 * 1024):
            binary = MACH_HEADER.replace(BUILD, b"").ljust(boundary - len(marker) + 1, b"\0") + marker
            preflight.check_binary(io.BytesIO(binary), len(binary), False, KEY_BYTES, version)
            with self.assertRaisesRegex(ValueError, "truncated"):
                preflight.check_binary(io.BytesIO(binary), len(binary) + 1, False, KEY_BYTES, version)

    def test_both_signatures_must_pass_minisign_and_any_verifier_failure_stops_release(self):
        for name, target in preflight.TARGETS.items():
            packet = encoded(b"ED" + bytes(72))
            signature = f"fixture\n{packet}\ntrusted comment: anima 0.2.0 {target} file:{name}\nfixture\n"
            (self.assets / (name + ".minisig")).write_text(signature)
        with patch("preflight.subprocess.run") as verify:
            preflight.check_assets(self.assets, KEY_BYTES, TAG, signed=True)
            self.assertEqual(verify.call_count, 2)
            for name in (MAC, WIN):
                verify.assert_any_call(
                    ["minisign", "-V", "-p", preflight.PUBLIC_KEY,
                     "-m", self.assets / name, "-x", self.assets / (name + ".minisig")],
                    check=True,
                )
            verify.side_effect = subprocess.CalledProcessError(1, "minisign")
            with self.assertRaises(subprocess.CalledProcessError):
                preflight.check_assets(self.assets, KEY_BYTES, TAG, signed=True)
            self.tar([("anima", MACH_HEADER.replace(BUILD, b""))])
            with self.assertRaisesRegex(ValueError, "portable build"):
                preflight.check_assets(self.assets, KEY_BYTES, TAG, signed=True)

    @unittest.skipUnless(shutil.which("minisign") and BASH, "needs minisign and native Bash")
    def test_disposable_signatures_from_release_script(self):
        public = self.assets / "fixture.pub"
        # The updater accepts Ed25519. Minisign 2 changed its key generation default.
        version = subprocess.check_output(
            ["minisign", "-v"], stderr=subprocess.STDOUT, text=True, timeout=10,
        )
        key_format = ["-E"] if int(version.split()[-1].split(".")[0]) >= 2 else []
        subprocess.run(
            ["minisign", "-G", *key_format, "-W", "-p", "fixture.pub", "-s", "fixture.key"],
            cwd=self.assets, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True, timeout=30,
        )
        marker = preflight.check_key(public.read_text("ascii"))
        self.tar([("anima", MACH_HEADER.removesuffix(KEY_BYTES) + marker)])
        self.zip([("anima.exe", PE_HEADER.removesuffix(KEY_BYTES) + marker)])
        preflight.check_assets(self.assets, marker, TAG)
        script = Path(__file__).resolve().with_name("sign-assets.sh")
        env = {k: v for k, v in os.environ.items() if not k.startswith("MINISIGN")}
        env.pop("BASH_ENV", None)

        def sign(version):
            subprocess.run(
                [BASH, script.as_posix(), version, "fixture.key", MAC, WIN],
                cwd=self.assets, env=env, stdin=subprocess.DEVNULL, check=True, timeout=30,
            )

        with patch.object(preflight, "PUBLIC_KEY", public):
            sign("0.2.1")
            with self.assertRaisesRegex(ValueError, "trusted comment"):
                preflight.check_assets(self.assets, marker, TAG, signed=True)
            sign("0.2.0")
            preflight.check_assets(self.assets, marker, TAG, signed=True)
            self.zip([("anima.exe", PE_HEADER.removesuffix(KEY_BYTES) + marker + b"changed")])
            with self.assertRaises(subprocess.CalledProcessError):
                preflight.check_assets(self.assets, marker, TAG, signed=True)

    def test_missing_extra_or_presigned_artifacts(self):
        for name in ("anima-unexpected.zip", MAC + ".minisig"):
            extra = self.assets / name
            extra.touch()
            with self.assertRaisesRegex(ValueError, "unexpected"):
                preflight.check_assets(self.assets, KEY_BYTES, TAG)
            extra.unlink()
        self.win.unlink()
        with self.assertRaisesRegex(ValueError, WIN):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_absent_misnamed_and_modified_checksum(self):
        sidecar = self.assets / (WIN + ".sha256")
        original = sidecar.read_text()
        sidecar.unlink()
        with self.assertRaisesRegex(ValueError, "sha256"):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)
        sidecar.write_text(original.replace(WIN, "other.zip"))
        with self.assertRaisesRegex(ValueError, "sha256"):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)
        sidecar.write_text(original)
        self.win.write_bytes(self.win.read_bytes() + b"changed")
        with self.assertRaisesRegex(ValueError, "sha256"):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_wrong_architecture_missing_duplicate_and_unsafe_paths(self):
        for entries in (
            [("anima.exe", MACH_HEADER)], [("anima", PE_HEADER)],
            [("anima.exe", PE_HEADER), ("a/anima.exe", PE_HEADER)],
            [("anima.exe", PE_HEADER), ("..\\escape", b"")],
        ):
            self.zip(entries)
            with self.subTest(entries=entries), self.assertRaisesRegex(ValueError, WIN):
                preflight.check_assets(self.assets, KEY_BYTES, TAG)
        self.zip([("anima.exe", PE_HEADER)])
        for entries in (
            [("anima", PE_HEADER)], [("anima", b"")],
            [("anima", MACH_HEADER), ("a/anima", MACH_HEADER)],
            [("anima", MACH_HEADER), ("/escape", b"")],
        ):
            self.tar(entries)
            with self.subTest(entries=entries), self.assertRaisesRegex(ValueError, MAC):
                preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_garbage_even_with_a_matching_hash_and_updater_size_limits(self):
        for limit in ("MAX_ARCHIVE", "MAX_BINARY"):
            with patch.object(preflight, limit, 4), self.assertRaisesRegex(ValueError, "size"):
                preflight.check_assets(self.assets, KEY_BYTES, TAG)
        self.mac.write_bytes(b"invalid")
        self.checksum(self.mac)
        with self.assertRaisesRegex(ValueError, MAC):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_truncated_gzip_trailer_with_recomputed_checksum(self):
        self.mac.write_bytes(self.mac.read_bytes()[:-5])
        self.checksum(self.mac)
        with self.assertRaisesRegex(ValueError, MAC):
            preflight.check_assets(self.assets, KEY_BYTES, TAG)

    def test_signature_envelope_binds_target_version_and_filename(self):
        comment = f"trusted comment: anima 0.2.0 x86_64-pc-windows-msvc file:{WIN}"
        text = f"untrusted comment: fixture\n{encoded(b'ED' + bytes(72))}\n{comment}\nunused\n"
        preflight.check_signature_format(text, "v0.2.0", WIN)
        for bad in (text.replace("0.2.0", "0.1.0"), text.replace(WIN, MAC),
                    text.replace("x86_64", "other", 1), text.replace("RUQ", "RWQ"), ""):
            with self.subTest(text=bad), self.assertRaisesRegex(ValueError, "minisig"):
                preflight.check_signature_format(bad, "v0.2.0", WIN)


if __name__ == "__main__":
    unittest.main()
