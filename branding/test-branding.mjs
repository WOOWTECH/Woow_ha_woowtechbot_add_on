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
  "branding/assets/src/render-icons.sh": "dba6021d80126bdf33ee8fb19bb8ed810f0cbe0beeed9eb893cf6b7e7b296a58",
};
// The bubble helmet icons (owner 2026-11-29), which all three editions ship: byte for byte the files of
// Woow_podman_woowtechbot brand-blue-icons-20261201 image/rootfs/opt/woowtechbot-podman/brand/, drawn by its image/brand/make-icons.mjs.
// Since rc.27 the helmet stands alone on a transparent background (owner: "favicon圖例都要去用去背的"); the iPhone
// icon keeps its white square, because iOS fills transparent pixels with black. The SVG sources are the same
// drawings: the transparent icon (the same file as app-icon.svg) and the full-bleed white square.
const HELMET_ICON_FILES = {
  "icon.png": "64cca20e214e34f1405be66995501506ae2864fb279fb285d66be4b8b099d31b",
  "logo.png": "792ddd2eac191d518686cee4af78ae5fba2da98ad89d159f39d03be6430b4610",
  "branding/assets/app-icon.svg": "4a991ddc765b7965f9a8ce2b5fd4ccaaf72af25e431a9fa1a20e0437d66d0d60",
  "branding/assets/app-icon-192.png": "d9fbee8920207bb7785c687f420206e6d16f07d71cf8f0c583c336a2f51eb7a3",
  "branding/assets/app-icon-512.png": "b72b2084d7653dff9b74d643fcbe6653cee2d986f7fe2c93abb01ee507da8e0e",
  "branding/assets/apple-touch-icon.png": "20bc2578d17d24a762ac8e02999a4d53da4f3da8dc291a1a2605232927ca0a3b",
  "branding/assets/woowtechbot-icon.svg": "4a991ddc765b7965f9a8ce2b5fd4ccaaf72af25e431a9fa1a20e0437d66d0d60",
  "branding/assets/src/tile-square.svg": "968ea0f71d020cc3c97928349018f3d2f268d3981d3d96813a84745428f85e2a",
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

test("the icons are the shared bubble helmet ones, byte for byte", async () => {
  for (const [file, digest] of Object.entries(HELMET_ICON_FILES)) assert.equal(sha256(await readFile(resolve(root, file))), digest, file);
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
