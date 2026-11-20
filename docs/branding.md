# Woowtechbot OSS branding patch

This patch is based on the OpenMausBot open-source project, Apache License 2.0, upstream tag `v0.1.169` at commit `b832de78c43c8d76e92d6f50fb1a8d33be364480`. The source tree used to design this patch was inspected read-only. The patcher pins the upstream package version, the exact reviewed preimage digests of every edited file, and the original `LICENSE` and `NOTICE` digests. It preflights all files before writing, accepts only the original or already-patched state, and is safe to rerun.

Apply it only to a disposable writable copy of that exact source snapshot:

```sh
python3 patches/brand_patch.py /path/to/writable/openmausbot-source-copy
```

The source archive and its LICENSE/NOTICE must remain present in the resulting distribution. Keep those files verbatim; this patch does not relicense upstream code. Include this attribution with the resulting build. The patch does not imply endorsement by OpenMausBot or its contributors.

## Branding coverage

The patch changes the product name presented by the built-in brand configuration, the initial browser and rail document titles, and the PWA install name. It updates the upstream brand unit test to assert the new default. These are product presentation labels only.

The following remain upstream and must be disclosed as retained OpenMausBot-derived content or integrations:

- **Artwork and marks:** `public/app-icon.*`, Apple touch icon, SupaMaus/maus animations and related illustrations remain unchanged. `NOTICE` identifies the SupaMaus-derived app icon. The application icon and mascot are recognizable OpenMausBot marks; this patch does not grant trademark rights or claim them as Woowtechbot artwork.
- **Translations:** locale catalogs are not rewritten. They contain OpenMausBot/MausBot product references, cloud plan and account wording, support/report language, and sign-in/security instructions. Some describe upstream services and are not accurate for an independent distribution. Review or disable those product-specific features before presenting such copy to users; this patch only establishes the default app/PWA name.
- **Mail:** `server/email/` implements user-configured IMAP/SMTP access and includes OpenMausBot-labeled test and safety/instruction text. It is an email connector, not evidence of mail being delivered by Woowtechbot. Those strings remain untouched.
- **Project and protocol identifiers:** package/CLI names, repository links, URI schemes, API routes and headers, storage keys, phone protocol fields, telemetry, and service endpoints retain upstream identifiers to avoid breaking clients, stored data, integrations, or API compatibility.
- **Bot identity:** the built-in/default bot name and test bot names are not changed. Product branding and bot identity are separate.

The patch is intentionally not a complete white-label. Replacing upstream trademarks in artwork, translating cloud/service language, removing services, or changing project/protocol identifiers needs a separate reviewed change with matching product and compatibility decisions.

## Tests

Run the patcher unit tests with:

```sh
python3 -m unittest discover -s patches -p 'test_*.py'
```

These tests cover exact replacement behavior, rerun safety, fail-closed markers, and protected scope. They do not build the application or validate HA deployment.
