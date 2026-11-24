#!/usr/bin/env python3
"""Fail before a large build if Supervisor and source versions disagree."""
import argparse
import json
from pathlib import Path
import re


def check(root, image=None):
    lock = json.loads((root / 'source.lock.json').read_text())
    version = lock['version']
    if not isinstance(version, str) or not re.fullmatch(r'\d+\.\d+\.\d+(?:-rc\.\d+)?', version):
        raise ValueError('unsupported release version')
    # This repository uses one quoted, top-level manifest version. Do not add a
    # YAML dependency to the offline build just to compare that scalar.
    versions = re.findall(r'^version: "([^"]+)"\s*$', (root / 'config.yaml').read_text(), re.M)
    if versions != [version]:
        raise ValueError('config.yaml and source.lock.json versions disagree')
    if lock['arch'] != 'amd64':
        raise ValueError('unverified architecture')
    hermes = lock.get('hermes_image')
    if hermes is not None and not re.fullmatch(r'nousresearch/hermes-agent@sha256:[0-9a-f]{64}', hermes):
        raise ValueError('Hermes image must be pinned by digest')
    if image is not None:
        if len(image) != 1:
            raise ValueError('expected exactly one inspected image')
        info = image[0]
        labels = info.get('Config', {}).get('Labels') or {}
        if info.get('Architecture') != lock['arch']:
            raise ValueError('image architecture mismatch')
        if any(labels.get(key) != version for key in ('io.hass.version', 'org.opencontainers.image.version')):
            raise ValueError('HA and OCI image versions must both match the source')
    return version


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument('--image-inspect', type=Path)
    args = parser.parse_args()
    try:
        image = json.loads(args.image_inspect.read_text()) if args.image_inspect else None
        print(check(args.root, image))
    except (ValueError, KeyError, TypeError) as error:
        parser.exit(1, f'release inputs: {error}\n')
