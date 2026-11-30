#!/usr/bin/env python3
"""Restricted SSH forced-command bridge. stdout is private IPC, never a log.

The owning HA process writes the private configuration. A remote caller may
neither select a container nor enable the physical-device readiness gate.
"""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import sys
import time


def validate_container(info, config):
    if not re.fullmatch(r"wtb-ipad-operator-[a-z0-9-]+", config["container"]):
        raise ValueError("not_a_candidate")
    if info["Image"] != config["imageId"] or not info["State"]["Running"]:
        raise ValueError("candidate_changed")
    if info["Config"]["Labels"].get("io.woowtech.validation-candidate") != "native-push-audio-pairing-audit":
        raise ValueError("not_a_candidate")
    host = info["HostConfig"]
    if "/data" not in host.get("Tmpfs", {}):
        raise ValueError("persistent_data_not_allowed")
    if host.get("Privileged") or host.get("PidMode") == "host" or host.get("NetworkMode") not in ["none", "bridge"]:
        raise ValueError("candidate_not_isolated")
    if host.get("PortBindings") not in [None, {}, {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18740"}]}]:
        raise ValueError("unexpected_exposure")
    for mount in info["Mounts"]:
        if mount["Type"] == "tmpfs" and mount["Destination"] == "/data":
            continue
        if (mount["Type"] != "bind" or mount["RW"] or mount["Destination"] != "/operator-action.cjs"
                or mount["Source"] != config["actionMountSource"]):
            raise ValueError("unexpected_mount")


def main():
    def timeout(*_):
        raise TimeoutError("operator_deadline")
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(28)
    if os.environ.get("SSH_ORIGINAL_COMMAND", "pairing-operator") != "pairing-operator":
        raise ValueError("fixed_command_only")
    config_path = Path(sys.argv[1])
    if config_path.stat().st_mode & 0o077:
        raise ValueError("private_config_required")
    config = json.loads(config_path.read_text())
    now = time.time()
    if not config["createdAt"] <= now < config["expiresAt"] <= config["createdAt"] + 1800:
        raise ValueError("window_expired")
    raw = sys.stdin.buffer.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError("oversized_input")
    data = json.loads(raw)
    command = data.get("command")
    if command == "get-console":
        source = Path(__file__).with_name("pairing-operator-console.cjs").read_text()
        return {"consoleSource": source}
    if command not in ["probe", "start-cancel", "start-confirm", "check-cancel", "check-confirm", "stop"]:
        raise ValueError("invalid_command")
    if command not in ["probe", "stop"] and config.get("deviceReady") is not True:
        return {"evidence": {"ok": False, "reason": "device_window_not_ready"}}
    with open(str(config_path) + ".lock", "a") as lock:
        os.chmod(lock.name, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        spec = importlib.util.spec_from_file_location("ha_control", config["haControlModule"])
        ha = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ha)
        name = config["container"]
        if not re.fullmatch(r"wtb-ipad-operator-[a-z0-9-]+", name):
            raise ValueError("not_a_candidate")
        info = json.loads(ha.remote("docker inspect " + name, timeout=12))[0]
        validate_container(info, config)
        result = json.loads(ha.remote("docker exec -i -u 0 " + name + " node /operator-action.cjs",
                                     payload=json.dumps(data).encode(), timeout=18))
        return result


if __name__ == "__main__":
    try:
        print(json.dumps(main(), separators=(",", ":")))
    except Exception:
        # Never print input, SSH stderr, a traceback, or backend exception text.
        print('{"evidence":{"ok":false,"reason":"operator_bridge_unavailable"}}')
        sys.exit(1)
