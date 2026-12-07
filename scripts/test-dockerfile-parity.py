#!/usr/bin/env python3
"""The aarch64 Lite Dockerfile repeats the add-on layer of the amd64 Dockerfile.

Both layers must stay identical (except the io.hass.arch label), otherwise a new
add-on file or setting would reach only one of the two images.
"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
MARKER = 'RUN groupadd --system woow-mcp'


def add_on_layer(text, arch):
    return text[text.index(MARKER):].replace(f'io.hass.arch="{arch}"', 'io.hass.arch="<arch>"')


class DockerfileParity(unittest.TestCase):
    def setUp(self):
        self.amd64 = (ROOT / 'Dockerfile').read_text()
        self.aarch64 = (ROOT / 'Dockerfile.aarch64').read_text()

    def test_add_on_layer_is_identical(self):
        layer = add_on_layer(self.amd64, 'amd64')
        self.assertIn('io.hass.arch="<arch>"', layer)
        self.assertEqual(layer, add_on_layer(self.aarch64, 'aarch64'))

    def test_a_missing_copy_is_detected(self):
        changed = self.aarch64.replace('COPY addon/mail-settings.cjs /opt/omb-addon/\n', '')
        self.assertNotEqual(self.aarch64, changed)
        self.assertNotEqual(add_on_layer(self.amd64, 'amd64'), add_on_layer(changed, 'aarch64'))

    def test_lite_has_no_tool_layer(self):
        code = '\n'.join(line for line in self.aarch64.splitlines() if not line.lstrip().startswith('#'))
        for needle in ('TOOLS_IMAGE', 'omb-tools', 'espeak', '/opt/woowtechbot'):
            self.assertNotIn(needle, code)
        self.assertIn('FROM ${APP_IMAGE}', code)


if __name__ == '__main__':
    unittest.main()
