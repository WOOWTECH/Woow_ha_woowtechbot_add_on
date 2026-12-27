#!/usr/bin/env python3
"""Test branch only: one Supervisor REST API call, run inside the hassio_supervisor container of a disposable HAOS VM.

Usage: python3 sup.py METHOD PATH < json-body-or-empty. The token (env T) is the CLI container's own Supervisor token;
it is never printed. Prints the response body; exits 1 on an HTTP error.
"""
import os
import sys
import urllib.error
import urllib.request

method, path = sys.argv[1].upper(), sys.argv[2]
data = sys.stdin.read().strip()
headers = {'Authorization': 'Bearer ' + os.environ['T'],
           'Accept': 'text/plain' if '/logs' in path else 'application/json'}
if data:
    headers['Content-Type'] = 'application/json'
request = urllib.request.Request('http://127.0.0.1:80' + path, method=method, headers=headers,
                                 data=data.encode() if data else (b'' if method == 'POST' else None))
try:
    with urllib.request.urlopen(request, timeout=float(os.environ.get('TIMEOUT', '2400'))) as response:
        sys.stdout.write(response.read().decode(errors='replace'))
except urllib.error.HTTPError as error:
    sys.stdout.write(error.read().decode(errors='replace'))
    sys.exit(1)
