"""Regenerate cargo-dist CI with Anima's mandatory signing and verification steps."""

import argparse
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = Path(".github/workflows/release.yml")
CONFIG = Path("dist-workspace.toml")
PYTHON = """      - uses: actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1 # v6
        with:
          python-version: '3.12'
        env:
          GH_TOKEN: ''
"""


def insert_once(source, anchor, steps):
    if source.count(anchor) != 1:
        raise ValueError(f"Review changed dist template near {anchor.strip()}")
    return source.replace(anchor, steps + anchor)


def guarded(source):
    source = insert_once(source, "      - name: Cache dist\n", PYTHON + """      - name: Check release workflow and signing gate
        run: python -I tools/release/generate_workflow.py --check
        env:
          GH_TOKEN: ''
""")
    start = source.index("    # Only run if we're \"publishing\"", source.index("\n  host:\n"))
    end = source.index("    env:\n", start)
    if "needs.custom-sign-release.result" not in source[start:end]:
        raise ValueError("dist host must depend on the release signing job")
    source = source[:start] + """    # Every dependency must succeed. A skipped build or signer cannot publish.
    if: ${{ success() && needs.plan.outputs.publishing == 'true' && needs.custom-sign-release.result == 'success' }}
""" + source[end:]
    return insert_once(source, "      - name: Cleanup\n", PYTHON + """      - name: Verify the release files before publication
        env:
          DIST_PLAN: ${{ needs.plan.outputs.val }}
          GH_TOKEN: ''
        run: |
          sudo apt-get update
          sudo apt-get install -y minisign
          python -I tools/release/preflight.py --ci --assets artifacts --signed
""")


def generate():
    # Give dist the workspace metadata and target declarations in a disposable
    # directory. Even a failed --check leaves the working copy untouched.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        workspace = tomllib.loads((ROOT / "Cargo.toml").read_text("utf-8"))["workspace"]
        inputs = [Path("Cargo.toml"), Path("Cargo.lock"), Path(".github/build-setup.yml")]
        for member in workspace["members"] + workspace.get("exclude", []):
            for name in ("Cargo.toml", "src/lib.rs", "src/main.rs", "build.rs"):
                path = Path(member) / name
                if (ROOT / path).is_file():
                    inputs.append(path)
        for path in inputs:
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, root / path)
        config = (ROOT / CONFIG).read_text("utf-8")
        if config.count('allow-dirty = ["ci"]') != 1:
            raise ValueError("Expected a single CI override in dist-workspace.toml")
        (root / CONFIG).write_text(config.replace('allow-dirty = ["ci"]', ''), "utf-8")
        (root / WORKFLOW).parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["dist", "generate", "--mode", "ci"], cwd=root, check=True)
        return guarded((root / WORKFLOW).read_text("utf-8"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail on drift without writing")
    args = parser.parse_args()
    rendered = generate()
    target = ROOT / WORKFLOW
    if args.check:
        if rendered != target.read_text("utf-8"):
            raise SystemExit("Stale release workflow. Run python -I tools/release/generate_workflow.py")
    else:
        target.write_text(rendered, "utf-8", newline="\n")
