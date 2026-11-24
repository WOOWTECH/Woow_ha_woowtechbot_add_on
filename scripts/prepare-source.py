#!/usr/bin/env python3
"""Export the exact OSS revision into a disposable build context."""
import argparse
import json
import os
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=ROOT / ".build/upstream")
    args = parser.parse_args()
    lock = json.loads((ROOT / "source.lock.json").read_text())
    output = args.output.resolve()
    if output.exists():
        parser.error("output already exists; choose a new build directory")
    subprocess.run(["git", "-C", str(args.repo), "cat-file", "-e", lock["upstream_commit"] + "^{commit}"], check=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="woowtechbot-source-", dir=output.parent) as temporary:
        context = Path(temporary) / "source"
        context.mkdir()
        archive_path = Path(temporary) / "source.tar"
        with archive_path.open("wb") as archive:
            subprocess.run(["git", "-C", str(args.repo), "archive", lock["upstream_commit"]], stdout=archive, check=True)
        with tarfile.open(archive_path) as archive:
            members = [m for m in archive.getmembers() if m.name.split("/")[0] != "enterprise"]
            # Git archives of this pinned revision contain ordinary files and
            # directories only. Refuse links/special files on older Python too.
            for member in members:
                path = PurePosixPath(member.name)
                if path.is_absolute() or ".." in path.parts or not (member.isfile() or member.isdir()):
                    raise RuntimeError("unexpected archive member")
            archive.extractall(context, members=members)
        for notice in ("LICENSE", "NOTICE"):
            if (context / notice).read_bytes() != (ROOT / notice).read_bytes():
                raise RuntimeError("upstream notice changed")
        for patch in ("brand_patch.py", "server_brand_patch.py"):
            subprocess.run(["python3", str(ROOT / "patches" / patch), str(context)], check=True)
        # A disposable export under this repository must not inherit its Git
        # root: git apply otherwise silently skips every path outside the cwd prefix.
        patch_env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(context.parent)}
        for patch_name in (
            "0001-analytics-off.patch",
            "0002-update-check-managed.patch",
            "0003-devs-reports-off.patch",
            "ha-signin-relay.patch",
            "0007-about-attribution.patch",
            "0008-mascot-neutral.patch",
            "0009-output-limit.patch",
            "download-file-attachments.patch",
            # PaaS document_read: scoped PDF/XLSX/text attachment reading.
            "0011-conversation-document-reader.patch",
            "0012-document-read-displayed-name.patch",
            "0013-document-read-text-formats.patch",
            # PaaS Hermes: an installed but unconfigured Hermes is not offered.
            "0014-hermes-offer-once-configured.patch",
            # Upstream PR #6904: stopping one Hermes conversation leaves the shared gateway running.
            "0015-hermes-keep-shared-gateway.patch",
        ):
            patch = ROOT / "patches" / patch_name
            subprocess.run(["git", "apply", "--check", str(patch)], cwd=context, env=patch_env, check=True)
            subprocess.run(["git", "apply", str(patch)], cwd=context, env=patch_env, check=True)
        if not (context / "server/sign-in-relay.ts").is_file() or 'from "./sign-in-relay.ts"' not in (context / "server/account-signin.ts").read_text():
            raise RuntimeError("sign-in relay patch was not applied")
        attachments = (context / "server/attachments.ts").read_text()
        if 'case ".docx":' not in attachments or 'if (!mimeForExt(extname(path))) return null;' not in attachments:
            raise RuntimeError("safe document attachment patch was not applied")
        required_markers = {
            "src/lib/analytics.ts": 'import.meta.env?.MODE === "production"',
            "server/routes/update-check.ts": "managedInstall",
            "server/devs-report-send.ts": "DEVS_REPORTS_OFF",
            "src/components/AboutDialog.tsx": 't("about.builtOn"',
            "src/components/Avatar.tsx": "NeutralAvatar",
            "server/drivers/openai-compat.ts": "OMB_OPENAI_COMPAT_MAX_TOKENS",
            "server/drivers/agents-helper-tools.ts": "document_read",
            "server/document-formats.ts": "TEXT_DOCUMENT_FORMATS",
            "server/drivers/acp/hermes.ts": "hermesNamesModel",
            "server/procs.ts": "outlivesLauncher",
        }
        for relpath, marker in required_markers.items():
            if marker not in (context / relpath).read_text():
                raise RuntimeError(f"PaaS parity patch was not applied: {relpath}")
        subprocess.run(["node", str(ROOT / "frontend/transform.mjs"), str(context)], check=True)
        dockerfile = context / "Dockerfile"
        # The upstream build stage has --platform; pin it as well as runtime.
        text, bases = re.subn(
            r"(?m)^(FROM(?: --platform=\S+)? )node:24-bookworm-slim(?= AS |\s*$)",
            lambda match: match[1] + lock["node_base"],
            dockerfile.read_text(),
        )
        if bases != 3:
            raise RuntimeError("expected exactly three Node base declarations")
        text += "\nFROM server AS oss-server\nCOPY LICENSE NOTICE /usr/share/doc/openmausbot/\nCOPY third_party /usr/share/doc/openmausbot/third_party\nRUN test ! -e /app/dist-server/enterprise && claude --version && codex --version\n"
        dockerfile.write_text(text)
        context.rename(output)
    print("Prepared OSS source at", output)


if __name__ == "__main__":
    main()
