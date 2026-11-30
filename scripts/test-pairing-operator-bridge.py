import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("bridge", Path(__file__).with_name("pairing-operator-bridge.py"))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class IsolationTests(unittest.TestCase):
    def test_candidate_guard(self):
        config = {"container": "wtb-ipad-operator-fixture", "imageId": "sha256:fixture",
                  "actionMountSource": "/isolated/operator.cjs"}
        info = {"Image": "sha256:fixture", "State": {"Running": True},
                "Config": {"Labels": {"io.woowtech.validation-candidate": "native-push-audio-pairing-audit"}},
                "HostConfig": {"Tmpfs": {"/data": "rw"}, "NetworkMode": "none", "PortBindings": {}},
                "Mounts": [{"Type": "bind", "Source": "/isolated/operator.cjs", "Destination": "/operator-action.cjs", "RW": False}]}
        bridge.validate_container(info, config)
        for description, mutate in [
            ("production name", lambda i, c: c.update(container="app_local_woowtechbot")),
            ("image replaced", lambda i, c: i.update(Image="sha256:other")),
            ("persistent data", lambda i, c: i["HostConfig"].update(Tmpfs={})),
            ("owner port exposed", lambda i, c: i["HostConfig"].update(PortBindings={"8799/tcp": []})),
            ("public bind", lambda i, c: i["HostConfig"].update(PortBindings={"8080/tcp": [{"HostIp": "0.0.0.0", "HostPort": "18740"}]})),
            ("unrelated mounted data", lambda i, c: i["Mounts"].append({"Type": "bind", "Destination": "/other", "Source": "/data", "RW": True})),
            ("privileged", lambda i, c: i["HostConfig"].update(Privileged=True)),
            ("host network", lambda i, c: i["HostConfig"].update(NetworkMode="host")),
        ]:
            with self.subTest(description=description):
                altered, cfg = copy.deepcopy(info), copy.deepcopy(config)
                mutate(altered, cfg)
                with self.assertRaises(ValueError):
                    bridge.validate_container(altered, cfg)


if __name__ == "__main__":
    unittest.main()
