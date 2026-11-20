import assert from "node:assert/strict";
import { mkdtemp, readFile, cp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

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
    const second = spawnSync(process.execPath, [resolve(import.meta.dirname, "transform.mjs"), temp], { encoding: "utf8" });
    assert.notEqual(second.status, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
