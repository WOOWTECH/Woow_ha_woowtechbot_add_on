# Isolated native pairing operator display

The operator display removes the need to copy a valid invitation into chat or
capture it in a screenshot. It displays an HTTPS QR and a manual code locally;
the mobile app performs the native exchange. The display does not pair a browser.

## Components and boundary

- `scripts/pairing-operator-console.cjs` listens only on `127.0.0.1:18742` on the
  operator's Mac. It requires the exact Host/Origin for mutations, disables
  caching, serializes operations, and starts with invitation creation disabled.
- `scripts/pairing-operator-bridge.py` is an SSH forced command on the HA control
  host. Its private configuration pins one disposable container, immutable image,
  read-only action mount, loopback-only public edge, and a maximum 30-minute
  deadline. Production containers, persistent data mounts, privileged containers,
  and owner-port forwarding are rejected.
- `scripts/pairing-operator-action.cjs` runs inside that candidate. It reuses the
  private counter and complete-set observer from PR #41. Backend identities are
  held in memory and transferred only over private IPC; they are never returned
  to the browser's status or evidence views.

The bridge configuration must be mode `0600`. The Mac holds its own temporary
private key in a `0700` directory. The control host authorizes only the public
key, with `restrict`, an exact source address, `expiry-time`, and a fixed command.
This grants no general shell, PTY, agent, or SSH forwarding. Pin the control
host's public key from the verified host; do not accept an unverified scan.
Remove the exact temporary authorization after the preparation window. SSH key
expiry alone does not terminate an existing connection, so every bridge process
also checks the deadline and has a 28-second alarm.

## Prepare without using the iPad

1. Start a fresh candidate using the native-push/audio/audit image. Mount only
   the action helper read-only and use disposable `/data`. Forward public port
   8080 only; never expose owner port 8799 or the private audit socket.
2. Populate the private bridge configuration with `deviceReady: false`, creation
   and expiry times, expected image ID, container name, action mount source, and
   the existing authenticated HA control module path.
3. From the Mac, invoke SSH with original command `pairing-operator`. Send one
   JSON object on stdin and close stdin. `{"command":"probe"}` reads counts
   without arming or creating an invitation. Do not log raw IPC output.
4. `{"command":"get-console"}` transfers only the console source. Verify its
   independently supplied SHA-256 before executing it. Create a mode `0600`
   local config whose `transport` is the exact SSH argv array, including the
   pinned known-hosts file, temporary identity, `IdentitiesOnly=yes`,
   `BatchMode=yes`, `StrictHostKeyChecking=yes`, and `-T`.
5. Run `node pairing-operator-console.cjs PRIVATE_CONFIG.json` and open
   `http://127.0.0.1:18742` locally. The first bridge probe and all page/status
   reads create no invitation. The browser must show preparation mode.
6. Independently verify the candidate HTTPS health endpoint from the Mac using
   normal DNS and certificate validation. This does not prove iPad connectivity.

The 2026-11-30 alternate preflight used a temporary Cloudflare Quick Tunnel to
the isolated public edge because the control Mac's Tailscale service was not
available. This is a public HTTPS transport to a disposable authenticated
candidate, not a private-tailnet result. Quick Tunnels do not support SSE; this
route is only suitable for pairing and ordinary REST checks, and must not be
reported as chat-event or push acceptance. See [Cloudflare's limitations](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

## Actual device window

Proceed only after the actual operator, free/unlocked device, shared device lock,
signed installed app, trusted device HTTPS connectivity, and common time window
are confirmed. The 30-minute limit on this display is not a device lease.

1. HA enables `deviceReady` in its private bridge configuration for the agreed
   slot. The Mac operator supplies `device-ready` on the local console's stdin.
   Both gates are required. No HTTP route can change readiness.
2. In the same Debug app process, launch with `-UITestNativePairDiagnostics` and
   record the two local attempt counters and service-list baseline without
   recording credentials.
3. Select **產生取消案例新碼**. The action arms, creates exactly one candidate
   invitation, and takes a complete-set baseline before returning the QR/code.
   The display must report a successful baseline before the device scans/types.
4. Cancel in the native app, then select **App 已取消，核對後端**. Require both app
   counters unchanged, no service added, zero HA exchange POSTs on both paths,
   and unchanged pending/session sets. Share only the sanitized evidence.
5. Select **產生確認案例新碼**. This removes only this operator's previously
   tracked pending invitation, arms anew, and generates a fresh invitation and
   baseline. Confirm in the same app process. Require the expected app counter
   increment and **exactly one** HA POST, the new session, consumed invitation,
   and unchanged pre-existing session metadata/scopes.
6. The ordinary short-code test proves `/api/auth/pair` only. It does not prove
   `/api/pair`, QR-camera capture, event streaming, or push unless those are
   separately exercised. Observer output deliberately retains
   `phoneTestProven: false`; the combined device record establishes acceptance.
7. Stop the display, remove the temporary key, tear down the candidate and
   tunnels, and clear the agreed device lock. A transport failure invalidates
   the observation; do not infer zero POSTs. Candidate teardown/TTL is the final
   cleanup fallback if a lost response made an invitation ID unavailable.

## Validation performed

- 27 Node checks covering the audit, observer, console HTTP boundaries,
  preparation mode, concurrency, expiry, and private/public response separation.
- Python guard checks reject production names, wrong images, persistent or
  unrelated mounts, owner-port/public binding, privilege, and host networking.
- 11 checks against the actual candidate in a network-disabled disposable
  container: no-invitation probe, cancellation baseline, zero POST/unchanged
  sets, a fresh positive-control code, real exchange, exactly one POST/new
  session, secret-free evidence, and cleanup of in-memory state.

These are synthetic/backend checks. They do not establish an installed iPad
build, real camera use, app counter observations, or physical-device acceptance.
