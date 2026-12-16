#!/usr/bin/env python3
"""Export the pinned OSS revision into a disposable build context: patches, page transformation, branding, Dockerfile."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]

# The patch series: the order it is applied in, with the SHA-256 of each file. The PaaS image and the Podman edition build
# from these same bytes, so a patch changes here only together with the other two. `--pin` writes the digests of the files
# in patches/ into this list; review the diff it leaves.
# series:begin
SERIES = (
    ("0001-no-usage-data.patch", None),
    ("0002-update-check-managed.patch", None),
    ("0005-signin-relay.patch", None),
    ("0006-brand-code.patch", None),
    ("0007-about-attribution.patch", None),
    ("0009-output-limit.patch", None),
    ("0010-download-file-attachments.patch", None),
    ("0011-document-read.patch", None),
    ("0016-promotions-off.patch", None),
    ("0018-android-push.patch", None),
    ("0019-bubble-helmet-avatar.patch", None),
    ("0020-zh-tw-translations.patch", None),
    ("0022-audio-download-mimes.patch", None),
    ("0023-file-generation.patch", None),
    ("0024-file-delivery.patch", None),
    ("0032-rich-file-generation-and-previews.patch", None),
    ("0035-attachment-live-ordering.patch", None),
    ("0036-maintenance-hold.patch", None),
)
# series:end

NODE_BASE = re.compile(r"(?m)^(FROM(?: --platform=\S+)? )node:24-bookworm-slim(?= AS |\s*$)")
REBRAND_NEEDLE = "COPY . .\n# The Cloud home runs these as root"
# Grok Build's engine is driven by Cursor's SDK, which is proprietary (NOTICE): upstream stages it beside DuckDB, and
# without it the engine reports itself unavailable. It is removed in the build stage, so no layer of the image holds it.
DUCKDB_STAGE = '  && mv "dist-native/duckdb/linux-$arch" dist-native/duckdb/target && chmod -R go-w dist-native/duckdb\n'
DUCKDB_STAGE_WITHOUT_GROK_BUILD = (
    '  && mv "dist-native/duckdb/linux-$arch" dist-native/duckdb/target \\\n'
    "  && rm -rf dist-native/duckdb/target/node_modules/@cursor \\\n"
    "  && chmod -R go-w dist-native/duckdb\n"
)
OSS_STAGE = (
    "\nFROM server AS oss-server\n"
    "COPY LICENSE NOTICE /usr/share/doc/openmausbot/\n"
    "COPY third_party /usr/share/doc/openmausbot/third_party\n"
    "RUN test ! -e /app/dist-server/enterprise && grep -q 'woowtechbot app icon' /app/dist/app-icon.svg"
    " && test -z \"$(find /app /usr/local/lib/node_modules -name '@cursor' -print -quit)\""
    " && claude --version && codex --version\n"
)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    return sha256(path.read_bytes()) if path.is_file() else None


def tree_digest(directory):
    """One digest over the names and contents of every file below `directory`."""
    digest = hashlib.sha256()
    for path in sorted(p for p in directory.rglob("*") if p.is_file()):
        digest.update(path.relative_to(directory).as_posix().encode() + b"\0" + bytes.fromhex(file_digest(path)))
    return digest.hexdigest()


def export_source(repo, commit, context):
    """The commit's files without enterprise/, from an archive that holds nothing but files and directories."""
    with tempfile.TemporaryDirectory(prefix="woowtechbot-archive-", dir=context.parent) as scratch:
        archive_path = Path(scratch) / "source.tar"
        with archive_path.open("wb") as archive:
            subprocess.run(["git", "-C", str(repo), "archive", commit], stdout=archive, check=True)
        with tarfile.open(archive_path) as archive:
            members = [m for m in archive.getmembers() if m.name.split("/")[0] != "enterprise"]
            for member in members:
                path = PurePosixPath(member.name)
                if path.is_absolute() or ".." in path.parts or not (member.isfile() or member.isdir()):
                    raise RuntimeError("unexpected archive member")
            archive.extractall(context, members=members, **({"filter": "data"} if hasattr(tarfile, "data_filter") else {}))


def patch_paths(patch, cwd, env):
    """The paths a patch names, as `git apply --numstat -z` lists them (a rename names both ends)."""
    out = subprocess.run(["git", "apply", "--numstat", "-z", str(patch)], cwd=cwd, env=env, check=True, capture_output=True).stdout
    tokens, paths, at = out.split(b"\0"), [], 0
    while at < len(tokens) and tokens[at]:
        name = tokens[at].split(b"\t", 2)[2]
        if name:
            paths.append(name.decode())
            at += 1
        else:
            paths += [tokens[at + 1].decode(), tokens[at + 2].decode()]
            at += 3
    return paths


def check_series(patches, series):
    """Every patch of the series is there with its digest, and nothing else is in patches/."""
    names = [name for name, _ in series]
    present = sorted(p.name for p in patches.iterdir())
    if present != sorted(names):
        raise RuntimeError(f"patches/ and the series differ: missing {sorted(set(names) - set(present))}, "
                           f"not in the series {sorted(set(present) - set(names))}")
    for name, digest in series:
        actual = sha256((patches / name).read_bytes())
        if digest is None:
            raise RuntimeError(f"{name} has no digest in the series yet (it is {actual}); run prepare-source.py --pin")
        if actual != digest:
            raise RuntimeError(f"{name} is {actual}, the series pins {digest}")


