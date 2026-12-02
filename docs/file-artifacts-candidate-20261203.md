# File generation and delivery candidate

The rc.30 candidate applies shared PaaS patches 0023–0029 byte for byte, in
order. It supports bounded PDF, DOCX, PPTX, MP4 text-card video, HTML, ZIP,
XLSX, CSV, PNG and SVG generation and real attachment delivery. Handoff
receipts distinguish a local attachment from a file queued for a teammate.
HTML and SVG are delivered as inert downloads. Generation does not grant shell
or arbitrary filesystem access.

`scripts/test-candidate-file-delivery.sh IMAGE` tests both attachment and
generation flows with separate, network-disabled, disposable containers and a
scripted loopback model. `scripts/verify-image.sh IMAGE` includes this test;
the existing image and lifecycle checks remain required. These checks do not
establish live-model acceptance or an installed-service upgrade.

An earlier isolated HA image overlay containing shared patches 0023–0027
generated, attached, downloaded and reopened all ten formats. Patches 0028 and 0029 were
added afterward; the complete image still needs validation. Patch 0029 adds
a source-only UI fixture and selects the fake model in handoff tests; it does
not establish full application browser acceptance. The candidate
also includes the native push and audio changes represented by open HA PRs #39,
#40 and #45; reconcile those overlapping changes before merging. No release or
production deployment is implied by this branch.
