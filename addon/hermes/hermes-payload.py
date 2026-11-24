"""Stage the official Hermes Agent install for the woowtechbot image.

Run with the image's own bundled Python inside the pinned nousresearch/hermes-agent stage:
  python3 -I hermes-payload.py /opt/hermes /opt/hermes-payload

The copy keeps the official build (source, relocatable venv, tool store) except the optional browser
package: woowtechbot ships its own Chrome and browser tools. facts.json is rewritten to match, as an
install made with --skip-browser records it. The venv's interpreter link, which points at the
official image's /usr/local/bin/python3, is pointed at the store's bundled Python instead.
Hermes otherwise borrows and refreshes the Codex CLI and Claude Code logins it finds in the same HOME;
their refresh tokens are single-use, so that signs those engines out. Here all three share one HOME, so
borrowing is off unless a person sets auth.adopt_external_logins: true.
Fails unless the source is the reviewed release.
"""
import json
import os
import shutil
import sys

RELEASE = {"baseVersion": "0.22.5", "commit": "bf0203a794a07aac3ff764972ab9087baa4e4f4e"}
INSTALL = "/opt/hermes"  # where the woowtechbot image places the payload
OWN_LOGINS_ONLY = {
    "hermes_cli/config_defaults.py": [
        ('        "adopt_external_logins": True,\n', '        "adopt_external_logins": False,\n')],
    "agent/credential_sources.py": [
        ("    except Exception:\n        return True\n    enabled = ", "    except Exception:\n        return False\n    enabled = "),
        ('enabled = not isinstance(auth_cfg, dict) or bool(auth_cfg.get("adopt_external_logins", True))',
         'enabled = isinstance(auth_cfg, dict) and bool(auth_cfg.get("adopt_external_logins", False))')],
}

src, dest = sys.argv[1], sys.argv[2]
stamp = json.load(open(os.path.join(src, "install-stamp.json")))
if any(stamp.get(key) != value for key, value in RELEASE.items()) or stamp.get("dirty") is not False:
    sys.exit(f"unexpected Hermes install stamp: {stamp}")

facts = json.load(open(os.path.join(src, "tools", "facts.json")))
browser = facts["packages"].pop("chromium")
python = facts["packages"]["python"]["entry"]
skipped = os.path.join(src, "tools", browser["entry"])
if not os.path.isdir(skipped) or not os.path.isdir(os.path.join(src, "tools", python)):
    sys.exit("unexpected Hermes tool store layout")

shutil.copytree(src, dest, symlinks=True,
                ignore=lambda directory, names: [n for n in names if os.path.join(directory, n) == skipped])
with open(os.path.join(dest, "tools", "facts.json"), "w") as fh:
    json.dump(facts, fh, indent=2, sort_keys=True)
    fh.write("\n")

for name, edits in OWN_LOGINS_ONLY.items():
    path = os.path.join(dest, name)
    text = open(path).read()
    for old, new in edits:
        if text.count(old) != 1:
            sys.exit(f"unexpected {name}: {old.strip()!r}")
        text = text.replace(old, new)
    open(path, "w").write(text)

interpreter = os.path.join(INSTALL, "tools", python, "bin", "python3.14")
link = os.path.join(dest, ".venv", "bin", "python")
os.symlink(interpreter, link + ".woowtechbot")
os.replace(link + ".woowtechbot", link)
config = os.path.join(dest, ".venv", "pyvenv.cfg")
lines = open(config).read().splitlines()
if sum(line.startswith("home = ") for line in lines) != 1:
    sys.exit("unexpected pyvenv.cfg")
lines = [f"home = {os.path.dirname(interpreter)}" if line.startswith("home = ") else line for line in lines]
open(config, "w").write("\n".join(lines) + "\n")
print(f"Hermes {stamp['baseVersion']} ({stamp['commit'][:8]}) staged without {browser['entry']}")
