// The PaaS woowtechbot branding as this add-on applies it: patches/0006-brand-code.patch on the pinned source, then
// branding/rebrand.sh (language catalogs, code copies of renamed strings, icons). Run: node --test branding/test-branding.mjs
// with OMB_TEST_SOURCE set to the unmodified pinned source (scripts/check.sh does this).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const source = resolve(process.env.OMB_TEST_SOURCE ?? "../build-context");

// Byte for byte the files of paas-odoo-ci c57af2c woowtechbot/ (the PaaS production image 20261123.0428). Change them
// there first, then copy them here with their new digests.
const PAAS_FILES = {
  "patches/0006-brand-code.patch": "d7e5ec8ecc63c77a67e9e97542f774959ca95701ebd7466bacc610f93c1e53f7",
  "branding/rebrand.sh": "7b41f3fc9d79c19fc7d7e193684a06b67f9e02322e566b72cb3b0f98a635c61b",
  "branding/rebrand/rebrand.mjs": "d1167f4574227558efe90d33cb8cdf460b3c13a353c1be9dbfd75f8e621a017e",
  "branding/assets/app-icon.svg": "d9f7d603282c81a3a6645cbffdd4427ac1c5613d71fe1b994c6bb79689ab5f39",
  "branding/assets/app-icon-192.png": "18e0662796488c75f37a1f9962886d422f001d0abe1271ddc23042eeca259ca1",
  "branding/assets/app-icon-512.png": "5f13e4046b1014d25c5689da4a47cacba3bf7ef5223df08d237985315cb69c6e",
  "branding/assets/apple-touch-icon.png": "217fe540639eabae893ba14d284d913f2bd31b76a545d1d1612ef56ef3f8e1ac",
  "branding/assets/woowtechbot-icon.svg": "d9f7d603282c81a3a6645cbffdd4427ac1c5613d71fe1b994c6bb79689ab5f39",
  "branding/assets/src/render-icons.sh": "dba6021d80126bdf33ee8fb19bb8ed810f0cbe0beeed9eb893cf6b7e7b296a58",
  "branding/assets/src/tile-square.svg": "8eee8509f2c3461ce55254810ddd7941087b4ae3dd245654bf831f93a09a0094",
};
const ICONS = ["app-icon.svg", "app-icon-192.png", "app-icon-512.png", "apple-touch-icon.png"];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function treeDigest(dir) {
  const digests = {};
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else digests[relative(dir, child)] = sha256(await readFile(child));
    }
  }
  await walk(dir);
  return digests;
}

test("the branding files are PaaS's, byte for byte", async () => {
  for (const [file, digest] of Object.entries(PAAS_FILES)) assert.equal(sha256(await readFile(resolve(root, file))), digest, file);
});

test("0006 and rebrand.sh rename the product, keep the MausBot phone app's name and swap the icons, once", async () => {
  const temp = await mkdtemp(join(tmpdir(), "woowtechbot-branding-"));
  try {
    // Screenshots under docs/ are large and neither step reads them.
    await cp(source, temp, { recursive: true, filter: (path) => {
      const parts = relative(source, path).split(sep);
      return parts[0] !== "docs" && !parts.includes("node_modules") && !parts.includes(".git");
    } });
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() };
    for (const args of [["apply", "--check"], ["apply"]]) {
      const applied = spawnSync("git", [...args, resolve(root, "patches/0006-brand-code.patch")], { cwd: temp, env, encoding: "utf8" });
      assert.equal(applied.status, 0, applied.stderr);
    }
    const first = spawnSync("sh", [resolve(root, "branding/rebrand.sh"), temp], { encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr + first.stdout);
    assert.match(first.stdout, /icons copied: app-icon\.svg, app-icon-192\.png, app-icon-512\.png, apple-touch-icon\.png/);

    for (const icon of ICONS) assert.deepEqual(await readFile(resolve(temp, "public", icon)), await readFile(resolve(root, "branding/assets", icon)), icon);
    assert.match(await readFile(resolve(temp, "src/lib/brand.ts"), "utf8"), /export const PRODUCT_NAME = "woowtechbot";/);
    assert.match(await readFile(resolve(temp, "packages/phone-protocol/src/default-bot.ts"), "utf8"), /export const DEFAULT_BOT_NAME = "woowtechbot";/);
    const manifest = JSON.parse(await readFile(resolve(temp, "public/manifest.webmanifest"), "utf8"));
    assert.equal(manifest.name, "woowtechbot");
    assert.equal(manifest.short_name, "woowtechbot");
    const en = JSON.parse(await readFile(resolve(temp, "src/locales/en.json"), "utf8"));
    const zhTw = JSON.parse(await readFile(resolve(temp, "src/locales/zh-tw.json"), "utf8"));
    assert.equal(en["native.connect.notMausBot"], "That address answers, but it isn't a woowtechbot server.");
    assert.equal(zhTw["native.connect.notMausBot"], "這個位址有回應，但它不是 woowtechbot 伺服器。");
    // The phone app people download is still called MausBot.
    assert.equal(en["phone.pair.installLine"], "On your phone, install MausBot from the {appStore}, or download it for {android}.");
    assert.equal(zhTw["phone.pair.installLine"], "在手機上從 {appStore} 安裝 MausBot，或下載 {android} 版。");

    const before = await treeDigest(temp);
    const second = spawnSync("sh", [resolve(root, "branding/rebrand.sh"), temp], { encoding: "utf8" });
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.deepEqual(await treeDigest(temp), before, "a second rebrand must change nothing");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
