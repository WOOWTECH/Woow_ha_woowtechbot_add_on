import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('release_inputs', Path(__file__).with_name('check-release-inputs.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseInputs(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'source.lock.json').write_text(json.dumps({'version': '0.1.7-rc.4', 'arch': 'amd64'}))
        (self.root / 'config.yaml').write_text('version: "0.1.7-rc.4"\n')
        self.image = [{'Architecture': 'amd64', 'Config': {'Labels': {
            'io.hass.version': '0.1.7-rc.4', 'org.opencontainers.image.version': '0.1.7-rc.4'}}}]

    def test_matching_version(self):
        self.assertEqual(release.check(self.root, self.image), '0.1.7-rc.4')

    def test_hermes_image_digest(self):
        for value, valid in (('nousresearch/hermes-agent@sha256:' + 'a' * 64, True),
                             ('nousresearch/hermes-agent:latest', False),
                             ('docker.io/other/hermes-agent@sha256:' + 'a' * 64, False),
                             ('nousresearch/hermes-agent@sha256:' + 'a' * 63, False)):
            (self.root / 'source.lock.json').write_text(json.dumps(
                {'version': '0.1.7-rc.4', 'arch': 'amd64', 'hermes_image': value}))
            with self.subTest(value=value):
                if valid:
                    self.assertEqual(release.check(self.root), '0.1.7-rc.4')
                else:
                    with self.assertRaisesRegex(ValueError, 'Hermes'):
                        release.check(self.root)

    def test_stale_manifest(self):
        (self.root / 'config.yaml').write_text('version: "0.1.7-rc.3"\n')
        with self.assertRaisesRegex(ValueError, 'disagree'):
            release.check(self.root)

    def test_stale_ha_label_with_current_oci_label(self):
        self.image[0]['Config']['Labels']['io.hass.version'] = '0.1.7-rc.3'
        with self.assertRaisesRegex(ValueError, 'both match'):
            release.check(self.root, self.image)

    def test_missing_labels(self):
        self.image[0]['Config']['Labels'] = None
        with self.assertRaisesRegex(ValueError, 'both match'):
            release.check(self.root, self.image)

    def test_wrong_architecture(self):
        self.image[0]['Architecture'] = 'arm64'
        with self.assertRaisesRegex(ValueError, 'architecture mismatch'):
            release.check(self.root, self.image)


if __name__ == '__main__':
    unittest.main()
