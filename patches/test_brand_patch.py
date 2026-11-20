import os
import importlib.util
from pathlib import Path
import hashlib
import json
import shutil
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location("brand_patch", Path(__file__).with_name("brand_patch.py"))
PATCH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PATCH)


class BrandPatchTests(unittest.TestCase):
    def test_rewrites_only_known_product_name_markers(self):
        self.assertEqual(
            PATCH.transform("src/lib/brand.ts", 'export const DEFAULT_BRAND: Brand = { name: "OpenMausBot" };\nexport const PRODUCT_NAME = "MausBot";'),
            'export const DEFAULT_BRAND: Brand = { name: "woowtechbot" };\nexport const PRODUCT_NAME = "woowtechbot";',
        )

    def test_transform_is_idempotent(self):
        once = PATCH.transform("index.html", "<title>MausBot</title>")
        self.assertEqual(PATCH.transform("index.html", once), once)

    def test_unknown_or_ambiguous_inputs_fail_closed(self):
        with self.assertRaises(ValueError):
            PATCH.transform("src/lib/brand.ts", 'export const PRODUCT_NAME = "Other";')
        with self.assertRaises(ValueError):
            PATCH.transform("src/lib/brand.ts", 'export const PRODUCT_NAME = "MausBot";\nexport const PRODUCT_NAME = "MausBot";')
        with self.assertRaises(ValueError):
            PATCH.transform("server/api.ts", "MausBot")

    def test_patch_scope_excludes_protocol_data_locales_icons_and_email(self):
        forbidden = ("shared/", "server/", "src/locales/", "public/app-icon", "openmausbot://", "DEFAULT_BOT_NAME")
        joined = "\n".join(PATCH.PREIMAGE) + "\n" + repr(PATCH.REPLACEMENTS)
        for marker in forbidden:
            self.assertNotIn(marker, joined)

    def test_apply_is_repeatable_and_refuses_a_tampered_source_without_partial_writes(self):
        source = Path(os.environ["OMB_TEST_SOURCE"])
        required = ["package.json", "LICENSE", "NOTICE", *PATCH.PREIMAGE]
        with tempfile.TemporaryDirectory(prefix="woowtechbot-brand-test-") as tmp:
            root = Path(tmp) / "source"
            root.mkdir()
            for rel in required:
                dest = root / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source / rel, dest)
            self.assertIn("5 files", PATCH.apply(root))
            baseline = {rel: hashlib.sha256((root / rel).read_bytes()).hexdigest() for rel in required}
            self.assertIn("0 files", PATCH.apply(root))
            self.assertEqual(baseline, {rel: hashlib.sha256((root / rel).read_bytes()).hexdigest() for rel in required})
            self.assertEqual(json.loads((root / "public/manifest.webmanifest").read_text())["name"], "woowtechbot")

            broken = Path(tmp) / "broken"
            shutil.copytree(root, broken)
            rail = broken / "rail.html"
            rail.write_text(rail.read_text().replace("woowtechbot", "unexpected"))
            before = {rel: hashlib.sha256((broken / rel).read_bytes()).hexdigest() for rel in required}
            with self.assertRaisesRegex(ValueError, "Unrecognized source state"):
                PATCH.apply(broken)
            self.assertEqual(before, {rel: hashlib.sha256((broken / rel).read_bytes()).hexdigest() for rel in required})

            # Preserve every branding marker but alter unrelated code: accepting
            # this as a previously patched source would defeat revision pinning.
            rail.write_text((root / "rail.html").read_text() + "\n<!-- unexpected modification -->\n")
            with self.assertRaisesRegex(ValueError, "Unrecognized source state"):
                PATCH.apply(broken)

    def test_source_revision_is_explicitly_pinned(self):
        self.assertEqual(PATCH.PINNED_VERSION, "0.1.169")
        self.assertEqual(len(PATCH.PINNED_COMMIT), 40)
        self.assertEqual(set(PATCH.PREIMAGE), set(PATCH.REPLACEMENTS))
        self.assertEqual(set(PATCH.PREIMAGE), set(PATCH.POSTIMAGE))


if __name__ == "__main__":
    unittest.main()
