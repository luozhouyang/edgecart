import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const errors = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(entry)) checkFile(path);
  }
}

function checkFile(path) {
  const text = readFileSync(path, "utf8");
  const rel = relative(root, path);
  if (text.includes("THEME_SSR")) {
    errors.push(`${rel}: THEME_SSR is forbidden; storefront must always SSR`);
  }
}

if (existsSync(join(root, "apps/edgecart/src/lib/theme/flags.ts"))) {
  errors.push(
    "apps/edgecart/src/lib/theme/flags.ts must be deleted; use THEME_ENGINE on the server"
  );
}

walk(join(root, "apps/edgecart/src"));

const provider = readFileSync(
  join(root, "apps/edgecart/src/components/storefront/theme/theme-provider.tsx"),
  "utf8"
);
for (const forbidden of [
  "useQuery",
  "useQueryClient",
  "fetchActiveTheme",
  "currentStorefrontThemeUrl",
]) {
  if (provider.includes(forbidden)) {
    errors.push(
      `theme-provider.tsx still contains ${forbidden}; no client theme fallback is allowed`
    );
  }
}

const storefrontProvider = readFileSync(
  join(root, "apps/edgecart/src/components/storefront/storefront-provider.tsx"),
  "utf8"
);
for (const forbidden of ["useQuery", "fetchStorefrontConfig"]) {
  if (storefrontProvider.includes(forbidden)) {
    errors.push(
      `storefront-provider.tsx still contains ${forbidden}; config must come from SSR bootstrap`
    );
  }
}

const layout = readFileSync(
  join(root, "apps/edgecart/src/routes/_storefront.tsx"),
  "utf8"
);
for (const required of [
  "getStorefrontBootstrap",
  "beforeLoad",
  "storefrontResponseHeaders",
]) {
  if (!layout.includes(required)) {
    errors.push(`_storefront.tsx is missing ${required}`);
  }
}

const storefrontHeaders = readFileSync(
  join(root, "apps/edgecart/src/lib/storefront/headers.ts"),
  "utf8"
);
if (!storefrontHeaders.includes('"Cache-Control": "no-store"')) {
  errors.push(
    "storefront headers must set Cache-Control: no-store"
  );
}

const bootstrap = readFileSync(
  join(root, "apps/edgecart/src/lib/storefront/bootstrap.ts"),
  "utf8"
);
if (!bootstrap.includes('setResponseHeader("Cache-Control", "no-store")')) {
  errors.push(
    "bootstrap.ts must set Cache-Control: no-store on the server-function response"
  );
}

const pageDataFunctions = readFileSync(
  join(root, "apps/edgecart/src/lib/storefront/page-data-functions.ts"),
  "utf8"
);
if (
  !pageDataFunctions.includes(
    'setResponseHeader("Cache-Control", "no-store")'
  )
) {
  errors.push(
    "page-data-functions.ts must set Cache-Control: no-store on page-data responses"
  );
}

for (const rel of [
  "apps/edgecart/cloudflare.config.ts",
  "apps/edgecart/.dev.vars.example",
  "package.json",
]) {
  const path = join(root, rel);
  if (!existsSync(path)) continue;
  if (readFileSync(path, "utf8").includes("THEME_SSR")) {
    errors.push(`${rel}: THEME_SSR is forbidden; storefront must always SSR`);
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

console.log("storefront SSR guard ok");
