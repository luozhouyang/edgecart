import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Build-output boundary guard. The storefront runs theme data through SSR, so
 * no server-only commerce, D1, or preview-secret code may reach the browser
 * bundle. Run from the app directory after `vite build`.
 */
const root = process.cwd();
const assets = join(
  root,
  ".cloudflare/output/v1/workers/default/assets/assets"
);

if (!existsSync(assets)) {
  console.error(
    "client bundle not found; run the EdgeCart build before this check"
  );
  process.exit(1);
}

const forbidden = [
  "THEME_PREVIEW_SECRET",
  "resolveStorefrontConfig",
  "authenticatePublishableKey",
  "theme_installation",
  "drizzle-orm",
];

const errors = [];
for (const file of readdirSync(assets)) {
  if (!file.endsWith(".js")) continue;
  const text = readFileSync(join(assets, file), "utf8");
  for (const marker of forbidden) {
    if (text.includes(marker)) {
      errors.push(`${file}: client bundle contains server-only ${marker}`);
    }
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

console.log("storefront client bundle boundary ok");
