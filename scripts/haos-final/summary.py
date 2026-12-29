#!/usr/bin/env python3
"""Test branch only (test/haos-final-image-20261228): one verdict per release claim from a flow's evidence directory.

Usage: summary.py OUT FLOW > OUT/summary.json. Exit 1 when an asserted claim failed or its evidence is missing.
"""
import json
import os
import sys

out, flow = sys.argv[1], sys.argv[2]


def load(name):
    try:
        with open(os.path.join(out, name)) as handle:
            return json.load(handle)
    except Exception:
        return None


expect = load('expect.json') or {}
claims = {}


def claim(name, evidence, ok):
    claims[name] = {'result': 'PASS' if ok is True else ('RECORDED' if ok is None else 'FAIL'), 'evidence': evidence}


if flow == 'fresh':
    install = load('install-checks.json') or {}
    image = load('image-installed.json') or {}
    first = load('first-start-install.json') or {}
    health = load('health-check.json') or {}
    ingress = (load('ingress/ingress.json') or {})
    checks, recorded = ingress.get('checks', {}), ingress.get('recorded', {})
    claim('addon_version', {'supervisor': install.get('addon_version'), 'expected': expect.get('addon_version')}, install.get('version_ok'))
    claim('image_from_ghcr', {k: image.get(k) for k in ('ghcr_reference', 'ghcr_manifest_digest', 'expected_digest', 'haos_container_image_id')},
          bool(image.get('pulled_from_ghcr') and image.get('same')))
    claim('api_health_core_version', {'version': health.get('version'), 'expected': expect.get('core_version')}, health.get('pass'))
    claim('first_start_no_restart', first, first.get('pass'))
    claim('first_start_no_data_format_notice', {'notice_in_log': install.get('data_format_notice_in_log')},
          None if expect.get('data_format_notice') is None else install.get('notice_ok'))

    def from_checks(name, keys, evidence):
        present = [checks[k] for k in keys if k in checks]
        claim(name, evidence, None if not present else all(v is True for v in present))
    from_checks('ingress_pair_and_app', ['real_ingress_frame', 'paired_from_ha_management_page', 'core_websocket_sees_started_addon', 'sidebar_panel_link_present'],
                {'ingress_frame_path': ingress.get('ingress_frame_path')})
    from_checks('generate_and_read_files', ['fake_model_turn', 'generate_file_made_and_downloaded', 'document_read_reads_upload'],
                {'generate_file': ingress.get('generate_file'), 'document_read': ingress.get('document_read')})
    from_checks('about_line', ['about_edition_line'], {'first_lines': recorded.get('about_first_lines'), 'expected': expect.get('about_line')})
    from_checks('product_links', ['about_github_opens_addon_repo', 'about_releases_opens_addon_releases', 'whats_new_opens_addon_releases',
                                  'feedback_opens_addon_issues', 'about_links_not_addon_repo', 'help_links_not_addon_repo'],
                {'about_links': ingress.get('about_links'), 'help_links': recorded.get('help_links'), 'expected': expect.get('product_links')})
    from_checks('account_page', ['account_page_name', 'account_page_without_mausbot_title'], recorded.get('account_page'))
    from_checks('storage_options', ['storage_options', 'storage_default_ceiling'],
                {'options': recorded.get('storage_options'), 'api': recorded.get('api_attachment_storage'), 'expected': expect.get('storage_options')})
    tools = load('tool-list.json')
    claim('tools_smoke', {'tool_list': (tools or {}).get('result')},
          None if not expect.get('tools_smoke') else bool(tools and tools.get('result') == 'PASS'))
    line = load('line-door.json')
    claim('line_channel', line, None if expect.get('line_channel') is None else bool(line and line.get('result') == 'PASS'))
    claim('ingress_all_checks', {'result': ingress.get('result'), 'check_errors': ingress.get('check_errors')}, ingress.get('result') == 'PASS')
elif flow == 'upgrade':
    up = load('upgrade.json') or {}
    image = load('image-updated.json') or {}
    first = load('first-start-updated.json') or {}
    health = load('health-check.json') or {}
    claim('update_keeps_data', up, up.get('pass'))
    claim('image_from_ghcr', {k: image.get(k) for k in ('ghcr_reference', 'ghcr_manifest_digest', 'expected_digest', 'haos_container_image_id')},
          bool(image.get('pulled_from_ghcr') and image.get('same')))
    claim('first_start_after_update_no_restart', first, first.get('pass'))
    claim('api_health_core_version', {'version': health.get('version')}, health.get('pass'))

failed = [k for k, v in claims.items() if v['result'] == 'FAIL']
print(json.dumps({'flow': flow, 'claims': claims, 'failed': failed, 'result': 'FAIL' if failed else 'PASS'}, ensure_ascii=False, indent=1))
sys.exit(1 if failed else 0)
