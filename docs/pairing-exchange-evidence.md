# Native pairing exchange evidence

The candidate adds received-request counters at both HA HTTP edges and a private,
read-only observer. It is based on the native push and audio attachment candidates;
production rc.28 does not contain these additions.

## What is measured

The launcher counts POST requests matching `/api/auth/pair` and `/api/pair` before
its ingress/origin checks. Rejected requests, repeated attempts and HTTP upgrade
requests targeting those POST paths therefore count.
URL matching uses the same WHATWG pathname normalization as the upstream server.
The four counters retain no URL, query, source IP, header, body, invitation,
device, session or token. GET requests and invitation creation do not count.
Browser preview POSTs on these paths also count; the counter intentionally does
not read bodies to distinguish them. Keep unrelated pairing activity outside the
acceptance window.

Snapshots are available only through `pairing-audit.sock` in the launcher's
0700 runtime directory, with socket mode 0600. There is no TCP listener or public
metrics route. The random generation value identifies a launcher lifetime, not an
authentication session. It detects restarts between samples. Overflow, missing
observations, backwards counters and changed generations cannot become zero passes.
No reset endpoint exists. Audit failure leaves the application running, but
observation fails closed.

An operator inside the exact candidate container can run:

```sh
node /opt/omb-addon/pairing-audit.cjs snapshot
node /opt/omb-addon/pairing-observer.cjs
```

The observer accepts `arm`, `baseline`, `after-cancel`, `after-confirm`, and `stop`.
It terminates after 30 minutes, and each case has at most five minutes after its
baseline, within the invitation lifetime. It makes only GET requests to the owner
loopback API and reads the private counter socket. It cannot create invitations,
redeem codes, revoke sessions or operate a device. Complete session/pending ID
sets, creation/expiry times and scopes stay in memory. Session renewal expiry
changes are allowed; replacement IDs or changed creation/scopes are not. Only
whitelisted booleans, counts and fixed error reasons are emitted.

Each sample reads both collections twice, surrounded by counter snapshots. Any
intervening received redemption POST or inconsistent collection invalidates the
sample. Existing pending invitations must remain identical, and a baseline
requires exactly one newly created HA portal invitation with admin + client scopes.

## Joint acceptance sequence

1. Agree on the actual device operator and time window. Verify the App build,
   disposable server identity, trusted HTTPS connectivity and safe local display
   of the invitation before reserving the device. Keep the owner port, ingress
   port, counter socket and state files private.
2. Start App-side dynamic counting and the HA observer. `arm` must succeed before
   the operator creates a fresh invitation in the authorized local management UI.
   Never send its value, QR image or credentials through chat, screenshots or logs.
3. Run `baseline`; only after it succeeds may the App parse the invitation and
   show confirmation. Cancel. `after-cancel` requires no received redemption POST,
   unchanged complete pending/session collections, and an unexpired invitation.
4. Start a fresh case: `arm`, create a new invitation, then `baseline`. Confirm
   on the same instrumented App/build/transport. `after-confirm` requires exactly
   one received POST, exactly one new matching session, consumption of only the
   selected invitation, and preservation of every previous session.
5. Correlate App confirmation/cancel UI, App dynamic network counts, no added
   connection on cancel, the successful same-transport positive control and HA
   results. Then test Bearer session/chat/events separately. Stop the observer.

The server measures requests received at HA's public/ingress edges. It cannot
prove that the App never sent a request rejected before reaching HA. Direct owner
loopback calls bypass the edge counter. A zero server delta alone is never proof
of App zero POSTs. Expired/used invitation cases are separate negative tests and
do not use this observer's successful-cancel predicate.

## Reproduction and evidence

Run `node --test addon/test-pairing-audit.cjs addon/test-pairing-observer.cjs`,
`node addon/test-proxy.cjs`, then the full `scripts/check.sh` with the pinned
unmodified upstream tree. `scripts/test-candidate-pairing-audit.sh IMAGE` starts
an isolated network-none image with disposable data and runs the real-server
positive controls. It never mounts production data or exposes a host port.

For the lightweight validation image, use
`scripts/Dockerfile.native-pairing-candidate` with a dedicated build context
containing the prepared combined `dist-server/index.js` plus `launcher.cjs`,
`pairing-audit.cjs` and `pairing-observer.cjs` from `addon/`. Its base is pinned to
the rc.28 manifest; its explicit validation label distinguishes it from a release.
The application index must be compiled from the complete prepared candidate,
including the native push and attachment patches. The normal full image build and
the broader candidate overlay also copy both new modules.

The 2026-11-30 validation record is
`docs/validation/pairing-exchange-evidence-20261130.json`. It includes the base
image and mounted candidate file hashes. The same combined application index
passed native Bearer/chat/SSE checks and seven audio attachment formats. These
are server-side fixture results, not iPad/POCO, real FCM, APNs, or listening tests.

The same built candidate also passed a bounded private HTTPS probe from the HA
control host: SSH forwarding to a dedicated disposable container, Tailscale Serve
on a new port, normal certificate validation, unauthenticated bot denial and no
public counter endpoint. Only the application's public edge was bound to a host
loopback port; owner/HA ingress ports stayed private. Existing HTTPS handlers were
preserved. The probe generated no invitation and removed its HTTPS handler, tunnel
and container afterward. Its sanitized result is included in the validation JSON.

At this handoff there is no agreed iPad slot, signed/installed iPad acceptance
build, verified reachability from that device, or safe invitation display agreed
with its operator. The control-host HTTPS probe does not establish those facts.
Recreate the dedicated test environment only for an agreed window and verify the
device's access to the private network. Do not substitute production or disable
certificate verification. No fixture endpoint remains running after this handoff.
