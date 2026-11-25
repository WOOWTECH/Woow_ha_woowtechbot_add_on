#!/usr/bin/env node
// woowtechbot rebrand for an OpenMausBot source tree (v0.1.169). Run through ../rebrand.sh, after the numbered patches.
//
// What it does, in order:
//   1. Rewrites the product name in every language catalog (src/locales/*.json), key by key, by the rules below.
//   2. Re-records src/locales/source-hashes.json for English strings it changed, so a translation that was current stays
//      current (pnpm i18n:check would otherwise call every rebranded translation stale).
//   3. Rewrites code that holds an exact copy of a changed English string (chat notices, user errors, Electron copies,
//      and the tests that assert them), so the "catalog equals code" tests stay true.
//   4. Regenerates shared/settings-places.ts (needs node_modules: run after `pnpm install`).
//   5. Copies the woowtechbot icons from ../assets into public/.
// It is idempotent: a second run changes nothing. It never touches LICENSE, NOTICE or third_party/.
//
// Rules for a catalog value (the same key gets the same rule in every language):
//   KEEP_KEYS           unchanged: they name upstream's own things (MausBot Cloud, its accounts, its developers, its
//                       partners' offers, the enterprise Admin, a real "Documents/MausBot" folder, the phone app).
//   UPSTREAM_APP_KEYS   "{app}" becomes the literal "MausBot": these sentences name the MausBot PHONE APP that people
//                       download from the App Store / Google Play, or upstream's MausBot Relay, account or web address.
//                       Left as {app}, they would read "woowtechbot" (productName()) and send people looking for an app
//                       or service that does not exist.
//   everything else     "OpenMausBot" / "MausBot" / "OpenMaus" become "woowtechbot", except inside the protected
//                       phrases "MausBot Cloud" and "MausBot Relay" (upstream services).
//   harness note        "Maus" (used as a bot's name) becomes "woowtechbot" in computer.android.harnessNote only.
// Lower-case `openmausbot` (the CLI command and file names) is never changed: the command in the image keeps that name.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "woowtechbot";
const PHONE_APP = "MausBot";

/** Upstream's things, named as upstream names them. A key here is never changed, in any language. */
const KEEP_KEYS = new Set([
  // The MausBot phone app, by its store name.
  "remote.devices.retired", "native.connect.phoneLink", "phoneUpdate.title", "phoneUpdate.body", "phoneUpdate.bodyMany",
  // MausBot Relay (upstream's phone relay service).
  "phone.code.e2e.relay", "remote.e2e.connecting",
  // Upstream's MausBot accounts, Cloud plans and their survey; pages published through upstream's account.
  "cloudBuy.signIn.title", "cloudBuy.signIn.signupClosedNote", "template.signInToPublish", "servers.managed", "cloudCancel.expected",
  "pro.disclaimer",
  // The newsletter consent of upstream's desktop app (mirrored in electron/updates-consent.mjs and src/types/ogb.d.ts).
  "updatesConsent.title",
  // Upstream's enterprise product ("OpenMaus Admin").
  "organization.licenseExpired",
  // A real folder the desktop app creates: Documents/MausBot.
  "files.outputs.help",
  // "@devs" reports go to upstream's developers (the MausBot team); 03-devs-reports-off.patch adds server.reports.off.
  "composer.mention.devsDesc",
]);
const KEEP_PREFIXES = [
  "server.reports.",
  // Upstream's own promotions and partner offers.
  "productHunt.", "boatOffer.", "modelgoOffer.", "teamsNew.",
];

