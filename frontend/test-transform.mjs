import assert from "node:assert/strict";
import { mkdtemp, readFile, cp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createHash } from "node:crypto";

const source = resolve(process.env.OMB_TEST_SOURCE ?? "../build-context");

test("transformation is pinned, applies once, and emits relative build assets", async () => {
  const temp = await mkdtemp(resolve(import.meta.dirname, ".transform-test-"));
  try {
    await cp(source, temp, { recursive: true, filter: (path) => !path.includes("node_modules") && !path.includes(".git") });
    const first = spawnSync(process.execPath, [resolve(import.meta.dirname, "transform.mjs"), temp], { encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    assert.match(await readFile(resolve(temp, "vite.config.ts"), "utf8"), /base: "\.\/"/);
    const html = await readFile(resolve(temp, "index.html"), "utf8");
    assert.match(html, /base\.href = ingress \? `\$\{ingress\}\/` : "\/"/);
    assert.match(html, /href="\.\/app-icon\.svg"/);
    assert.match(html, /src="\.\/src\/main\.tsx"/);
    const manifest = await readFile(resolve(temp, "public/manifest.webmanifest"), "utf8");
    assert.match(manifest, /"start_url": "\."/);
    assert.equal([...manifest.matchAll(/"src": "\.\//g)].length, 2);
    const main = await readFile(resolve(temp, "src/main.tsx"), "utf8");
    assert.match(main, /PAGES_WITHOUT_THE_APP\.has\(routePath\(\)\)/);
    assert.match(main, /routePath\(\) === "\/pair"/);
    const pair = await readFile(resolve(temp, "src/pair/PairPage.tsx"), "utf8");
    assert.equal([...pair.matchAll(/location\.replace\(appRoute\(pairedDestination/g)].length, 3);
    assert.match(await readFile(resolve(temp, "src/components/remote-desktop-panel.tsx"), "utf8"), /appPath\(raw\)/);
    assert.match(await readFile(resolve(temp, "src/components/WorkspaceBackupSettings.tsx"), "utf8"), /link\.href = String\(appUrl\(url\)\)/);
    assert.match(await readFile(resolve(temp, "src/components/browser/StreamSurface.tsx"), "utf8"), /anchor\.href = String\(appUrl\(download\.url\)\)/);
    assert.match(await readFile(resolve(temp, "src/lib/theme/runtime.ts"), "utf8"), /applyThemeCss\(ingressCss/);
    assert.match(await readFile(resolve(temp, "src/lib/ingress-runtime.ts"), "utf8"), /hassio_ingress/);
    for (const file of ["src/components/settings/SettingsNav.tsx", "src/components/AboutDialog.tsx"]) {
      assert.match(await readFile(resolve(temp, file), "utf8"), /src=\{appPath\("\/app-icon\.svg"\)\}/);
    }
    assert.match(await readFile(resolve(temp, "src/lib/brand.ts"), "utf8"), /touch\.href = String\(appUrl\(favicon\)\)/);
    const versionScript = resolve(import.meta.dirname, "version-brand-assets.mjs");
    const versioned = spawnSync(process.execPath, [versionScript, temp], { encoding: "utf8" });
    assert.equal(versioned.status, 0, versioned.stderr);
    const digest = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 12);
    const iconHashes = {};
    for (const icon of ["app-icon.svg", "apple-touch-icon.png", "app-icon-192.png", "app-icon-512.png"]) {
      iconHashes[icon] = digest(await readFile(resolve(import.meta.dirname, "../branding/assets", icon)));
    }
    const manifestText = await readFile(resolve(temp, "public/manifest.webmanifest"), "utf8");
    const parsed = JSON.parse(manifestText);
    assert.equal(parsed.start_url, ".");
    assert.equal(parsed.scope, ".");
    for (const icon of parsed.icons) {
      const name = icon.src.slice(2).split("?")[0];
      assert.equal(icon.src, `./${name}?v=${iconHashes[name]}`);
    }
    const versionedHtml = await readFile(resolve(temp, "index.html"), "utf8");
    for (const name of ["app-icon.svg", "apple-touch-icon.png"]) assert(versionedHtml.includes(`href="./${name}?v=${iconHashes[name]}"`));
    assert(versionedHtml.includes(`href="./manifest.webmanifest?v=${digest(manifestText)}"`));
    for (const file of ["src/components/AboutDialog.tsx", "src/components/settings/SettingsNav.tsx"]) {
      assert((await readFile(resolve(temp, file), "utf8")).includes(`appPath("/app-icon.svg?v=${iconHashes["app-icon.svg"]}")`));
    }
    const repeat = spawnSync(process.execPath, [versionScript, temp], { encoding: "utf8" });
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.equal(await readFile(resolve(temp, "index.html"), "utf8"), versionedHtml);
    assert.equal(await readFile(resolve(temp, "public/manifest.webmanifest"), "utf8"), manifestText);
    const second = spawnSync(process.execPath, [resolve(import.meta.dirname, "transform.mjs"), temp], { encoding: "utf8" });
    assert.notEqual(second.status, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
