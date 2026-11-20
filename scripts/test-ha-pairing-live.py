#!/usr/bin/env python3
"""Exercise an already installed, isolated HA pairing fixture; credentials stay in RAM."""
import argparse
import getpass
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--slug', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    origin = args.origin.rstrip('/')
    # This test mutates pairing state and signs out its own app session. Only
    # the explicitly named disposable fixture is supported.
    if args.slug != 'local_woowtechbot_pairing_verify_1120':
        parser.error('expected the isolated pairing verification add-on')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    username = input('HA username: ')
    password = getpass.getpass('HA password (hidden): ')
    result = {'time_utc': datetime.now(timezone.utc).isoformat(),
        'scope': 'real HA Core/Supervisor and Chromium; isolated minimal pairing add-on',
        'slug': args.slug, 'version': '0.1.7-pairing-test', 'checks': {}, 'complete': False,
        'not_covered': ['complete toolchain image installation', 'native phone app',
            'real non-admin HA account', 'email delivery', 'HA reboot']}
    stage = 'login'
    frame = prefix = refresh = None
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=['--disable-dev-shm-usage'])
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=origin)
        page = context.new_page()
        page.set_default_timeout(45000)
        documents = []
        def record_document(response):
            if response.request.resource_type == 'document' and '/api/hassio_ingress/' in response.url:
                documents.append({'status': response.status,
                    'csp': response.headers.get('content-security-policy'),
                    'x_frame_options': response.headers.get('x-frame-options')})
        page.on('response', record_document)

        def app_api(route, method='GET', body=None):
            return frame.evaluate('''async ({url,method,body}) => {
              const r=await fetch(url,{method,credentials:'same-origin',
                headers:{'content-type':'application/json'},
                ...(body===null?{}:{body:JSON.stringify(body)})});
              return {status:r.status,body:await r.json().catch(()=>null)};
            }''', {'url': prefix + route, 'method': method, 'body': body})

        def portal_api(route, method='GET', body=None, invalid=False, missing=False):
            return frame.evaluate('''async ({url,method,body,invalid,missing}) => {
              const auth=parent.document.querySelector('home-assistant').hass.auth;
              if(auth.expired) await auth.refreshAccessToken();
              const headers={'content-type':'application/json','x-woow-action':'pairing'};
              if(!missing) headers['x-woow-ha-authorization']='Bearer '+
                (invalid?'invalid-token-for-negative-check':auth.data.access_token);
              else headers['x-remote-user-admin']='1';
              const r=await fetch(url,{method,headers,credentials:'same-origin',
                ...(body===null?{}:{body:JSON.stringify(body)})});
              return {status:r.status,body:await r.json().catch(()=>null)};
            }''', {'url': prefix + '/_woowtechbot/api/' + route, 'method': method,
                   'body': body, 'invalid': invalid, 'missing': missing})

        def ready():
            frame.locator('#browser-generate').wait_for(state='attached')
            expect(frame.locator('#browser-generate')).to_be_enabled(timeout=45000)

        try:
            page.goto(origin, wait_until='domcontentloaded')
            page.locator('input[name="username"]').fill(username)
            page.locator('input[name="password"]').fill(password)
            password = ''
            page.locator('input[name="password"]').press('Enter')
            page.locator('ha-sidebar').wait_for(state='visible')
            refresh = page.evaluate("JSON.parse(localStorage.getItem('hassTokens')).refresh_token")
            result['checks']['real_ha_login'] = True
            stage = 'sidebar_portal'
            page.locator(f'ha-sidebar a[href$="/{args.slug}"]').first.click()
            iframe = page.locator('iframe').first
            iframe.wait_for(state='visible')
            frame = iframe.element_handle().content_frame()
            frame.wait_for_url('**/api/hassio_ingress/**/_woowtechbot/')
            prefix = frame.url.split('/_woowtechbot/', 1)[0]
            ready()
            result['checks']['real_sidebar_redirect_and_admin_auth'] = True
            status = portal_api('status')
            assert status['status'] == 200
            assert status['body']['adminEmailConfigured'] is True
            assert status['body']['seedStatus'] == 'seeded'
            assert status['body']['emailReady'] is False
            result['checks']['first_admin_seed_status'] = True
            assert frame.locator('#phone-generate').is_disabled()
            assert portal_api('pairing', 'POST', {'kind': 'phone'})['status'] == 409
            result['checks']['phone_requires_independent_public_url'] = True
            assert portal_api('status', invalid=True)['status'] == 401
            assert portal_api('status', missing=True)['status'] == 401
            result['checks']['invalid_token_and_spoofed_header_refused'] = True
            assert app_api('/api/config')['status'] in (401, 403)
            assert app_api('/api/auth/email/start', 'POST', {'email': 'seed@example.test'})['status'] == 503
            result['checks']['unpaired_app_protected_and_unconfigured_mail_blocked'] = True
            # Capture only our iframe before minting any secret or loading an
            # account page; the HA sidebar and avatar are excluded.
            iframe.screenshot(path=str(args.output.with_suffix('.png')))
            stage = 'regenerate'
            frame.locator('[data-screen="browser"]').click()
            frame.locator('#browser-generate').click()
            expect(frame.locator('#browser-code')).not_to_have_value('', timeout=15000)
            first = portal_api('pairing?kind=browser')['body']['pairing']
            frame.locator('#copy-code').click()
            expect(frame.locator('#feedback')).to_have_text(re.compile('^已複製配對碼'))
            assert page.evaluate('navigator.clipboard.readText()') == first['code']
            frame.locator('#copy-link').click()
            expect(frame.locator('#feedback')).to_have_text(re.compile('^已複製一次性配對連結'))
            assert page.evaluate('navigator.clipboard.readText()') == first['url']
            page.evaluate("navigator.clipboard.writeText('')")
            result['checks']['clipboard_code_and_link_with_browser_permission'] = True
            ready()
            frame.locator('#browser-generate').click()
            expect(frame.locator('#browser-code')).not_to_have_value(first['code'], timeout=15000)
            expect(frame.locator('#browser-code')).not_to_have_value('')
            assert app_api('/api/auth/pair', 'POST', {'code': first['code'], 'cookie': True})['status'] == 401
            first = None
            live = portal_api('pairing?kind=browser')['body']['pairing']
            assert live['url'].startswith(prefix + '/pair#code=')
            assert live['externalUrl'] is None
            live = None
            result['checks']['regeneration_invalidates_old_code'] = True
            stage = 'real_app_pair_form'
            frame.locator('#browser-open').click()
            frame.locator('#pair-code').wait_for(state='visible')
            expect(frame.locator('#pair-code')).not_to_have_value('')
            frame.locator('#pair-code').press('Enter')
            expect(frame.locator('#pair-code')).to_have_count(0, timeout=15000)
            session = app_api('/api/auth/session')
            assert session['status'] == 200 and session['body']['kind'] == 'session'
            config = app_api('/api/config')
            assert config['status'] == 200 and config['body']['signIn']['admins'] == ['seed@example.test']
            config = session = None
            result['checks']['real_pair_form_and_seeded_admin_loaded'] = True
            stage = 'cancel_used_preserves_session'
            frame.goto(prefix + '/_woowtechbot/', wait_until='domcontentloaded')
            ready()
            assert portal_api('pairing?kind=browser')['body']['pairing'] is None
            assert portal_api('pairing?kind=browser', 'DELETE')['status'] == 200
            assert app_api('/api/auth/session')['status'] == 200
            result['checks']['cancel_used_pairing_preserves_login'] = True
            stage = 'logout_and_redirect'
            assert app_api('/api/auth/logout', 'POST', {})['status'] == 200
            assert app_api('/api/auth/session')['status'] in (401, 403)
            result['checks']['own_app_session_revoked'] = True
            frame.goto(prefix + '/', wait_until='domcontentloaded')
            frame.wait_for_url('**/_woowtechbot/')
            ready()
            result['checks']['logout_returns_to_management_portal'] = True
            result['complete'] = True
        except Exception as error:
            # Browser assertion text can contain a pairing code or ingress URL.
            result['failure'] = {'stage': stage, 'type': type(error).__name__}
            if 'Content Security Policy' in str(error):
                result['failure']['message'] = 'Test wait blocked by page CSP; do not weaken CSP.'
            result['ingress_documents'] = documents
            if frame:
                try:
                    result['failure']['portal_message'] = frame.locator('#connection-message').text_content(timeout=1000)
                except Exception:
                    pass
        finally:
            password = ''
            if frame and prefix:
                try:
                    for kind in ('browser', 'phone'):
                        portal_api('pairing?kind=' + kind, 'DELETE')
                    if not result['checks'].get('own_app_session_revoked'):
                        app_api('/api/auth/logout', 'POST', {})
                        result['checks']['own_app_session_revoked'] = app_api('/api/auth/session')['status'] in (401, 403)
                except Exception:
                    result['checks']['pending_cleanup_error'] = True
            if refresh:
                response = context.request.post(origin + '/auth/revoke', form={'token': refresh})
                result['checks']['own_ha_refresh_revoked'] = response.status == 200
            try:
                page.evaluate("navigator.clipboard.writeText('')")
            except Exception:
                pass
            refresh = None
            context.close()
            browser.close()
    result['complete'] = result['complete'] and result['checks'].get('own_ha_refresh_revoked', False)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result['complete'] else 1


if __name__ == '__main__':
    raise SystemExit(run())