def apply_series(context, patches, series):
    """Applies each patch, and proves it by checking that every file it names is different afterwards."""
    # A disposable export under this repository must not inherit its Git root: git apply otherwise silently skips every
    # path outside the working directory's prefix.
    env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(context.parent)}
    for name, _ in series:
        patch = patches / name
        paths = patch_paths(patch, context, env)
        before = {path: file_digest(context / path) for path in paths}
        subprocess.run(["git", "apply", str(patch)], cwd=context, env=env, check=True)
        left = [path for path in paths if file_digest(context / path) == before[path]]
        if not paths or left:
            raise RuntimeError(f"{name} did not change {left or 'any file'}")


def replace_once(text, needle, replacement, what):
    if text.count(needle) != 1:
        raise RuntimeError(f"upstream Dockerfile changed; review the {what} before building")
    return text.replace(needle, replacement)


def edit_dockerfile(context, lock):
    dockerfile = context / "Dockerfile"
    text, bases = NODE_BASE.subn(lambda match: match[1] + lock["node_base"], dockerfile.read_text())
    if bases != 3:
        raise RuntimeError("expected exactly three Node base declarations")
    text = replace_once(text, REBRAND_NEEDLE, "COPY . .\nRUN sh .woowtechbot/rebrand.sh /src\n# The Cloud home runs these as root", "rebrand step")
    text = replace_once(text, DUCKDB_STAGE, DUCKDB_STAGE_WITHOUT_GROK_BUILD, "DuckDB staging step")
    dockerfile.write_text(text + OSS_STAGE)
    # The licence texts of the bundled third-party software travel in the image (OSS_STAGE), so the build must be sent them.
    ignore = context / ".dockerignore"
    lines = ignore.read_text().splitlines(keepends=True)
    kept = [line for line in lines if line.strip() != "third_party"]
    if len(kept) != len(lines) - 1:
        raise RuntimeError("upstream .dockerignore changed; review how third_party reaches the build")
    ignore.write_text("".join(kept))


def stage_branding(context, root):
    """rebrand.sh needs the build stage's node_modules, so it runs inside the image build, as on PaaS."""
    staged = context / ".woowtechbot"
    staged.mkdir()
    shutil.copyfile(root / "branding/rebrand.sh", staged / "rebrand.sh")
    for name in ("rebrand", "assets"):
        shutil.copytree(root / "branding" / name, staged / name)


def transform_frontend(context, root):
    subprocess.run(["node", str(root / "frontend/transform.mjs"), str(context)], check=True)
    subprocess.run(["node", str(root / "frontend/version-brand-assets.mjs"), str(context)], check=True)


def prepare(repo, output, root=ROOT, series=None):
    series = SERIES if series is None else series
    lock = json.loads((root / "source.lock.json").read_text())
    output = output.resolve()
    if output.exists():
        raise RuntimeError("output already exists; choose a new build directory")
    check_series(root / "patches", series)
    subprocess.run(["git", "-C", str(repo), "cat-file", "-e", lock["upstream_commit"] + "^{commit}"], check=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="woowtechbot-source-", dir=output.parent) as temporary:
        context = Path(temporary) / "source"
        context.mkdir()
        export_source(repo, lock["upstream_commit"], context)
        if json.loads((context / "package.json").read_text()).get("version") != lock["upstream_version"]:
            raise RuntimeError("the pinned commit is not the upstream version the lock names")
        notices = {name: file_digest(context / name) for name in ("LICENSE", "NOTICE")}
        if any(notices[name] != file_digest(root / name) for name in notices):
            raise RuntimeError("upstream notice changed; take the new LICENSE and NOTICE into this repository first")
        if not (context / "third_party").is_dir():
            raise RuntimeError("upstream has no third_party folder; the image's licence texts need one")
        third_party = tree_digest(context / "third_party")
        apply_series(context, root / "patches", series)
        transform_frontend(context, root)
        # What the image carries as licence texts is what upstream ships, whatever the patches and the page transformation did.
        if {name: file_digest(context / name) for name in notices} != notices or tree_digest(context / "third_party") != third_party:
            raise RuntimeError("a patch or a transformation changed LICENSE, NOTICE or third_party")
        if (context / "enterprise").exists():
            raise RuntimeError("enterprise/ must not be part of the build context")
        stage_branding(context, root)
        edit_dockerfile(context, lock)
        context.rename(output)
    print("Prepared OSS source at", output)


def pin_series(root=ROOT, script=None):
    """Writes the digests of the files in patches/ into SERIES."""
    script = script or Path(__file__).resolve()
    text = script.read_text()
    rows = []
    for name, _ in SERIES:
        patch = root / "patches" / name
        if not patch.is_file():
            raise RuntimeError(f"{name} is not in patches/")
        rows.append(f'    ("{name}", "{sha256(patch.read_bytes())}"),\n')
    block = "# series:begin\nSERIES = (\n" + "".join(rows) + ")\n# series:end\n"
    pinned, count = re.subn(r"# series:begin\n.*?# series:end\n", lambda _: block, text, count=1, flags=re.S)
    if count != 1:
        raise RuntimeError("the series markers are missing")
    script.write_text(pinned)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, help="a Git repository that holds the pinned upstream commit")
    parser.add_argument("--output", type=Path, default=ROOT / ".build/upstream")
    parser.add_argument("--pin", action="store_true", help="write the SHA-256 of each patch in patches/ into the series")
    args = parser.parse_args(argv)
    try:
        if args.pin:
            pin_series()
        elif args.repo is None:
            parser.error("--repo is required")
        else:
            prepare(args.repo, args.output)
    except (RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f"prepare-source: {error}")


if __name__ == "__main__":
    main()
