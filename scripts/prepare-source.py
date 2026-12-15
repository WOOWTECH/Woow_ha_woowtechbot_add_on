#!/usr/bin/env python3
"""Export the exact OSS revision into a disposable build context."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
PAAS_AVATAR_PATCH_SHA256 = "b63bba9e4771b35ed432f3b6acca40c1ee69af32beb13c82ebbc5ad1b995fbe9"
PAAS_ANDROID_PUSH_PATCH_SHA256 = "f53bca4f04622d5718fc01f3fcc2b85c7c1de1931aae9be1a7ac0edffdae322a"
# Written here and taken byte for byte into the PaaS series and the Podman base, as 0017 and 0018 came from PaaS.
SHARED_BUBBLE_HELMET_PATCH_SHA256 = "2666de0a7cb5c93a64b1f1abadafaa3ec2e8e3a069cda1c1685c074e06d63290"
SHARED_ZH_TW_PATCH_SHA256 = "87129d6322acdc3952168b3be475f56a26a4cbbf471e13cc3942ee6ff07813df"
# The later shared patches: the PaaS series and the Podman base (this image) carry the same bytes.
SHARED_PATCH_SHA256 = {
    "0021-native-android-push.patch": "2eb01efb79319b6c1987313865dc1535ca63da259ea893e50c4beafc0787efd3",
    "0022-audio-download-mimes.patch": "746e5a3d1a25172727a21ad4581ce4e6ecfc1e5774054a0db5146e2e329c7d81",
    "0023-file-generation-and-inert-downloads.patch": "f355e657329cb46a7675819530184ee74d1fcc35d6873b03597d3c5c694e32a5",
    "0024-handoff-file-delivery.patch": "89217af8fb3085517680ff8a5b773fa2c85370efa2c1bfd6b1bea4b2de791414",
    "0025-attach-requested-files.patch": "9008214c0030de3abc96d6c7cedd729c9f3679aa2e931b516b31a6a4ea7c7052",
    "0026-handoff-file-boundaries.patch": "c0d4e51d19929d98392583d9736c067e0ea54046734f32460e79a05d010b423d",
    "0027-refresh-bridged-catalog.patch": "1088e74e46a427cff45d51a0cef0145cb9c09c1853c9f8cf11a72f512aeb8e5d",
    "0028-handoff-attachment-receipts.patch": "d541c198f87e9457fc74c96be1a3c4e0fc974dc664ec74345770eaf9dc79109c",
    "0029-file-delivery-verification.patch": "0179a2c62a9cdf5ac3f0d34203da118728091a6b4417e70d73914c710d6ac3cc",
    "0030-render-content-bounds.patch": "9905c04e3d7355cda3b738e85ae0b6ed4dd3d141ebede0baa9828a32283a3109",
    "0031-package-delivered-attachments.patch": "2126b5d4c0f26e4fdeee8a90c693635ed0fa86dad2759df66721e8a203b438f8",
    "0032-rich-file-generation-and-previews.patch": "11fe973d9f73f9c44cb2791f8f78e38c3c5614be1711077315a1b912ac11ad90",
    "0035-attachment-live-ordering.patch": "b1f79540ed44b7170bffc23ae2cd4bc85651c1997310d2b55a8840b9f68313b7",
    "0036-maintenance-hold.patch": "dd5055e55729b10c5f1fa736e48412286f46fe62ebc8171cda768b800db2e955",
}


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
        # A disposable export under this repository must not inherit its Git
        # root: git apply otherwise silently skips every path outside the cwd prefix.
        patch_env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(context.parent)}
        for patch_name in (
            "0001-analytics-off.patch",
            "0002-update-check-managed.patch",
            "0003-devs-reports-off.patch",
            "ha-signin-relay.patch",
            # PaaS branding, same files: code constants here, catalogs and icons by rebrand.sh in the image build.
            "0006-brand-code.patch",
            "0007-about-attribution.patch",
            "0008-mascot-neutral.patch",
            "0009-output-limit.patch",
            "download-file-attachments.patch",
            # PaaS document_read: scoped PDF/XLSX/text attachment reading.
            "0011-conversation-document-reader.patch",
            "0012-document-read-displayed-name.patch",
            "0013-document-read-text-formats.patch",
            # PaaS: upstream's promotions (paid plans, sponsors, Product Hunt, announcements) never show in a production build.
            "0016-promotions-off.patch",
            # PaaS: neutral robot keeps general shapes, expressions and black/white features; festival choices are hidden.
            "0017-neutral-avatar-controls.patch",
            # PaaS: isolated Android Direct device registration and durable relay outbox.
            "0018-android-push.patch",
            # Shared: the bubble helmet replaces the robot (owner 2026-11-28, decisions 2026-11-29), as on iOS and Android.
            "0019-bubble-helmet-avatar.patch",
            # Shared: the 458 Traditional Chinese strings the owner approved, released with the helmet.
            "0020-zh-tw-translations.patch",
            # Native paired sessions use an explicit Bearer contract; the browser route stays cookie-only.
            "0021-native-android-push.patch",
            "0022-audio-download-mimes.patch",
            "0023-file-generation-and-inert-downloads.patch",
            "0024-handoff-file-delivery.patch",
            "0025-attach-requested-files.patch",
            "0026-handoff-file-boundaries.patch",
            "0027-refresh-bridged-catalog.patch",
            "0028-handoff-attachment-receipts.patch",
            "0029-file-delivery-verification.patch",
            "0030-render-content-bounds.patch",
            "0031-package-delivered-attachments.patch",
            "0032-rich-file-generation-and-previews.patch",
            # Shared: files a bot attaches stay in the chat whatever order the page sees the live rows in (0033 and 0034 were never adopted).
            "0035-attachment-live-ordering.patch",
            # A backup job outside the server has new work refused until it has stopped the service (the Podman edition's nightly backup).
            "0036-maintenance-hold.patch",
        ):
            patch = ROOT / "patches" / patch_name
            if patch_name == "0017-neutral-avatar-controls.patch" and hashlib.sha256(patch.read_bytes()).hexdigest() != PAAS_AVATAR_PATCH_SHA256:
                raise RuntimeError("PaaS avatar patch digest mismatch")
            if patch_name == "0018-android-push.patch" and hashlib.sha256(patch.read_bytes()).hexdigest() != PAAS_ANDROID_PUSH_PATCH_SHA256:
                raise RuntimeError("PaaS Android push patch digest mismatch")
            if patch_name == "0019-bubble-helmet-avatar.patch" and hashlib.sha256(patch.read_bytes()).hexdigest() != SHARED_BUBBLE_HELMET_PATCH_SHA256:
                raise RuntimeError("shared bubble helmet patch digest mismatch")
            if patch_name == "0020-zh-tw-translations.patch" and hashlib.sha256(patch.read_bytes()).hexdigest() != SHARED_ZH_TW_PATCH_SHA256:
                raise RuntimeError("shared Traditional Chinese patch digest mismatch")
            if patch_name in SHARED_PATCH_SHA256 and hashlib.sha256(patch.read_bytes()).hexdigest() != SHARED_PATCH_SHA256[patch_name]:
                raise RuntimeError(f"shared patch digest mismatch: {patch_name}")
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
            "src/components/Avatar.tsx": "BubbleHelmetAvatar",
            "server/drivers/openai-compat.ts": "OMB_OPENAI_COMPAT_MAX_TOKENS",
            "server/drivers/agents-helper-tools.ts": "document_read",
            "server/document-formats.ts": "TEXT_DOCUMENT_FORMATS",
            "src/lib/brand.ts": 'export const PRODUCT_NAME = "woowtechbot";',
            "server/brand.ts": 'export const PRODUCT_NAME = "woowtechbot";',
            "packages/phone-protocol/src/default-bot.ts": 'export const DEFAULT_BOT_NAME = "woowtechbot";',
            "src/lib/promotions.ts": "export function promotionsOff(): boolean {",
            "src/components/BubbleHelmetAvatar.tsx": "data-bubble-helmet={outline}",
            "src/lib/bubble-helmet.ts": 'export const DEFAULT_BUBBLE_OUTLINE: MascotBodyId = "circle";',
            "src/components/avatar-editing.tsx": 'mascotBody: "circle", mascotFaceColor: null };',
            "server/bot-look.ts": 'export const NEW_BOT_BODY: MascotBodyId = "circle";',
            "src/locales/zh-tw.json": '"pair.team.open": "用 MausBot Cloud 開啟 {team}"',
            "src/components/BotProfileAvatarCard.tsx": 'import.meta.env.MODE !== "production" && FESTIVAL_IDS.map',
            "src/components/bot-panel/AvatarEditorCard.tsx": '!neutral && FESTIVAL_IDS.map',
            "src/lib/festival-dress.ts": 'import.meta.env.MODE === "production"',
            "server/routes/woowtech-android-push.ts": '"x-woowtech-environment-id"',
            "server/woowtech-android-push.ts": "nativeContractVersion: 1 as const",
            "server/attachments.ts": 'return "audio/flac";',
            "src/state/store.tsx": 'from "./leaf-follow";',
            "server/workspace-backup-http.ts": 'from "./workspace-backup-hold.ts";',
        }
        for relpath, marker in required_markers.items():
            if marker not in (context / relpath).read_text():
                raise RuntimeError(f"PaaS parity patch was not applied: {relpath}")
        subprocess.run(["node", str(ROOT / "frontend/transform.mjs"), str(context)], check=True)
        subprocess.run(["node", str(ROOT / "frontend/version-brand-assets.mjs"), str(context)], check=True)
        # rebrand.sh needs the build stage's node_modules, so it runs inside the image build, as on PaaS.
        staged = context / ".woowtechbot"
        staged.mkdir()
        shutil.copyfile(ROOT / "branding/rebrand.sh", staged / "rebrand.sh")
        for name in ("rebrand", "assets"):
            shutil.copytree(ROOT / "branding" / name, staged / name)
        dockerfile = context / "Dockerfile"
        # The upstream build stage has --platform; pin it as well as runtime.
        text, bases = re.subn(
            r"(?m)^(FROM(?: --platform=\S+)? )node:24-bookworm-slim(?= AS |\s*$)",
            lambda match: match[1] + lock["node_base"],
            dockerfile.read_text(),
        )
        if bases != 3:
            raise RuntimeError("expected exactly three Node base declarations")
        needle = "COPY . .\n# The Cloud home runs these as root"
        if text.count(needle) != 1:
            raise RuntimeError("upstream Dockerfile changed; review the rebrand step before building")
        text = text.replace(needle, "COPY . .\nRUN sh .woowtechbot/rebrand.sh /src\n# The Cloud home runs these as root")
        text += "\nFROM server AS oss-server\nCOPY LICENSE NOTICE /usr/share/doc/openmausbot/\nCOPY third_party /usr/share/doc/openmausbot/third_party\nRUN test ! -e /app/dist-server/enterprise && grep -q 'woowtechbot app icon' /app/dist/app-icon.svg && claude --version && codex --version\n"
        dockerfile.write_text(text)
        context.rename(output)
    print("Prepared OSS source at", output)


if __name__ == "__main__":
    main()
