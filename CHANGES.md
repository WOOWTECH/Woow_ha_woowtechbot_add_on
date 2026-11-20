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

This source snapshot is a candidate; its full image has not completed release acceptance.
