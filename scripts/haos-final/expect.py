#!/usr/bin/env python3
"""Test branch only (test/haos-final-image-20261228): the expected values of the final image test.

Usage: expect.py IMAGE_TAG [OVERRIDES_JSON] > expect.json
The defaults are the 0.1.10 release claims (CHANGELOG.md 0.1.10 / the release notes; 0.1.8 and 0.1.9 claims still hold). OVERRIDES_JSON replaces any of them;
a value of null means "record what the image shows, do not assert it" (for example the 0.1.7 image, which predates
the About edition line and the storage choices). Unknown keys are refused so a typo cannot silently skip a check.
"""
import json
import sys

tag = sys.argv[1]
overrides = json.loads(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].strip() else {}
GB = 1024 ** 3
core = overrides.get('core_version', '0.1.219')
expect = {
    # Supervisor's add-on info and the config.yaml the store serves
    'addon_version': tag,
    # /api/health "version" inside the add-on (the OpenMausBot core)
    'core_version': core,
    # About's first line in zh-TW; the server reports OMB_EDITION_VERSION
    'about_line': f'woowtechbot {tag}（核心 OpenMausBot {core}）' if core else None,
    # true: 新功能 -> <repo>/releases, 傳送意見回饋 -> <repo>/issues, About 版本發布 -> <repo>/releases, About GitHub -> <repo>;
    # false: none of them opens this add-on's repository (an edition without OMB_PRODUCT_REPOSITORY); null: record only
    'product_links': True,
    # the account page as a browser (HA sidebar) shows it: page name, and no "MausBot 帳號" heading on it
    'account_page_name': '你的帳號',
    'account_page_without_mausbot_title': True,
    # Settings -> 資料 -> 儲存空間: the choices of the select, and the default ceiling /api/attachment-storage reports
    'storage_options': ['預設（4 GB）', '1 GB', '2 GB', '4 GB', '8 GB', '16 GB', '32 GB', '64 GB'],
    'storage_default_bytes': 4 * GB,
    # the 0.1.8 launcher's line when no Odoo connection is on (the options keep both off)
    'no_wait_line': True,
    # the first start logs no data format notice; on an update /data/.openmausbot/data-format.json is unchanged
    'data_format_notice': False,
    'data_format_unchanged_on_update': True,
    # the in-add-on tool list and document_read smokes of the HAOS harness
    'tools_smoke': True,
    # 0.1.10 LINE channel without a LINE account: POST /hooks/line/<unknown address> (no signature) through the add-on's
    # 8080 edge answers 404 "Unknown LINE channel", GET answers 405, and the server and app bundles carry the LINE door
    # and the card's strings (scripts/haos-final/line-door.mjs)
    'line_channel': True,
}
unknown = sorted(set(overrides) - set(expect))
if unknown:
    sys.exit(f'unknown expectation keys: {unknown}')
expect.update(overrides)
print(json.dumps(expect, ensure_ascii=False, indent=1))
