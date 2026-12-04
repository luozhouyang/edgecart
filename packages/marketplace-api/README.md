# @edgecart/marketplace-api

Client for the EdgeCart marketplace instance API (`/api/v1`), built on
`@edgecart/marketplace-contract`.

```ts
import { MarketplaceApi } from "@edgecart/marketplace-api";

const marketplace = new MarketplaceApi({
  origin: "https://marketplace.edgecart.dev",
  accessToken: () => connectionAccessToken(),
  // Never source these from the connection response itself.
  trustedKeys: { mp_2026_12: "<base64 SPKI>" },
});

const catalog = await marketplace.getCatalog({ q: "loyalty" });
const preflight = await marketplace.getReleasePreflight("mrel_123", {
  compat: "0.1.0",
});
const bytes = await marketplace.downloadArtifact(
  preflight.release.remote_release_id,
  preflight.release.bundle_hash
);
```

## Trust

`getReleasePreflight`, `getRevocations`, and `getCheckpoint` fail closed when
`trustedKeys` is empty. They verify the marketplace attestation/key signature,
recompute the manifest/trust hashes, bind the publisher key fingerprint and
publisher signature, and check `engines.edgecart` when `edgecartVersion` is
supplied. Application servers must still require trusted keys in production;
the client is not a trust root.

## Covered API

- OAuth Device Flow: `requestDeviceAuthorization`, `pollDeviceToken`,
  `refreshToken`, `revokeToken`
- Public catalog/detail/versions and instance catalog/detail/preflight/changelog
- Artifact download with size cap and bundle hash check
- Update checks and signed revocations
- Instance heartbeat/disconnect
- Transparency checkpoint and log entries
- Connection token encryption helpers (`encryptMarketplaceToken` /
  `decryptMarketplaceToken`)

OAuth token errors are mapped to `MarketplaceApiError.code` using the RFC 8628
values (`authorization_pending`, `slow_down`, `access_denied`,
`expired_token`, `invalid_grant`). All instance calls require an access token;
public catalog calls do not. Requests never follow redirects and cap artifacts
at 10 MiB.

The package is workspace-private today; it is part of the EdgeCart instance
integration and is not yet the published marketplace npm package.
