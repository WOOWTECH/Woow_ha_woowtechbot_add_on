#!/usr/bin/env python3
"""Test branch only (test/haos-final-image-20261228): the published image through the real Home Assistant frontend
and Ingress. Based on scripts/haos-real/ingress.py; the expected values come from EXPECT_FILE (expect.py), where null
means "record only". On top of the HAOS harness it checks the release claims a browser can see: About's first line and
its links, 新功能 and 傳送意見回饋 in the Help menu, the account page as the browser shows it, Settings -> 資料 ->
儲存空間 and the server's own answers (/api/health, /api/brand, /api/attachment-storage).

Runs on the GitHub runner against the HAOS VM (http://127.0.0.1:8123) with Playwright's Chromium:
  main    log in as the onboarded owner, read the add-on through HA Core's supervisor/api WebSocket, open the add-on's
          sidebar panel (real Ingress), pair this browser from the add-on's own management page, then through the
          Ingress path: point the app at the runner's fake model, create a bot, run a plain turn, a generate_file turn
          (and download the file) and a document_read turn, and open About (zh-TW).
  panels  log in and list the frontend panels that mention woowtechbot (to show the panel is gone after removal).
Credentials come from HA_CREDS (mode 600 file made by onboard.py); pairing codes, cookies and tokens stay in the browser.
Writes OUT_DIR/ingress.json (or panels-<label>.json) and screenshots.
"""
import base64
import hashlib
import json
import os
import re
import sys
import time
import uuid

from playwright.sync_api import expect, sync_playwright

# The add-on verifies HA tokens at <ingress_origin>/api/websocket from inside HAOS, where 'homeassistant' is Core;
# Chromium maps the same name to the runner's forwarded port, so the browser and the add-on agree on one origin.
ORIGIN = os.environ.get('HA_ORIGIN', 'http://homeassistant:8123')
mode = sys.argv[1]
label = sys.argv[2] if len(sys.argv) > 2 else 'main'
out = os.environ['OUT_DIR']
creds = json.load(open(os.environ['HA_CREDS']))
EXPECT = json.load(open(os.environ['EXPECT_FILE']))
edition = EXPECT['addon_version']
core = EXPECT['core_version']
model_url = os.environ.get('FAKE_MODEL_URL', 'http://10.0.2.2:18080/v1')
MODEL = 'haos-fixture'
ADDON_REPO = 'https://github.com/WOOWTECH/Woow_ha_woowtechbot_add_on'
report = {'scope': 'real HAOS VM: HA Core frontend, Supervisor Ingress, Playwright Chromium; scripted fake model on the runner',
          'mode': mode, 'expect': EXPECT, 'checks': {}, 'recorded': {}, 'check_errors': {}, 'steps': [], 'result': 'FAIL'}
os.makedirs(out, exist_ok=True)
report_file = f'{out}/ingress.json' if mode == 'main' else f'{out}/panels-{label}.json'


def save():
    with open(report_file, 'w') as handle:
        json.dump(report, handle, indent=1, ensure_ascii=False)


def step(name):
    report['steps'].append({'step': name, 't': round(time.time() - started, 1)})
    print('step', name, flush=True)
    save()


OPEN_STUB = """window.__opened=[];const __open=window.open;window.open=function(u){window.__opened.push(String(u));return null};
document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href]');
if(a&&(a.target==='_blank'||new URL(a.href,location.href).origin!==location.origin)){window.__opened.push(a.href);e.preventDefault()}},true);"""

API_JS = r"""async ({path, method, body, contentType, raw}) => {
  const prefix = location.pathname.match(/^\/api\/hassio_ingress\/[^/]+/)[0];
  const headers = {};
  let payload;
  if (body !== null && body !== undefined) {
    if (contentType) { headers['content-type'] = contentType; payload = body; }
    else { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  const r = await fetch(prefix + path, {method, headers, body: payload, credentials: 'same-origin', cache: 'no-store'});
  if (raw) {
    const bytes = new Uint8Array(await r.arrayBuffer()); let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return {status: r.status, b64: btoa(s), contentType: r.headers.get('content-type'), disposition: r.headers.get('content-disposition')};
  }
  const t = await r.text(); let v = null; try { v = JSON.parse(t); } catch {}
  return {status: r.status, body: v, text: v === null ? t.slice(0, 400) : null};
}"""

