# Distribution changes

Derived from OpenMausBot v0.1.169, commit b832de78c43c8d76e92d6f50fb1a8d33be364480.

- Excludes the separately licensed enterprise tree before building.
- Changes selected product names to woowtechbot and preserves upstream attribution.
- Adds HA Ingress subpath handling and a Supervisor-peer-only proxy.
- Packages the verified document, OCR, spreadsheet, data and media tools.
- Adds an optional loopback output-limit proxy and restore ownership repair.
- Keeps protocol/storage identifiers and native app compatibility identifiers.
- 0.1.7-rc.2 sets the container browser mode explicitly: Chromium relies on the
  HA container boundary while the app runs as the unprivileged maus user. This
  fixes browser streams closing with 4503 / need=container in rc.1.
- 0.1.7-rc.3 scopes settings/about icons and dynamic touch icons to the HA
  ingress path, including direct DOM-property assignments.
- 0.1.7-rc.4 adds the HA administrator pairing portal, local native-app QR,
  pending-code cancellation/regeneration and one-time first administrator email
  seeding. HA Core validates the browser token on every management request;
  neither ingress visibility nor forwarded identity headers grant access.
- Missing SMTP is explicit and never falls back to upstream account mail. The
  local owner client bounds interrupted/oversized responses and releases locks.
- 0.1.7-rc.5 aligns the source lock, HA manifest and both image version labels.
  Builds and image verification now reject inconsistent versions before release.
  Application and tool contents are unchanged from rc.4.
- 0.1.7-rc.6 adds optional HA relay settings and the company's sign-in mail
  transport contract. It requires HTTPS and a dedicated credential, refuses
  redirects, bounds requests and keeps relay credentials out of bot environments.
  Source preparation now prevents Git ancestor discovery from silently skipping
  the server patch. This does not provision a sender or claim real mail delivery.

- 0.1.7-rc.7 accepts dedicated HA mail credentials (`wtbha1`) while retaining
  the existing PaaS credential contract. Company-side registration, expiry,
  revocation and test-recipient controls are implemented in a separate backend
  candidate; the add-on contains no company SMTP password.
- The unreleased rc.7 Supervisor manifest omits unset optional email/relay
  defaults. An explicit null was rejected by the real Supervisor at startup,
  even though those schema fields are optional. This packaging correction does
  not change the image runtime or require SMTP to use browser pairing.

- 0.1.7-rc.8 adds separate Cloudflare Access Service Auth credentials for the
  company sign-in relay. Successful delivery requires a bounded JSON confirmation;
  redirects, HTML login pages and unconfirmed responses cannot activate an OTP.
  No Cloudflare policy, SMTP account or sender is provisioned by this image.

This source snapshot is a candidate; its full image has not completed release acceptance.
