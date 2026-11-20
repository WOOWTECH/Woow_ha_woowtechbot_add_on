#!/usr/bin/env python3
"""Apply the pinned, source-only Woowtechbot product-name patch."""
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

# Exact pre-patch file digests bind this patch to the reviewed source snapshot.
PREIMAGE = {
    "src/lib/brand.ts": "2b2d7c3425702c0e827e272b8d863560d4a6afe673cddaeda9983eb61d637a92",
    "src/lib/brand.test.ts": "edc4131f2a80b2ebab42a6f14ceb4425542ceb866b1629e631b9b50d52610301",
    "public/manifest.webmanifest": "90b324296488fe47ccf8df7c98763fd963d980323f489ae3dbe89983cff57e98",
    "index.html": "b92fa69b0bcb2ca3809e3fb502e109a3193656c8ededd0ce6218e4abc0daf82e",
    "rail.html": "f7eccbf60b8f2f7f1eb22e6cfa1378b270038279182edd07c9bef12c3409945d",
}
POSTIMAGE = {
    "src/lib/brand.ts": "8251d514a1a52b9cb414eb35525c279300dc41195e54cd3b2e813253bcef60c8",
    "src/lib/brand.test.ts": "8f0a4306cbe77c834f448fcf0d2692cfa66e5ae9771bc9579a04a83f933e40f0",
    "public/manifest.webmanifest": "6640571dfed818be8ab22d7e7298dd39ee454c4c91feb9257b51970bde7f4ac6",
    "index.html": "daffe87972d70eed18437a2d669d3c3b2248a091399ddb7f3ca51e64ea1ade96",
    "rail.html": "e2213c2353cbb7dda9bb062c95e14d6581828ead7259f466b1777b557011f638",
}

REPLACEMENTS = {
    "src/lib/brand.ts": [
        ('export const DEFAULT_BRAND: Brand = { name: "OpenMausBot" };',
         'export const DEFAULT_BRAND: Brand = { name: "woowtechbot" };'),
        ('export const PRODUCT_NAME = "MausBot";',
         'export const PRODUCT_NAME = "woowtechbot";'),
    ],
    "src/lib/brand.test.ts": [
        ('it("names the product MausBot, or a white-label brand file by its own name"',
         'it("names the product woowtechbot, or a white-label brand file by its own name"'),
        ('expect(productName()).toBe("MausBot");', 'expect(productName()).toBe("woowtechbot");'),
        ('expect(brand().name).toBe("OpenMausBot");', 'expect(brand().name).toBe("woowtechbot");'),
    ],
    "public/manifest.webmanifest": [
        ('"name": "OpenMausBot"', '"name": "woowtechbot"'),
        ('"short_name": "OpenMausBot"', '"short_name": "woowtechbot"'),
    ],
    "index.html": [('<title>MausBot</title>', '<title>woowtechbot</title>')],
    "rail.html": [('<title>MausBot</title>', '<title>woowtechbot</title>')],
}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def transform(path: str, text: str) -> str:
    """Apply exact, single-occurrence substitutions; refuse ambiguous inputs."""
    if path not in REPLACEMENTS:
        raise ValueError(f"Unexpected patch path: {path}")
    for before, after in REPLACEMENTS[path]:
        if text.count(before) == 1:
            text = text.replace(before, after, 1)
        elif text.count(after) == 1 and before not in text:
            continue
        else:
            raise ValueError(f"Expected one known branding marker in {path}")
    return text


def apply(root: Path) -> str:
    root = root.resolve(strict=True)
    if root == Path("/") or not (root / "src/lib/brand.ts").is_file():
        raise ValueError("Target must be an OpenMausBot source root")

    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if package.get("version") != PINNED_VERSION:
        raise ValueError(f"Expected upstream version {PINNED_VERSION}")
    for name, digest in (("LICENSE", LICENSE_SHA256), ("NOTICE", NOTICE_SHA256)):
        file = root / name
        if not file.is_file() or sha(file.read_bytes()) != digest:
            raise ValueError(f"Missing or changed upstream {name}; refusing to patch")

    # Preflight every input before writing any file, so a mismatch is fail-closed.
    updated: dict[Path, bytes] = {}
    for relpath, original_digest in PREIMAGE.items():
        path = root / relpath
        raw = path.read_bytes()
        current = sha(raw)
        if current == original_digest:
            text = raw.decode("utf-8")
            result = transform(relpath, text).encode("utf-8")
            if sha(result) != POSTIMAGE[relpath]:
                raise ValueError(f"Unexpected patch output in {relpath}")
            updated[path] = result
        elif current != POSTIMAGE[relpath]:
            raise ValueError(f"Unrecognized source state in {relpath}; refusing to patch")

    for path, content in updated.items():
        path.write_bytes(content)
    return f"Applied Woowtechbot branding to {len(updated)} files; upstream {PINNED_VERSION} ({PINNED_COMMIT[:12]})."


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="disposable writable copy of the pinned source tree")
    args = parser.parse_args()
    try:
        print(apply(args.source))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"brand patch refused: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
