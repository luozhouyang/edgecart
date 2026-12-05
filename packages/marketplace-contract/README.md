# @edgecart/marketplace-contract

Shared contract for the EdgeCart marketplace service and EdgeCart instances.

It re-exports the plugin manifest, trust hash and Ed25519 release-signature
primitives from `@edgecart/plugin-sdk`, and adds:

- the marketplace release **attestation** (strict parser, canonical
  serialization, sign/verify);
- signed **revocation batches**;
- signed **transparency checkpoints** (hash chain head, not a Merkle proof);
- the `/api/v1` marketplace wire DTOs (catalog, plugin detail, instance preflight, updates, tokens, key set);
- SemVer range compatibility for `engines.edgecart`.

## Canonicalization

Attestations and revocation batches are signed over `stableStringify(value)`:
object keys are sorted recursively, arrays keep their order, `undefined` is
never emitted, and timestamps are RFC 3339 UTC strings. The EdgeCart implementation pins the canonical form in its contract tests.
When the marketplace repository consumes this package, both sides must run
the same fixtures and byte-for-byte canonicalization checks.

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

The workspace consumes `src/index.ts` directly and the package remains the
single source of truth for the EdgeCart instance. `pnpm --filter
@edgecart/marketplace-contract build` produces a standalone `dist/` containing
`index.js`, `index.d.ts`, a generated `package.json`, and the README.

The runtime is bundled with Vite+ `vp pack`; a second declaration-only `vp
pack` pass bundles the declarations emitted by `tsc`. Workspace SDK/contract
packages are inlined, so the marketplace can vendor the artifact without a
sibling checkout. `scripts/check-dist.mjs` rejects workspace imports,
declaration bodies, and broken string/semver helpers before the build succeeds.
Publishing to npm remains the marketplace-side follow-up; replace the vendored
`file:` dependency with the published package at that point.
