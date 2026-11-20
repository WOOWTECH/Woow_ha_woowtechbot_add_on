# OpenMausBot 0.1.169 frontend ingress transformation

This directory is an application-level, build-time transformation. It is separate from the edge implementation and does not modify the sibling source tree.

Apply it to a clean OpenMausBot 0.1.169 checkout before building:

```sh
node frontend/transform.mjs /path/to/clean/OpenMausBot
cd /path/to/clean/OpenMausBot
pnpm build
```

The runtime image has no build dependencies. `scripts/prepare-source.py` exports the pinned source and applies this transform before `scripts/build.sh` uses its upstream builder stage. The source tree, `frontend/` (copied as `.ingress-frontend`), lockfile, and pnpm 10.33.0 are build inputs. Preserve the resulting image digest and build log for reproducibility.

The transform pins the package name/version and fails unless every expected source fragment occurs exactly once. Run it only once. The Vite build uses relative entry/chunk URLs; manifest URLs become relative. At runtime the prefix is derived only from a document path matching `/api/hassio_ingress/<token>`. Direct, Electron, and preview pages without that document prefix do not install adapters and retain `/` behavior.

The runtime adapter covers `fetch` (including `Request`), EventSource, WebSocket, and React/DOM `src`, `href`, and `poster` assignment through `setAttribute`. Rewriting is restricted to same-origin root paths under `/api`, `/.well-known/openmausbot`, `/assets`, and the three packaged metadata assets. Routing and pair-success navigation are patched explicitly. External absolute URLs, protocol-relative URLs, `data:`, `blob:`, connector OAuth destinations, and phone/native addresses are not rewritten.

The settings/about app icons and the dynamic touch icon are explicitly transformed with path helpers in rc.3. React and direct property assignment can bypass the generic `setAttribute` adapter. These specific call sites are covered; other direct DOM property writes remain outside that adapter's coverage. See `acceptance.md` for actual browser checks and remaining hardware requirements.

Tests:

```sh
node --test frontend/test-transform.mjs
node --experimental-strip-types --test frontend/test-runtime.mjs
```

The early inline `<base>` calculation is required so relative Vite entry and dynamic-import chunk URLs resolve from nested SPA documents such as `/pair/continue`; a plain `./` base is insufficient there. OpenMausBot 0.1.169's CSP has no `script-src`, but an integrator that adds one must nonce/hash this bootstrap or move equivalent prefix-aware HTML generation server-side.

Server-supplied `/vps-viewer/...` links and custom-theme `url(/api/...)` tokens are explicitly rewritten. This does not alter server framing/CSRF headers, cookie paths, HTTP redirects, or Supervisor trust. The edge owner must integrate those independently. DOM property assignments (`image.src = ...`) that bypass `setAttribute`, stylesheet files containing root URLs, arbitrary CSS URLs outside the safe local allowlist, workers, service workers, raw `XMLHttpRequest`, module specifiers constructed dynamically by application code, and future call sites outside the audited transports are not covered. Vite-generated dynamic imports are covered by `base: "./"` plus the prefix-aware document base, but must still be verified in the rebuilt output/browser. No claim of HA compatibility should be made until a transformed build passes a real isolated Supervisor/browser test including pair/revoke, nested-path refresh, lazy assets, uploads/downloads, SSE, both WebSocket stream families, `/vps-viewer`, and hostile-origin cases.
