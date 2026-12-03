# @edgecart/marketplace-contract

Shared contract for the EdgeCart marketplace service and EdgeCart instances.

It re-exports the plugin manifest, trust hash and Ed25519 release-signature
primitives from `@edgecart/plugin-sdk`, and adds:

- the marketplace release **attestation** (strict parser, canonical
  serialization, sign/verify);
- signed **revocation batches**;
- the `/api/v1` marketplace wire DTOs;
- SemVer range compatibility for `engines.edgecart`.

## Canonicalization

Attestations and revocation batches are signed over `stableStringify(value)`:
object keys are sorted recursively, arrays keep their order, `undefined` is
never emitted, and timestamps are RFC 3339 UTC strings. Both repositories use
the same fixtures and byte-for-byte canonical form.

## Verification order

1. Verify the marketplace attestation with a key pinned by the instance
   (`kid` from `MARKETPLACE_TRUSTED_KEYS`); never trust the key embedded in a
   connection response alone.
2. Recompute `manifest_hash`, `trust_hash` and `bundle_hash` from the
   downloaded bytes and the parsed manifest.
3. Verify the publisher signature with the attested publisher public key.
4. Compare the attested publisher fingerprint with the key that signed the
   release.
5. Check `engines.edgecart` against the host version.

## Packaging

The package is workspace-only today. Publishing to npm is Phase 0 of the
marketplace plan: build with `tsup` using
`noExternal: ["@edgecart/plugin-sdk"]` so the published artifact contains the
manifest/signature primitives and consumers pin one version.
