"""Stage the official Hermes Agent install for the woowtechbot image.

Run with the image's own bundled Python inside the pinned nousresearch/hermes-agent stage:
  python3 -I hermes-payload.py /opt/hermes /opt/hermes-payload

The copy keeps the official build (source, relocatable venv, tool store) except the optional browser
package: woowtechbot ships its own Chrome and browser tools. facts.json is rewritten to match, as an
install made with --skip-browser records it. The venv's interpreter link, which points at the
official image's /usr/local/bin/python3, is pointed at the store's bundled Python instead.
Fails unless the source is the reviewed release.
"""
import json
import os
import shutil
import sys

RELEASE = {"baseVersion": "0.22.5", "commit": "bf0203a794a07aac3ff764972ab9087baa4e4f4e"}
INSTALL = "/opt/hermes"  # where the woowtechbot image places the payload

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
