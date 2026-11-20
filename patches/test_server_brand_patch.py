import os
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location("server_brand_patch", Path(__file__).with_name("server_brand_patch.py"))
PATCH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PATCH)
SOURCE = Path(os.environ["OMB_TEST_SOURCE"])


class ServerBrandPatchTests(unittest.TestCase):
    def make_source(self, root: Path) -> None:
        (root / "server").mkdir(parents=True)
        (root / "package.json").write_text(json.dumps({"version": PATCH.PINNED_VERSION}), encoding="utf-8")
        for name in ("LICENSE", "NOTICE"):
            shutil.copyfile(SOURCE / name, root / name)
        for relpath in PATCH.PREIMAGE:
            shutil.copyfile(SOURCE / relpath, root / relpath)

    def test_changes_server_product_and_login_mail_labels_only(self):
        brand = PATCH.transform("server/brand.ts", (SOURCE / "server/brand.ts").read_text())
        mail = PATCH.transform("server/sign-in-mail.ts", (SOURCE / "server/sign-in-mail.ts").read_text())
        self.assertIn('DEFAULT_BRAND: Brand = { name: "woowtechbot" }', brand)
        self.assertIn('PRODUCT_NAME = "woowtechbot"', brand)
        self.assertIn('Your woowtechbot sign-in code for ${target}', mail)
        self.assertIn('Your woowtechbot sign-in code"', mail)
        self.assertIn('target ?? "woowtechbot"', mail)
        self.assertIn("randomInt(0, 100_000_000)", mail)
        self.assertIn("timingSafeEqual(entry.hash, digest(code))", mail)
        self.assertIn('OMB_SIGNIN_SMTP_URL', mail)

    def test_repeatable_exact_postimages_and_no_partial_write_on_tampering(self):
        with tempfile.TemporaryDirectory(prefix="server-brand-patch-") as tmp:
            root = Path(tmp) / "source"
            root.mkdir()
            self.make_source(root)
            self.assertIn("2 files", PATCH.apply(root))
            post = {rel: hashlib.sha256((root / rel).read_bytes()).hexdigest() for rel in PATCH.PREIMAGE}
            self.assertEqual(post, PATCH.POSTIMAGE)
            self.assertIn("0 files", PATCH.apply(root))
            self.assertEqual(post, {rel: hashlib.sha256((root / rel).read_bytes()).hexdigest() for rel in PATCH.PREIMAGE})

            changed = Path(tmp) / "changed"
            shutil.copytree(root, changed)
            target = changed / "server/sign-in-mail.ts"
            target.write_text(target.read_text() + "\n// unexpected change\n", encoding="utf-8")
            before = {rel: (changed / rel).read_bytes() for rel in PATCH.PREIMAGE}
            with self.assertRaisesRegex(ValueError, "Unrecognized source state"):
                PATCH.apply(changed)
            self.assertEqual(before, {rel: (changed / rel).read_bytes() for rel in PATCH.PREIMAGE})

    def test_version_and_license_must_match(self):
        with tempfile.TemporaryDirectory(prefix="server-brand-pin-") as tmp:
            root = Path(tmp) / "source"
            root.mkdir()
            self.make_source(root)
            (root / "package.json").write_text('{"version":"0.1.170"}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Expected upstream version"):
                PATCH.apply(root)
            (root / "package.json").write_text(json.dumps({"version": PATCH.PINNED_VERSION}), encoding="utf-8")
            (root / "NOTICE").write_text("modified", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "NOTICE"):
                PATCH.apply(root)

    def test_unknown_paths_or_ambiguous_markers_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "Unexpected patch path"):
            PATCH.transform("server/routes.ts", "MausBot")
        with self.assertRaisesRegex(ValueError, "known branding marker"):
            PATCH.transform("server/brand.ts", 'export const PRODUCT_NAME = "MausBot";\nexport const PRODUCT_NAME = "MausBot";')


if __name__ == "__main__":
    unittest.main()
