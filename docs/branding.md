# woowtechbot branding

Built on the OpenMausBot open-source project (Apache License 2.0), upstream `v0.1.169` at commit `b832de78c43c8d76e92d6f50fb1a8d33be364480`. Upstream's LICENSING.md says the OpenMausBot and MausBot names and the mascot are Supamaus trademarks and the licence grants no trademark rights, so the add-on ships under its own name and artwork.

Since 0.1.7-rc.19 the add-on uses the woowtech PaaS image's branding, byte for byte: the files of paas-odoo-ci `c57af2c` `woowtechbot/` (PaaS production image `20261123.0428`). `branding/test-branding.mjs` pins their digests. Change them on PaaS first, then copy them here.

## What changes

- **Code constants**, `patches/0006-brand-code.patch` (applied by `scripts/prepare-source.py` after `ha-signin-relay.patch`, the place PaaS applies it): the product name, page titles and the installed web app's name, the sign-in email, the model's persona, the fallback names a person can see, and the first bot's name on a new install.
- **Language catalogs and icons**, `branding/rebrand.sh` → `branding/rebrand/rebrand.mjs`. It needs the build stage's `node_modules`, so `scripts/prepare-source.py` stages it in `.woowtechbot/` and inserts `RUN sh .woowtechbot/rebrand.sh /src` after the upstream `COPY . .`, as PaaS does. It renames the product in every language catalog, re-records the translation source hashes, syncs code copies of renamed strings, regenerates `shared/settings-places.ts`, and copies `branding/assets/` over `public/app-icon.svg`, `app-icon-192.png`, `app-icon-512.png` and `apple-touch-icon.png`. The browser tab, home-screen icon, About dialog and Settings show the woowtechbot robot. The `oss-server` stage fails if `/app/dist/app-icon.svg` is not that icon.
- **Bot avatars**, `patches/0008-mascot-neutral.patch` (since rc.10) and PaaS `patches/0017-neutral-avatar-controls.patch` (rc.22), then the shared `patches/0019-bubble-helmet-avatar.patch` (rc.25): production builds draw the bubble helmet of the owner's spec (2026-11-28, decisions 2026-11-29), as the iOS and Android apps do. The ten general bodies are its outlines (rounded square, cloud, circle, wide rounded, egg, drop, shield, hexagon, diamond, star), with ten expressions and white or dark (#111111) features, by default dark above relative luminance 0.4. Chrome is drawn and named pearl white `#E6E8EC` with a silver `#A8ADB4` edge. New bots, a reset and a missing or unknown outline are the circle, and a saved festival body shows the circle without changing saved data. Festival choices and automatic festival dress stay absent; uploaded photos display as before.
- **About dialog**, `patches/0007-about-attribution.patch`: says the product is built on OpenMausBot and links its licence.
- **Upstream promotions**, `patches/0016-promotions-off.patch` (since rc.20, PaaS PR #776, byte for byte): a production build hides upstream's paid-plan, sponsor, Product Hunt, GitHub star and announcement popups and cards, as a white-label build would. `OMB_DISABLE_ANNOUNCEMENTS=1` only stops the remote feed and never hid the built-in ones.
- **HA only**: `icon.png` (128 px: app store and apps list) and `logo.png` (256 px: the add-on's page), rendered from `branding/assets/woowtechbot-icon.svg` by `branding/render-store-icons.sh`. The sidebar uses `mdi:robot-happy`, the glyph in the icon.

Since rc.21, HA appends a content hash to the four web icon URLs and the manifest link. About and Settings use the same versioned SVG URL. Ingress preserves the query string and keeps each request under its session prefix; direct URLs use the same artwork. This changes references only: the PaaS assets and rebrand script remain byte-identical. Existing home-screen shortcuts may retain an OS-owned copy of an older icon.

The icon is a woowtech blue `#6183FC` tile with the Material Design Icons "robot-happy" glyph (@mdi/svg 7.4.47, Pictogrammers, Apache License 2.0).

## Kept on purpose

- **The MausBot phone app.** Sentences that tell people to install or open the app from the App Store or Google Play keep its store name, and so does the pairing page ("MausBot App"). The app's own icon, splash screen and mascot are inside the app and cannot be changed here.
- **Upstream's services and accounts**: MausBot Cloud, MausBot Relay, upstream's accounts, developers and partner offers.
- **Identifiers**: the OpenMausBot repository, licence and docs links, the `openmausbot` command, URI schemes, API routes, storage keys and protocol fields.
- **Existing data**: upgrades do not rename user data. On 2026-11-26, the original HA chief of staff was explicitly renamed from MausBot to woowtechbot at the owner's request; only its name changed. New installs already use woowtechbot.
- **Unused upstream images** that stay in the source: `src/assets/mausbot-steel/cursor-*.webp` (no longer drawn after 0008) and `src/assets/whats-new/cloud-home-*.webp` (a MausBot Cloud announcement that needs a Cloud account).
- `LICENSE` and `NOTICE` stay verbatim.

This grants no trademark rights and does not imply endorsement by OpenMausBot or its contributors.

## Tests

`node --test branding/test-branding.mjs` (run by `scripts/check.sh`) checks the PaaS digests, applies 0006 and `rebrand.sh` to the unmodified pinned source, then checks the product and default bot names, two catalog strings in English and Traditional Chinese, that the phone app is still called MausBot, the four icons, and that a second run changes nothing. CI also runs `rebrand.sh` on the fully prepared source, the way the image build does.