/** Sentences whose {app} is the MausBot phone app, MausBot Relay, or upstream's MausBot account or web address. */
const UPSTREAM_APP_KEYS = new Set([
  // Phone app.
  "phone.code.installAndScan", "phone.code.notCamera", "phone.code.typeIntro", "phone.code.typeThis", "phone.pair.forPhones",
  "phone.pair.installLine", "phone.pair.stepLine", "phone.pair.stepLineCloud", "phone.pair.rowLine", "pair.openInApp",
  "remote.serverPairing.subtitle", "remote.serverPairing.sameWifiOnly", "teamPhone.subtitle", "remote.devices.retiredShort",
  // MausBot Relay.
  "remote.notice.relay", "remote.diagnosis.step.relay", "remote.diagnosis.relay.needsAccount", "remote.diagnosis.relay.unavailable",
  "remote.diagnosis.relay.busy", "remote.diagnosis.relay.noAnswer", "remote.diagnosis.relay.unreachable", "remote.diagnosis.next.vpn",
  "remote.diagnosis.next.turnOn", "devices.route.relay", "devices.route.relayDetail", "devices.reach.relay",
  // Upstream's account, its free web address and its emails.
  "phone.pair.needsSignIn", "phone.pair.needsSignInLine", "remote.diagnosis.step.account", "remote.diagnosis.account.unreachable",
  "remote.diagnosis.account.busy", "devices.route.httpsDetail", "devices.route.httpsAccount", "devices.reach.https",
  "remote.notice.https", "settings.account.mausbot", "settings.account.signInTitle", "settings.account.signOut",
  "settings.scope.account", "settings.account.emails", "settings.account.getUpdates",
]);

/** Renamed sentences that mention a phone, a store, a relay, an account or a Cloud and were read and judged to be about
 * this product. A NEW key like that (an upstream release) is printed for a person to classify. */
const REVIEWED_RENAMES = new Set([
  "agentcard.notice", "server.connect.secretHandoff", "native.connect.notMausBot", "native.connect.desktopApp",
  "native.connect.desktopAppTailnet", "native.connect.tailnetSilent", "native.teamLink.otherDetail", "native.cloud.addSignIn",
  "native.cloud.otherAccount", "whatsNew.team.bodyInbox", "whatsNew.team.picture", "teamMove.staysOnMyCloud",
  "teamWelcome.noBots", "chat.settingsCard.elsewhere", "computer.android.harnessNote", "grokMove.connect.private",
  "native.home.ownCopyNotReady", "native.home.localNoAnswer", "native.home.localResumeFailed", "native.home.updateServer",
  "native.lend.own.detail", "native.lend.terminalDetail", "native.lendTray.whyUnreachable", "cloudSend.move.updatingNamed",
  "serverError.owner.personal", "serverError.share.ownBot", "routines.server.part.computerOff", "native.boot.sharedFolderAdvice",
  "server.connect.signInCard", "server.mcp.signIn.card", "server.notify.openToSignIn", "grokMove.connect.where",
  "serverError.install.versionGone",
]);

const PROTECTED = /(OpenMausBot|MausBot(?! Cloud| Relay)|OpenMaus(?!Bot))/g;

const keepKey = (key) => KEEP_KEYS.has(key) || KEEP_PREFIXES.some((prefix) => key.startsWith(prefix));

function rebrandValue(key, value) {
  if (keepKey(key)) return value;
  if (UPSTREAM_APP_KEYS.has(key)) return value.replaceAll("{app}", PHONE_APP);
  let next = value.replace(PROTECTED, NAME);
  if (key === "computer.android.harnessNote") next = next.replace(/\bMaus\b/g, NAME);
  return next;
}

const sha256 = (text) => createHash("sha256").update(String(text)).digest("hex");

/** Parses a JSON file and proves that JSON.stringify(…, null, 2) writes it back byte for byte. */
function readJson(path) {
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  const trailing = raw.endsWith("\n") ? "\n" : "";
  if (JSON.stringify(data, null, 2) + trailing !== raw) throw new Error(`${path} is not in JSON.stringify(value, null, 2) form; refusing to rewrite it`);
  return { data, write: (value) => writeFileSync(path, JSON.stringify(value, null, 2) + trailing) };
}

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "dist-server" || name === "resources" || name === "vendor") continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) yield* sourceFiles(path);
    else if (/\.(?:ts|tsx|mts|mjs|cjs|js)$/.test(name)) yield path;
  }
}

