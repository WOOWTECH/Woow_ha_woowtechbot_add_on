#!/usr/bin/env python3
"""Test branch only: fallback that enables SSH on a disposable HAOS VM from its serial console.

The HAOS console runs the `ha` CLI; `login` opens a root shell, where the test's public key is written to
/root/.ssh/authorized_keys and dropbear is started. Usage: serial-login.py SERIAL_SOCKET PUBLIC_KEY_FILE
"""
import socket
import sys
import time

sock_path, key_file = sys.argv[1], sys.argv[2]
key = open(key_file, encoding='ascii').read().strip()
assert key.startswith('ssh-ed25519 ') and '\n' not in key and "'" not in key
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
s.settimeout(1)
seen = b''


def read(seconds):
    global seen
    end = time.time() + seconds
    while time.time() < end:
        try:
            data = s.recv(65536)
        except socket.timeout:
            continue
        if not data:
            break
        seen = (seen + data)[-20000:]


def send(text, wait=3):
    s.sendall(text.encode())
    read(wait)


send('\r', 5)
tail = seen[-600:].decode(errors='replace')
print('console before:', tail[-300:].replace('\r', ''))
if 'ha >' in tail or 'ha>' in tail:
    send('login\r', 5)
elif 'login:' in tail:
    send('root\r', 5)
send('\r', 2)
send(f"mkdir -p /root/.ssh && printf '%s\\n' '{key}' > /root/.ssh/authorized_keys && chmod 700 /root/.ssh && "
     "chmod 600 /root/.ssh/authorized_keys && systemctl start dropbear && echo SSH-FALLBACK-DONE\r", 10)
out = seen.decode(errors='replace')
print('console after:', out[-500:].replace('\r', ''))
sys.exit(0 if 'SSH-FALLBACK-DONE' in out.split('echo SSH-FALLBACK-DONE')[-1] else 1)
