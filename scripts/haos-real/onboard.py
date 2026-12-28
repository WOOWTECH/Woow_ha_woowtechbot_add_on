#!/usr/bin/env python3
"""Test branch only: completes Home Assistant onboarding of a disposable HAOS VM through the onboarding REST API.

The owner account's name and password are made here at random, written only to CREDS (mode 600, never uploaded)
and masked in the GitHub log. Usage: onboard.py CREDS OUTPUT_JSON
"""
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ORIGIN = os.environ.get('HA_API_ORIGIN', 'http://127.0.0.1:8123')
CLIENT_ID = ORIGIN + '/'
creds_path, out_path = sys.argv[1], sys.argv[2]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)
redirects = []


def call(path, body=None, token=None, form=False, method=None):
    """One request; a 30x is followed by hand with the same method and body (Core answers some API paths with 307)."""
    headers = {}
    data = None
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode()
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
        else:
            data = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
    url = ORIGIN + path
    for _ in range(5):
        request = urllib.request.Request(url, data=data, headers=headers, method=method or ('POST' if data else 'GET'))
        try:
            with _opener.open(request, timeout=60) as response:
                raw = response.read().decode()
                try:
                    return json.loads(raw) if raw else {}
                except ValueError:
                    raise RuntimeError(f'{path}: not JSON from {urllib.parse.urlsplit(url).path} '
                                       f'({response.headers.get("Content-Type")}): {raw[:200]!r}; redirects {redirects}')
        except urllib.error.HTTPError as error:
            if error.code in (301, 302, 303, 307, 308) and error.headers.get('Location'):
                target = urllib.parse.urljoin(url, error.headers['Location'])
                redirects.append({'path': path, 'status': error.code, 'to': urllib.parse.urlsplit(target).path})
                url = target
                continue
            raise
    raise RuntimeError(f'too many redirects for {path}')


result = {'scope': 'Home Assistant onboarding REST API on the HAOS VM', 'steps': []}
username = 'haos-real-' + secrets.token_hex(4)
password = secrets.token_urlsafe(30)
print(f'::add-mask::{password}', flush=True)
result['before'] = call('/api/onboarding')
for attempt in range(30):
    try:
        auth = call('/api/onboarding/users', {'client_id': CLIENT_ID, 'name': 'HAOS real test owner', 'username': username,
                                              'password': password, 'language': 'zh-Hant'})
        break
    except Exception as error:  # Core can still be finishing its start
        if attempt == 29:
            raise
        time.sleep(10)
result['steps'].append('users')
tokens = call('/auth/token', {'grant_type': 'authorization_code', 'code': auth['auth_code'], 'client_id': CLIENT_ID}, form=True)
for value in (tokens['access_token'], tokens['refresh_token']):
    print(f'::add-mask::{value}', flush=True)
access = tokens['access_token']
call('/api/onboarding/core_config', {}, access)
result['steps'].append('core_config')
call('/api/onboarding/analytics', {}, access)
result['steps'].append('analytics')
call('/api/onboarding/integration', {'client_id': CLIENT_ID, 'redirect_uri': ORIGIN + '/?auth_callback=1'}, access)
result['steps'].append('integration')
result['after'] = call('/api/onboarding')
config = call('/api/config', token=access)
result['core'] = {k: config.get(k) for k in ('version', 'state', 'safe_mode', 'language', 'components_count')}
result['core']['hassio_loaded'] = 'hassio' in config.get('components', [])
result['owner_account'] = 'random name and password made on the runner; not recorded'
result['redirects_followed'] = redirects
result['complete'] = all(step.get('done') for step in result['after'])
with open(creds_path, 'w', opener=lambda p, f: os.open(p, f, 0o600)) as handle:
    json.dump({'username': username, 'password': password, 'refresh_token': tokens['refresh_token']}, handle)
json.dump(result, open(out_path, 'w'), indent=1)
print(json.dumps(result, indent=1))
sys.exit(0 if result['complete'] and result['core']['hassio_loaded'] else 1)