function main() {
  const root = process.argv[2];
  if (!root) throw new Error("usage: rebrand.mjs <OpenMausBot source root>");
  const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (pkg.name !== "openmausbot") throw new Error(`${root} is not an OpenMausBot source tree (package.json name is ${pkg.name})`);
  const localesDir = join(root, "src", "locales");

  // 1. English first: it decides which strings changed.
  const en = readJson(join(localesDir, "en.json"));
  const changed = new Map();
  const enNext = {};
  for (const [key, value] of Object.entries(en.data)) {
    const next = rebrandValue(key, value);
    enNext[key] = next;
    if (next !== value) changed.set(key, { from: value, to: next });
  }
  en.write(enNext);

  let translated = 0;
  const codes = [];
  for (const file of readdirSync(localesDir).filter((name) => name.endsWith(".json") && name !== "en.json" && name !== "source-hashes.json").sort()) {
    const catalog = readJson(join(localesDir, file));
    const next = {};
    for (const [key, value] of Object.entries(catalog.data)) {
      next[key] = rebrandValue(key, value);
      if (next[key] !== value) translated += 1;
    }
    catalog.write(next);
    codes.push(file.slice(0, -".json".length));
  }

  // 2. A translation recorded against the old English is current against the new English: same words, new name.
  const hashes = readJson(join(localesDir, "source-hashes.json"));
  let reblessed = 0;
  for (const recorded of Object.values(hashes.data.locales ?? {})) {
    for (const [key, { from, to }] of changed) {
      if (recorded[key] === sha256(from)) {
        recorded[key] = sha256(to);
        reblessed += 1;
      }
    }
  }
  hashes.write(hashes.data);

  // 3. Exact copies of a changed English string in code and tests.
  const pairs = [...changed.values()].map(({ from, to }) => [JSON.stringify(from), JSON.stringify(to)]);
  const synced = new Map();
  for (const top of ["server", "shared", "src", "electron", "packages/phone-protocol/src", "scripts"]) {
    const dir = join(root, top);
    if (!existsSync(dir)) continue;
    for (const path of sourceFiles(dir)) {
      const text = readFileSync(path, "utf8");
      let next = text;
      for (const [from, to] of pairs) if (next.includes(from)) next = next.replaceAll(from, to);
      if (next !== text) {
        writeFileSync(path, next);
        synced.set(relative(root, path), pairs.filter(([from]) => text.includes(from)).length);
      }
    }
  }

  // 4. The Settings places bots cite are generated from the English catalog.
  let regenerated = "skipped (no node_modules: run rebrand.sh again after pnpm install)";
  if (existsSync(join(root, "node_modules", "lucide-react"))) {
    execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/gen-settings-places.ts"], { cwd: root, stdio: "inherit" });
    regenerated = "regenerated";
  }

  // 5. Icons.
  const icons = ["app-icon.svg", "app-icon-192.png", "app-icon-512.png", "apple-touch-icon.png"];
  for (const icon of icons) copyFileSync(join(assets, icon), join(root, "public", icon));

  // Report, and what a person should look at after an upstream release.
  const review = [...changed.keys()].filter((key) => !REVIEWED_RENAMES.has(key) && !keepKey(key) && !UPSTREAM_APP_KEYS.has(key)
    && /phone|iphone|android|app store|google play|relay|account|sign in to|download/i.test(en.data[key]));
  const unreachedUpstream = [...UPSTREAM_APP_KEYS].filter((key) => !Object.hasOwn(en.data, key));
  const left = Object.entries(enNext).filter(([key, value]) => /MausBot|OpenMaus/.test(value) && !keepKey(key) && !UPSTREAM_APP_KEYS.has(key)
    && value.replace(/MausBot (?:Cloud|Relay)/g, "").match(/MausBot|OpenMaus/));
  console.log(`rebrand: ${changed.size} English strings changed, ${translated} translated strings changed in ${codes.length} languages, `
    + `${reblessed} source hashes re-recorded`);
  console.log(`rebrand: code copies synced in ${synced.size} files${synced.size ? `: ${[...synced.keys()].join(", ")}` : ""}`);
  console.log(`rebrand: shared/settings-places.ts ${regenerated}; icons copied: ${icons.join(", ")}`);
  if (unreachedUpstream.length) console.log(`rebrand: NOTE keys in UPSTREAM_APP_KEYS that this version no longer has: ${unreachedUpstream.join(", ")}`);
  if (review.length) console.log(`rebrand: REVIEW renamed strings that mention a phone, relay, account or download (add each to KEEP_KEYS, UPSTREAM_APP_KEYS or REVIEWED_RENAMES):\n  ${review.map((key) => `${key}: ${en.data[key]}`).join("\n  ")}`);
  if (left.length) {
    console.error(`rebrand: unexpected brand names left in English: ${left.map(([key]) => key).join(", ")}`);
    process.exitCode = 1;
  }
}

main();
