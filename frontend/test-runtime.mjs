import assert from "node:assert/strict";
import test from "node:test";

const calls = { fetch: [], ws: [], event: [], attrs: [] };
globalThis.location = { pathname: "/api/hassio_ingress/Token_123/pair/continue", origin: "https://ha.example", protocol: "https:", host: "ha.example" };
globalThis.fetch = async (input) => { calls.fetch.push(input); return new Response("{}"); };
globalThis.Element = class { setAttribute(name, value) { calls.attrs.push([String(name), String(value)]); } };
globalThis.EventSource = class { constructor(url) { calls.event.push(String(url)); } };
globalThis.WebSocket = class { static OPEN = 1; constructor(url) { calls.ws.push(String(url)); } };

const runtime = await import("./runtime/ingress-runtime.ts");
const prefix = "/api/hassio_ingress/Token_123";

test("SPA route parsing and generation preserve nested paths", () => {
  assert.equal(runtime.routePath(), "/pair/continue");
  assert.equal(runtime.appRoute("/pair/continue"), `${prefix}/pair/continue`);
  assert.equal(runtime.appRoute("/desktop-viewer"), `${prefix}/desktop-viewer`);
});

test("root-relative image href and server viewer URLs are scoped", () => {
  const element = new Element();
  element.setAttribute("src", "/api/files/image.png");
  element.setAttribute("href", "/vps-viewer/session-1");
  element.setAttribute("href", "/novnc-NOTICE.txt");
  element.setAttribute("href", "https://outside.example/x");
  assert.deepEqual(calls.attrs, [
    ["src", `${prefix}/api/files/image.png`],
    ["href", `${prefix}/vps-viewer/session-1`],
    ["href", `${prefix}/novnc-NOTICE.txt`],
    ["href", "https://outside.example/x"],
  ]);
});

test("direct-property call sites can scope root and absolute same-origin URLs", () => {
  assert.equal(runtime.appUrl("/api/workspace-backup/download/backup-1"), `${prefix}/api/workspace-backup/download/backup-1`);
  assert.equal(
    runtime.appUrl("https://ha.example/api/bots/scout/browser/download/download-1"),
    `https://ha.example${prefix}/api/bots/scout/browser/download/download-1`,
  );
  assert.equal(
    runtime.appUrl("https://downloads.example/api/bots/scout/browser/download/download-1"),
    "https://downloads.example/api/bots/scout/browser/download/download-1",
  );
});

test("DOM URL attributes preserve native coercion for non-string values", () => {
  const element = new Element();
  element.setAttribute("src", null);
  element.setAttribute("href", 42);
  assert.deepEqual(calls.attrs.slice(-2), [["src", "null"], ["href", "42"]]);
});

test("versioned icons stay inside Ingress with query and fragment intact", () => {
  for (const file of ["app-icon.svg", "app-icon-192.png", "app-icon-512.png", "apple-touch-icon.png", "manifest.webmanifest"]) {
    const path = `/${file}?v=d9f7d603282c#icon`;
    assert.equal(runtime.appPath(path), prefix + path);
    assert.equal(String(runtime.appUrl(new URL(path, location.origin))), location.origin + prefix + path);
    assert.equal(runtime.appPath(prefix + path), prefix + path);
    const element = new Element(); element.setAttribute("src", path);
    assert.deepEqual(calls.attrs.at(-1), ["src", prefix + path]);
  }
  assert.equal(runtime.appPath("/app-icon.svg/foreign"), "/app-icon.svg/foreign");
  assert.equal(runtime.appPath("/app-icon.svg.evil?v=x"), "/app-icon.svg.evil?v=x");
  assert.equal(runtime.appUrl("https://outside.example/app-icon.svg?v=x"), "https://outside.example/app-icon.svg?v=x");
});

test("theme CSS root URLs are scoped without touching external or data URLs", () => {
  assert.equal(
    runtime.ingressCss('a{background:url("/api/theme-assets/x.png")}b{src:url(https://cdn.example/x)}c{src:url(data:image/png;base64,x)}'),
    `a{background:url("${prefix}/api/theme-assets/x.png")}b{src:url(https://cdn.example/x)}c{src:url(data:image/png;base64,x)}`,
  );
});

test("fetch rewrites string, URL, and Request inputs but not external requests", async () => {
  await fetch("/api/config");
  await fetch(new URL("https://ha.example/api/bots"));
  await fetch(new Request("https://ha.example/api/upload", { method: "POST", body: "x" }));
  await fetch("https://ha.example/api/absolute-string");
  await fetch(`https://ha.example${prefix}/api/already-scoped`);
  await fetch("https://outside.example/api/config");
  assert.equal(calls.fetch[0], `${prefix}/api/config`);
  assert.equal(String(calls.fetch[1]), `https://ha.example${prefix}/api/bots`);
  assert.equal(calls.fetch[2].url, `https://ha.example${prefix}/api/upload`);
  assert.equal(calls.fetch[2].method, "POST");
  assert.equal(calls.fetch[3], `https://ha.example${prefix}/api/absolute-string`);
  assert.equal(calls.fetch[4], `https://ha.example${prefix}/api/already-scoped`);
  assert.equal(calls.fetch[5], "https://outside.example/api/config");
});

test("SSE and root-relative or full same-origin WebSockets use the prefix", () => {
  new EventSource("/api/bots/a/browser/live");
  new EventSource("https://ha.example/api/bots/a/browser/live?absolute=1");
  new WebSocket("/api/usb-phones/1/stream");
  new WebSocket("wss://ha.example/api/bots/a/browser/stream?ticket=x");
  new WebSocket("wss://outside.example/api/bots/a/browser/stream");
  assert.deepEqual(calls.event, [
    `${prefix}/api/bots/a/browser/live`,
    `https://ha.example${prefix}/api/bots/a/browser/live?absolute=1`,
  ]);
  assert.deepEqual(calls.ws, [
    `wss://ha.example${prefix}/api/usb-phones/1/stream`,
    `wss://ha.example${prefix}/api/bots/a/browser/stream?ticket=x`,
    "wss://outside.example/api/bots/a/browser/stream",
  ]);
});

test("direct mode helpers are identity operations", () => {
  location.pathname = "/pair/continue";
  assert.equal(runtime.appPath("/api/config"), "/api/config");
  assert.equal(runtime.appRoute("/pair"), "/pair");
  assert.equal(runtime.routePath(), "/pair/continue");
});
