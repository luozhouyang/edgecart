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
const preflight = await marketplace.getReleasePreflight("mrel_123");
const bytes = await marketplace.downloadArtifact(
  preflight.release.remote_release_id,
  preflight.release.bundle_hash
);
```

With `trustedKeys` configured, `getReleasePreflight` verifies the marketplace
attestation, recomputes the manifest/trust hashes, and verifies the publisher
signature; `getRevocations` verifies the signed revocation batch. Without
trusted keys those methods either return transport data for discovery only or
throw a `marketplace_trust_not_configured` error for verification calls.

OAuth helpers (`requestDeviceAuthorization`, `pollDeviceToken`, `refreshToken`,
`revokeToken`) use form encoding. All instance calls require an access token;
public catalog calls do not. Requests never follow redirects, never send
cookies, and cap artifacts at 10 MiB.