started = time.time()
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=['--disable-dev-shm-usage', '--host-resolver-rules=MAP homeassistant 127.0.0.1'])
    report['chromium'] = browser.version
    context = browser.new_context(viewport={'width': 1440, 'height': 1000}, locale='zh-TW', service_workers='block')
    context.add_init_script(OPEN_STUB)
    page = context.new_page()
    page.set_default_timeout(60000)
    page_errors = []
    page.on('pageerror', lambda e: page_errors.append(str(e)[:200]))
    frame = None

    def shot(name, element=None):
        try:
            (element or page).screenshot(path=f'{out}/{name}')
            report.setdefault('screenshots', []).append(name)
        except Exception as error:
            report.setdefault('screenshot_errors', []).append(f'{name}: {type(error).__name__}')

    def api(path, method='GET', body=None, status=200, content_type=None, raw=False):
        r = frame.evaluate(API_JS, {'path': path, 'method': method, 'body': body, 'contentType': content_type, 'raw': raw})
        assert r['status'] == status, f"{method} {path} answered {r['status']}: {(r.get('text') or json.dumps(r.get('body')))[:300]}"
        return r if raw else r['body']

    def hass_ws(message):
        return page.evaluate('m => document.querySelector("home-assistant").hass.callWS(m)', message)

    try:
        stage = 'login'
        page.goto(ORIGIN, wait_until='domcontentloaded')
        user = page.locator('input[name="username"]')
        user.wait_for(state='visible', timeout=90000)
        user.fill(creds['username'])
        page.locator('input[name="password"]').fill(creds['password'])
        page.locator('input[name="password"]').press('Enter')
        page.locator('ha-sidebar').wait_for(state='visible', timeout=120000)
        step('ha-login')
        if mode == 'panels':
            panels = hass_ws({'type': 'get_panels'})
            report['panels_total'] = len(panels)
            report['woowtechbot_panels'] = {k: {'component_name': v.get('component_name'), 'url_path': v.get('url_path'), 'title': v.get('title')}
                                            for k, v in panels.items() if 'woowtechbot' in json.dumps(v)}
            report['result'] = 'RECORDED'
            raise SystemExit(0)

        stage = 'supervisor-info-through-core'
        info = hass_ws({'type': 'supervisor/api', 'endpoint': '/addons/local_woowtechbot/info', 'method': 'get'})
        report['addon_info_via_core'] = {k: info.get(k) for k in ('slug', 'version', 'state', 'ingress', 'ingress_panel', 'ingress_url', 'image', 'arch')}
        report['checks']['core_websocket_sees_started_addon'] = info.get('state') == 'started' and info.get('version') == edition
        step('supervisor-info-through-core')

        stage = 'open-panel'
        link = page.locator('ha-sidebar a[href*="local_woowtechbot"]').first
        try:
            link.wait_for(state='visible', timeout=30000)
            report['sidebar_href'] = link.get_attribute('href')
            link.click()
        except Exception:
            report['sidebar_href'] = None
            report['sidebar_links'] = page.locator('ha-sidebar a[href]').evaluate_all('els => els.map(e => e.getAttribute("href")).slice(0, 40)')
            page.goto(ORIGIN + '/hassio/ingress/local_woowtechbot')
        report['checks']['sidebar_panel_link_present'] = bool(report['sidebar_href'])
        page.locator('iframe').first.wait_for(state='visible', timeout=90000)

        def ingress_frame():
            return next((f for f in page.frames if '/api/hassio_ingress/' in f.url), None)
        deadline = time.time() + 90
        while not ingress_frame() and time.time() < deadline:
            time.sleep(0.5)
        frame = ingress_frame() or page.locator('iframe').first.element_handle().content_frame()
        report['frames'] = [re.sub(r'/api/hassio_ingress/[^/]+', '/api/hassio_ingress/<token>', f.url) for f in page.frames][:10]
        report['ingress_frame_path'] = re.sub(r'/api/hassio_ingress/[^/]+', '/api/hassio_ingress/<token>', frame.url.split(ORIGIN, 1)[-1])
        report['checks']['real_ingress_frame'] = '/api/hassio_ingress/' in frame.url
        step('panel-opened')

        stage = 'pair-from-management-page'
        frame.locator('[data-screen="settings"]').wait_for(state='visible', timeout=90000)
        shot('management-page.png')
        frame.locator('[data-screen="browser"]').click()
        expect(frame.locator('#browser-generate')).to_be_enabled(timeout=60000)
        shot('management-browser-pairing.png')
        frame.locator('#browser-generate').click()
        expect(frame.locator('#browser-secret')).to_be_visible(timeout=30000)
        frame.locator('#browser-open').click()
        # The app's pair form opens with the one-time code filled in from the link; the person presses Connect.
        deadline = time.time() + 60
        while time.time() < deadline:
            frame = ingress_frame() or frame
            try:
                frame.locator('#pair-code').wait_for(state='visible', timeout=5000)
                break
            except Exception:
                pass
        expect(frame.locator('#pair-code')).not_to_have_value('', timeout=15000)
        shot('pair-form.png')
        frame.locator('#pair-code').press('Enter')
        step('pair-form-submitted')
        deadline = time.time() + 120
        while time.time() < deadline:
            frame = ingress_frame() or frame
            try:
                frame.wait_for_selector('[data-sidebar-account]', timeout=5000)
                break
            except Exception:
                pass
        frame.wait_for_selector('[data-sidebar-account]', timeout=5000)
        time.sleep(2)
        report['checks']['paired_from_ha_management_page'] = True
        shot('app-shell.png')
        step('paired')

        stage = 'configure-fake-model'
        api('/api/config', 'PATCH', {'openaiCompat': {'key': 'synthetic-haos-real', 'url': model_url, 'model': MODEL},
                                     'features': {'agentsToolBridge': False, 'llmThreadTitles': False}})
        api('/api/instances/openaiCompat/refresh-models', 'POST', {})
        stage = 'create-bot'
        bot = api('/api/bots', 'POST', {'name': 'HAOS 實機測試', 'modelSelection': {'instanceId': 'openaiCompat', 'model': MODEL},
                                        'requireAvailableModel': True}, status=201)['bot']
        bot = api(f"/api/bots/{bot['id']}", 'PATCH', {'computer': 'off', 'browser': False, 'mcpServers': [],
              'toolScope': {'allow': ['mcp:agents:generate_file', 'mcp:agents:attach_file', 'mcp:agents:document_read']}})['bot']
        assert bot.get('threadId'), 'bot has no thread'
        report['bot'] = {'created': True, 'toolScope': bot.get('toolScope')}
        report['checks']['bot_created_through_ingress'] = True
        step('bot-created')

        def turn(text, timeout=120):
            before = {m['id'] for m in api(f"/api/threads/{bot['threadId']}/messages?limit=200")['messages']}
            api(f"/api/bots/{bot['id']}/messages", 'POST', {'threadId': bot['threadId'], 'text': text}, status=202)
            end = time.time() + timeout
            while time.time() < end:
                messages = [m for m in api(f"/api/threads/{bot['threadId']}/messages?limit=200")['messages'] if m['id'] not in before]
                terminal = next((m for m in messages if m.get('turnTerminal')), None)
                if terminal:
                    bots = api('/api/bots?messages=0')['bots']
                    if not next((b for b in bots if b['id'] == bot['id']), {}).get('busy'):
                        return terminal, messages
                time.sleep(1)
            raise AssertionError('turn did not finish')

        stage = 'plain-turn'
        token = 'HELLO' + uuid.uuid4().hex[:12]
        terminal, _ = turn(f'HAOS-HELLO {token}')
        report['plain_turn'] = {'succeeded': terminal.get('turnSucceeded') is True,
                                'reply_matches': f'HAOS fake model reply: {token}' in str(terminal.get('text'))}
        report['checks']['fake_model_turn'] = all(report['plain_turn'].values())
        step('plain-turn')

        stage = 'generate-file-turn'
        token = 'GEN' + uuid.uuid4().hex[:12]
        terminal, messages = turn(f'HAOS-GENERATE {token}\nCreate the CSV with generate_file.', timeout=180)
        rows = [m for m in messages if (m.get('tool') or {}).get('name') == 'agents_generate_file']
        attachments = [(m, a) for m in messages for a in (m.get('attachments') or [])]
        output = str(rows[0]['tool'].get('output', '')) if rows else ''
        sha = re.search(r'"sha256"\s*:\s*\\?"([a-f0-9]{64})', output)
        gen = {'succeeded': terminal.get('turnSucceeded') is True, 'tool_rows': len(rows), 'tool_ok': bool(rows) and rows[0]['tool'].get('ok') is True,
               'attachments': len(attachments), 'tool_output_head': output[:400]}
        if attachments:
            message, attachment = attachments[0]
            got = api(f"/api/threads/{bot['threadId']}/messages/{message['id']}/file", 'POST', {'path': attachment['path']}, raw=True)
            data = base64.b64decode(got['b64'])
            gen.update(name=attachment.get('name'), bytes=len(data), sha256=hashlib.sha256(data).hexdigest(),
                       download_has_marker=token.encode() in data and b'713' in data, content_type=got['contentType'],
                       sha256_matches_tool_result=bool(sha) and sha.group(1) == hashlib.sha256(data).hexdigest())
            with open(f'{out}/generated-haos-proof.csv', 'wb') as handle:
                handle.write(data)
        report['generate_file'] = gen
        report['checks']['generate_file_made_and_downloaded'] = gen['succeeded'] and gen['tool_ok'] and gen['attachments'] == 1 and gen.get('download_has_marker') is True
        step('generate-file')

        stage = 'document-read-turn'
        token = 'READ' + uuid.uuid4().hex[:12]
        csv_text = f'marker,quantity,price,total\n{token},17,29,493\n'
        saved = api('/api/files?name=haos-proof-read.csv', 'POST', csv_text, status=201, content_type='text/csv')
        terminal, messages = turn(f'HAOS-READ {token}\nRead this newly uploaded document using document_read.\n\n'
                                  f'<attached-file path="{saved["path"]}" name="haos-proof-read.csv" />', timeout=180)
        rows = [m for m in messages if (m.get('tool') or {}).get('name') == 'agents_document_read']
        text = str(terminal.get('text'))
        read = {'succeeded': terminal.get('turnSucceeded') is True, 'tool_rows': len(rows), 'tool_ok': bool(rows) and rows[0]['tool'].get('ok') is True,
                'answer_has_values': all(v in text for v in (token, '17', '29', '493'))}
        report['document_read'] = read
        report['checks']['document_read_reads_upload'] = all(v is True for k, v in read.items() if k != 'tool_rows') and read['tool_rows'] == 1
        step('document-read')

        stage = 'conversation-screenshot'
        try:
            prefix = frame.evaluate(r"location.pathname.match(/^\/api\/hassio_ingress\/[^/]+/)[0]")
            frame.goto(ORIGIN + prefix + '/')
            frame.wait_for_selector('[data-sidebar-account]', timeout=60000)
            frame.get_by_text('HAOS 實機測試').first.click(timeout=15000)
            time.sleep(3)
            shot('conversation.png')
        except Exception as error:
            report['conversation_screenshot_error'] = type(error).__name__

        stage = 'about'
        about_name = re.compile(r'^\s*(About woowtechbot|關於 woowtechbot)\s*$')

        def open_about():
            for _ in range(3):
                page.keyboard.press('Escape')
                account = frame.locator('button:has([data-sidebar-account])').first
                if not account.count():
                    account = frame.locator('[data-sidebar-account]').first
                for path, first in (('Help > About', re.compile(r'^\s*(Help|說明)\s*$')), ('Settings > About', re.compile(r'^\s*(Settings|設定)\s*$'))):
                    try:
                        account.click(timeout=10000)
                        time.sleep(0.5)
                        frame.locator('[role=menuitem],button').filter(has_text=first).first.click(timeout=5000)
                        time.sleep(0.8)
                        frame.locator('[role=menuitem],button,a').filter(has_text=about_name).first.click(timeout=8000)
                        return 'account menu > ' + path
                    except Exception:
                        page.keyboard.press('Escape')
                        time.sleep(0.5)
            return None

        report['about_opened_by'] = open_about()
        assert report['about_opened_by'], 'About not found in the account menu'
        dialog = frame.locator('[role=dialog][aria-labelledby="about-dialog-title"]')
        dialog.wait_for(state='visible', timeout=15000)
        time.sleep(0.8)
        about_text = dialog.inner_text()
        report['about_text'] = about_text
        shot('about.png')
        shot('about-dialog.png', dialog)
        names = [n.strip() for n in dialog.locator('button,a').all_inner_texts() if n.strip() and not re.match(r'^(Close|關閉)$', n.strip())]
        targets = []
        for name in names:
            if not dialog.is_visible():
                open_about()
                dialog.wait_for(state='visible', timeout=15000)
            frame.evaluate('window.__opened.length = 0')
            dialog.locator('button,a').filter(has_text=re.compile('^\\s*' + re.escape(name) + '\\s*$')).first.click(timeout=8000)
            time.sleep(0.8)
            targets.append({'name': name, 'opened': frame.evaluate('window.__opened.slice()')})
        report['about_links'] = targets
        opened = lambda n: next((t['opened'] for t in targets if t['name'] == n), [])
        lines = [l.strip() for l in about_text.split('\n') if l.strip()]
        report['recorded']['about_first_lines'] = lines[:3]
        if EXPECT['about_line'] is not None:
            want = EXPECT['about_line']
            report['checks']['about_edition_line'] = any(l == want or l.startswith(want + ' · ') for l in lines)
        if EXPECT['product_links'] is True:
            report['checks']['about_github_opens_addon_repo'] = bool(opened('GitHub')) and all(u.rstrip('/') == ADDON_REPO for u in opened('GitHub'))
            report['checks']['about_releases_opens_addon_releases'] = opened('版本發布') == [ADDON_REPO + '/releases']
        elif EXPECT['product_links'] is False:
            report['checks']['about_links_not_addon_repo'] = not any(u.startswith(ADDON_REPO) for t in targets for u in t['opened'])
        step('about')

        def guarded(name, fn, required=True):
            """One release check: an exception is recorded for that check and the others still run. It fails the run only
            when the check asserts something (required); a record-only check that cannot run is just recorded."""
            try:
                fn()
            except Exception as error:
                report['check_errors'][name] = f'{type(error).__name__}: {str(error)[:300]}'
                if required:
                    report['checks'].setdefault(name, False)
                shot(f'failure-{name}.png')
                try:
                    report['recorded'][f'{name}_frame_text'] = frame.locator('body').inner_text(timeout=5000)[:1500]
                except Exception:
                    pass
            for _ in range(3):
                page.keyboard.press('Escape')
                time.sleep(0.3)
            step(name)

        def close_dialogs():
            for _ in range(3):
                page.keyboard.press('Escape')
                time.sleep(0.3)

        def server_answers():
            health = api('/api/health')
            report['recorded']['api_health'] = {k: health.get(k) for k in ('version', 'healthy', 'ok', 'status') if k in health}
            report['checks']['api_health_version_is_core'] = health.get('version') == core
            try:
                report['recorded']['api_brand'] = api('/api/brand')
            except AssertionError as error:
                report['recorded']['api_brand'] = str(error)[:200]
            try:
                storage = api('/api/attachment-storage')
            except AssertionError as error:
                storage = {}
                report['recorded']['api_attachment_storage_error'] = str(error)[:200]
            report['recorded']['api_attachment_storage'] = {k: v for k, v in storage.items() if k.endswith('Bytes') or k in ('count', 'files')}
            if EXPECT['storage_default_bytes'] is not None:
                report['checks']['storage_default_ceiling'] = storage.get('defaultBytes', storage.get('maxBytes')) == EXPECT['storage_default_bytes']
        guarded('server_answers', server_answers)

        def help_menu():
            close_dialogs()
            item_names = re.compile(r'^\s*(新功能|傳送意見回饋)\s*$')
            found = {}
            for want in ('新功能', '傳送意見回饋'):
                account = frame.locator('button:has([data-sidebar-account])').first
                if not account.count():
                    account = frame.locator('[data-sidebar-account]').first
                account.click(timeout=10000)
                time.sleep(0.5)
                frame.locator('[role=menuitem],button').filter(has_text=re.compile(r'^\s*(Help|說明)\s*$')).first.click(timeout=5000)
                time.sleep(0.8)
                if 'help_items' not in report['recorded']:
                    report['recorded']['help_items'] = [n.strip() for n in frame.locator('[role=menuitem]').all_inner_texts() if n.strip()][:20]
                    shot('help-menu.png')
                row = frame.locator('[role=menuitem],button,a').filter(has_text=re.compile(r'^\s*' + want + r'\s*$'))
                if not row.count():
                    found[want] = None
                    close_dialogs()
                    continue
                frame.evaluate('window.__opened.length = 0')
                row.first.click(timeout=8000)
                time.sleep(0.8)
                found[want] = frame.evaluate('window.__opened.slice()')
                close_dialogs()
            report['recorded']['help_links'] = found
            if EXPECT['product_links'] is True:
                report['checks']['whats_new_opens_addon_releases'] = found.get('新功能') == [ADDON_REPO + '/releases']
                report['checks']['feedback_opens_addon_issues'] = found.get('傳送意見回饋') == [ADDON_REPO + '/issues']
            elif EXPECT['product_links'] is False:
                report['checks']['help_links_not_addon_repo'] = not any(u.startswith(ADDON_REPO) for v in found.values() for u in (v or []))
        guarded('help_menu_links', help_menu, EXPECT['product_links'] is not None)

        def open_settings():
            close_dialogs()
            account = frame.locator('button:has([data-sidebar-account])').first
            if not account.count():
                account = frame.locator('[data-sidebar-account]').first
            account.click(timeout=10000)
            time.sleep(0.5)
            # Playwright runs has_text regexes in the browser, where \b is ASCII only: '設定\b' never matches. End with \s or $.
            frame.locator('[role=menuitem],button').filter(has_text=re.compile(r'^\s*(Settings|設定)(\s|$)')).first.click(timeout=5000)
            time.sleep(1.5)

        def advanced_mode_on():
            """0.1.219 lists the Data page only in Advanced mode (settings-index.ts: advancedOnly), and a fresh browser starts
            in the simple mode. Records the switch as found, then turns it on if it is off."""
            switch = frame.locator('[data-settings-advanced-switch]').first
            if not switch.count():
                report['recorded']['advanced_mode_switch'] = None
                return
            before = switch.get_attribute('aria-checked') or switch.get_attribute('data-state')
            report['recorded']['advanced_mode_before'] = before
            if before not in ('true', 'checked'):
                switch.click(timeout=5000)
                time.sleep(1.5)
            report['recorded']['advanced_mode_after'] = switch.get_attribute('aria-checked') or switch.get_attribute('data-state')

        def nav(name):
            target = frame.locator('[data-settings-nav] button, [data-settings-nav] a, nav button, nav a, [role=tab], button, a').filter(
                has_text=re.compile(r'^\s*' + re.escape(name))).first
            target.click(timeout=10000)
            time.sleep(1.5)

        def account_page():
            open_settings()
            nav(EXPECT['account_page_name'] or '你的帳號')
            header = frame.locator('[data-settings-scope]').first
            scope = header.inner_text(timeout=10000).strip() if header.count() else None
            headings = [h.strip() for h in frame.locator('h1,h2,h3').all_inner_texts() if h.strip()][:12]
            report['recorded']['account_page'] = {'scope_line': scope, 'headings': headings}
            shot('account-page.png')
            if EXPECT['account_page_name'] is not None:
                report['checks']['account_page_name'] = EXPECT['account_page_name'] in headings
            if EXPECT['account_page_without_mausbot_title'] is True:
                report['checks']['account_page_without_mausbot_title'] = not any(re.search(r'MausBot\s*帳號', h) for h in headings + [scope or ''])
        guarded('account_page', account_page, EXPECT['account_page_name'] is not None or EXPECT['account_page_without_mausbot_title'] is True)

        def storage_page():
            open_settings()
            advanced_mode_on()
            nav('資料')
            select = frame.locator('select[data-attachments-limit]').first
            select.wait_for(state='visible', timeout=15000)
            options = [o.strip() for o in select.locator('option').all_inner_texts()]
            report['recorded']['storage_options'] = options
            report['recorded']['storage_selected'] = select.input_value()
            shot('storage-page.png')
            if EXPECT['storage_options'] is not None:
                report['checks']['storage_options'] = options == EXPECT['storage_options']
        guarded('storage_page', storage_page, EXPECT['storage_options'] is not None)
        report['page_errors'] = page_errors[:20]
        report['result'] = 'PASS' if report['checks'] and all(v is True for v in report['checks'].values()) else 'FAIL'
    except SystemExit:
        pass
    except Exception as error:
        report['error'] = {'stage': stage, 'message': str(error)[:800]}
        shot(f'failure-{stage}.png')
        if frame is not None:
            try:
                report['frame_text_head'] = frame.locator('body').inner_text(timeout=5000)[:800]
            except Exception:
                pass
    finally:
        save()
        browser.close()
print(json.dumps({k: report.get(k) for k in ('result', 'checks', 'error')}, ensure_ascii=False, indent=1))
sys.exit(0 if report['result'] in ('PASS', 'RECORDED') else 1)
