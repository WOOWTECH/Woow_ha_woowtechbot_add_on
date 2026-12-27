#!/usr/bin/env python3
"""Test branch only: forwards 127.0.0.1:5000 on the HAOS host to the runner's one-off registry (10.0.2.2:5000 through
QEMU user networking), so the HAOS Docker daemon can pull the candidate from a loopback registry, which Docker
allows over plain HTTP. `python3 registry-forward.py check` prints the registry catalog through the forward."""
import asyncio
import sys
import urllib.request

if sys.argv[1:] == ['check']:
    print(urllib.request.urlopen('http://127.0.0.1:5000/v2/_catalog', timeout=10).read().decode())
    sys.exit(0)


async def pipe(reader, writer):
    try:
        while data := await reader.read(262144):
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        writer.close()


async def handle(reader, writer):
    try:
        up_reader, up_writer = await asyncio.open_connection('10.0.2.2', 5000)
    except Exception:
        writer.close()
        return
    await asyncio.gather(pipe(reader, up_writer), pipe(up_reader, writer))


async def main():
    server = await asyncio.start_server(handle, '127.0.0.1', 5000)
    async with server:
        await server.serve_forever()

asyncio.run(main())
