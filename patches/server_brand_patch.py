#!/usr/bin/env python3
"""Apply the pinned Woowtechbot server-name and sign-in email branding patch."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

PINNED_COMMIT = "b832de78c43c8d76e92d6f50fb1a8d33be364480"
PINNED_VERSION = "0.1.169"
LICENSE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
NOTICE_SHA256 = "e7f9d85948f65ae92480945909d3688690c05f52ccf8e499382aaa896d7d1b33"

PREIMAGE = {
    "server/brand.ts": "4fd4196e5692b730fd97dd5aa76bc1e5dc1ece22cce21ab3f85cd98cd42120c4",
    "server/sign-in-mail.ts": "15ca6db53229ad9876fa4d4e3d252ef50b8021d60780e14d8db51e23f74539af",
}
POSTIMAGE = {
    "server/brand.ts": "9bddd779e8784362895874ba197d92fae12d664c004e821fd210864df20a3cce",
    "server/sign-in-mail.ts": "f1bbd9803d5982a0cf2772daa9d33ee1319222fe6327797a7c53ec4f296252cb",
}
REPLACEMENTS = {
    "server/brand.ts": (
        ('export const DEFAULT_BRAND: Brand = { name: "OpenMausBot" };',
         'export const DEFAULT_BRAND: Brand = { name: "woowtechbot" };'),
        ('export const PRODUCT_NAME = "MausBot";',
         'export const PRODUCT_NAME = "woowtechbot";'),
    ),
    "server/sign-in-mail.ts": (
        ('subject: target ? `Your MausBot sign-in code for ${target}` : "Your MausBot sign-in code",',
         'subject: target ? `Your woowtechbot sign-in code for ${target}` : "Your woowtechbot sign-in code",'),
        ('text: `Your code to sign in to ${target ?? "MausBot"} is\\n\\n',
         'text: `Your code to sign in to ${target ?? "woowtechbot"} is\\n\\n'),
    ),
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def transform(relpath: str, text: str) -> str:
    """Make exact single replacements, accepting only original or final markers."""
    if relpath not in REPLACEMENTS:
        raise ValueError(f"Unexpected patch path: {relpath}")
    for before, after in REPLACEMENTS[relpath]:
        if text.count(before) == 1:
            text = text.replace(before, after, 1)
        elif text.count(after) == 1 and before not in text:
            continue
        else:
            raise ValueError(f"Expected one known branding marker in {relpath}")
    return text


def apply(root: Path) -> str:
    root = root.resolve(strict=True)
    if root == Path("/") or not (root / "server/brand.ts").is_file():
        raise ValueError("Target must be an OpenMausBot source root")
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if package.get("version") != PINNED_VERSION:
        raise ValueError(f"Expected upstream version {PINNED_VERSION}")
    for name, digest in (("LICENSE", LICENSE_SHA256), ("NOTICE", NOTICE_SHA256)):
        file = root / name
        if not file.is_file() or sha(file.read_bytes()) != digest:
            raise ValueError(f"Missing or changed upstream {name}; refusing to patch")

    # Check and prepare every target before the first write, preventing partial patches.
    updated: dict[Path, bytes] = {}
    for relpath, original_digest in PREIMAGE.items():
        path = root / relpath
        raw = path.read_bytes()
        current = sha(raw)
        if current == original_digest:
            output = transform(relpath, raw.decode("utf-8")).encode("utf-8")
            if sha(output) != POSTIMAGE[relpath]:
                raise ValueError(f"Unexpected patch output in {relpath}")
            updated[path] = output
        elif current != POSTIMAGE[relpath]:
            raise ValueError(f"Unrecognized source state in {relpath}; refusing to patch")

    for path, content in updated.items():
        path.write_bytes(content)
    return f"Applied server branding to {len(updated)} files; upstream {PINNED_VERSION} ({PINNED_COMMIT[:12]})."


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="writable copy of the pinned upstream source tree")
    args = parser.parse_args()
    try:
        print(apply(args.source))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"server brand patch refused: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
