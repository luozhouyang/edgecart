import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import {
  removeIsolatedPreviewConfig,
  writeIsolatedPreviewConfig,
  writeTestDevVars,
} from "./browser-dev-config.mjs";
import {
  chooseSelect,
  installAlertDialogAutoAccept,
} from "./ui-helpers.mjs";
import { applyMigrations, runLocalSql } from "../../scripts/cf-d1.mjs";

/**
 * Browser E2E test for the production admin bundle.
 *
 * Runs real Chrome against the built Worker with a local D1 database and
 * covers the admin flows required by the definition of done: login and
 * unauthenticated redirect, product edit + metafield display, draft order
 * creation and conversion, order edit confirm/cancel, and gift card issuance
 * and code reveal.
 *
 * Run with `node tests/e2e/admin-browser.mjs`. Set `CHROME_PATH` to use a
 * specific Chrome installation.
 */

const repoRoot = resolve(import.meta.dirname, "../..");
const appDir = join(repoRoot, "apps/edgecart");

const storeId = "str_admin_e2e";
const regionId = "reg_admin_e2e";
const salesChannelId = "sc_admin_e2e";
const productId = "prod_admin_e2e";
const variantId = "var_admin_e2e";
const customerAliceId = "cus_admin_e2e_alice";
const customerBobId = "cus_admin_e2e_bob";
const ownerEmail = "admin-e2e@example.com";
const ownerPassword = "EdgeCart-E2E-Pass-2026!";
// Fixed test-only keys for local Worker runtime; none are production secrets.
const betterAuthSecret = "edgecart-admin-e2e-better-auth-secret-2026";
const giftCardEncryptionKey = "edgecart-admin-e2e-gift-card-key";

const staticSeedSql = `
INSERT OR IGNORE INTO currency (code, symbol, symbol_native, name, decimal_digits, rounding)
VALUES ('usd', '$', '$', 'US Dollar', 2, 0);

INSERT INTO store (id, name, handle, domain, description, status, timezone, default_region_id, default_sales_channel_id)
VALUES ('${storeId}', 'Admin E2E Store', 'admin-e2e-store', '127.0.0.1', 'Store for the admin browser E2E test.', 'active', 'UTC', '${regionId}', '${salesChannelId}');

INSERT INTO store_currency (id, store_id, currency_code, is_default)
VALUES ('stcur_admin_e2e', '${storeId}', 'usd', 1);

INSERT INTO store_locale (id, store_id, locale_code, is_default)
VALUES
  ('stloc_admin_e2e', '${storeId}', 'en-US', 1),
  ('stloc_admin_e2e_fr', '${storeId}', 'fr-FR', 0);

INSERT INTO region (id, store_id, name, currency_code)
VALUES ('${regionId}', '${storeId}', 'US', 'usd');

INSERT INTO sales_channel (id, store_id, name)
VALUES ('${salesChannelId}', '${storeId}', 'Storefront');

INSERT INTO product (id, store_id, title, handle, description, status)
VALUES ('${productId}', '${storeId}', 'Admin E2E Tee', 'admin-e2e-tee', 'A product seeded for the admin browser test.', 'published');

INSERT INTO product_variant (id, store_id, product_id, title, manage_inventory)
VALUES ('${variantId}', '${storeId}', '${productId}', 'Default', 0);

INSERT INTO price_set (id, store_id) VALUES ('pset_admin_e2e', '${storeId}');

INSERT INTO product_variant_price_set (variant_id, price_set_id)
VALUES ('${variantId}', 'pset_admin_e2e');

INSERT INTO price (id, store_id, price_set_id, currency_code, amount)
VALUES ('price_admin_e2e', '${storeId}', 'pset_admin_e2e', 'usd', 4900);

INSERT INTO product_sales_channel (product_id, sales_channel_id)
VALUES ('${productId}', '${salesChannelId}');

INSERT OR IGNORE INTO currency (code, symbol, symbol_native, name, decimal_digits, rounding)
VALUES ('eur', '€', '€', 'Euro', 2, 0);

INSERT INTO customer (id, store_id, first_name, last_name, email)
VALUES
  ('${customerAliceId}', '${storeId}', 'Alice', 'Buyer', 'alice@example.com'),
  ('${customerBobId}', '${storeId}', 'Bob', 'Other', 'bob@other.test');

INSERT INTO "order" (
  id, store_id, cart_id, display_id, status, payment_status,
  fulfillment_status, email, currency_code, created_at, updated_at
)
VALUES
  ('ord_admin_e2e_usd', '${storeId}', 'cart_admin_e2e_usd', 101, 'completed', 'captured', 'not_fulfilled', 'dash-usd@example.com', 'usd', (unixepoch() * 1000) - 3600000, (unixepoch() * 1000) - 3600000),
  ('ord_admin_e2e_eur', '${storeId}', 'cart_admin_e2e_eur', 102, 'completed', 'captured', 'not_fulfilled', 'dash-eur@example.com', 'eur', (unixepoch() * 1000) - 3600000, (unixepoch() * 1000) - 3600000);

INSERT INTO order_summary (id, store_id, order_id, version, totals)
VALUES
  ('osum_admin_e2e_usd', '${storeId}', 'ord_admin_e2e_usd', 1, '{"total":5000,"subtotal":5000,"itemTotal":5000,"itemSubtotal":5000,"taxTotal":0,"itemTaxTotal":0,"shippingTotal":0,"shippingSubtotal":0,"shippingTaxTotal":0,"discountTotal":0,"discountTaxTotal":0,"giftCardTotal":0,"giftCardTaxTotal":0,"originalItemTotal":5000,"originalItemSubtotal":5000,"originalItemTaxTotal":0,"originalShippingTotal":0,"originalShippingSubtotal":0,"originalShippingTaxTotal":0}'),
  ('osum_admin_e2e_eur', '${storeId}', 'ord_admin_e2e_eur', 1, '{"total":7000,"subtotal":7000,"itemTotal":7000,"itemSubtotal":7000,"taxTotal":0,"itemTaxTotal":0,"shippingTotal":0,"shippingSubtotal":0,"shippingTaxTotal":0,"discountTotal":0,"discountTaxTotal":0,"giftCardTotal":0,"giftCardTaxTotal":0,"originalItemTotal":7000,"originalItemSubtotal":7000,"originalItemTaxTotal":0,"originalShippingTotal":0,"originalShippingSubtotal":0,"originalShippingTaxTotal":0}');
`;

const memberSeedSql = `
UPDATE user SET email_verified = 1 WHERE email = '${ownerEmail}';

INSERT INTO store_member (id, store_id, user_id, role)
SELECT 'stmem_admin_e2e', '${storeId}', id, 'owner'
FROM user
WHERE email = '${ownerEmail}';
`;

function executeSql(sql, filename) {
  try {
    runLocalSql(sql, persistDir);
  } catch (error) {
    throw new Error(
      `failed to apply ${filename}: ${error.stdout ?? ""}${error.stderr ?? ""}`
    );
  }
}


async function freePort() {
  const server = net.createServer();
  await new Promise((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen)
  );
  const address = server.address();
  await new Promise((resolveClose) => server.close(resolveClose));
  if (!address || typeof address === "string") {
    throw new Error("could not allocate a port");
  }
  return address.port;
}

async function waitForServer(baseUrl) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (devServer && devServer.exitCode !== null) {
      throw new Error(
        `admin server exited before becoming ready\n\n${serverLogs.slice(-4_000)}`
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
    } catch {
      // The dev server is still starting.
    }
    await delay(250);
  }
  throw new Error(
    `admin server did not become ready\n\n${serverLogs.slice(-4_000)}`
  );
}

async function selectLanguage(page, locale) {
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .click();
  await page
    .getByRole("option", { name: locale.toUpperCase(), exact: true })
    .click();
}

async function openAdminSettings(page, linkName) {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/admin/settings" ||
      url.pathname === "/admin/settings/"
  );
  await page.getByRole("link", { name: linkName, exact: true }).click();
}

function monitor(page, baseOrigin) {
  const issues = [];
  const consoleErrors = [];
  const pendingApiChecks = new Set();
  const expectedPluginFailureUrls = new Set();
  const expectedNoActiveEditUrls = new Set();
  const stats = {
    expectedPluginFailures: 0,
    expectedPluginConsoleErrors: 0,
    expectedNoActiveEdit404s: 0,
    expectedNoActiveEditConsoleErrors: 0,
  };

  page.on("pageerror", (error) => {
    issues.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    const text = message.text();
    if (/hydrat|did not match|server rendered html/i.test(text)) {
      issues.push(`${message.type()}: ${text}`);
      return;
    }
    if (message.type() !== "error") return;
    const locationUrl = message.location()?.url ?? "";
    consoleErrors.push({ text, locationUrl });
  });

  const isLocalAsset = (url) => {
    if (!/\.(?:js|css)(?:\?|$)/.test(url)) return false;
    try {
      const origin = new URL(url).origin;
      const pageOrigin = new URL(page.url()).origin;
      return origin === pageOrigin && origin !== "null";
    } catch {
      return false;
    }
  };
  const isSameOriginApi = (url) => {
    try {
      const parsed = new URL(url);
      return (
        parsed.origin === baseOrigin && parsed.pathname.startsWith("/api/")
      );
    } catch {
      return false;
    }
  };

  page.on("requestfailed", (request) => {
    const url = request.url();
    if (isLocalAsset(url)) {
      issues.push(
        `requestfailed: ${url} (${request.failure()?.errorText})`
      );
      return;
    }
    if (
      isSameOriginApi(url) &&
      request.failure()?.errorText !== "net::ERR_ABORTED"
    ) {
      const parsed = new URL(url);
      issues.push(
        `api requestfailed: ${request.method()} ${parsed.pathname}${parsed.search} (${request.failure()?.errorText})`
      );
    }
  });
  page.on("response", (response) => {
    const url = response.url();
    const status = response.status();
    if (status >= 400 && isLocalAsset(url)) {
      issues.push(`asset ${status}: ${url}`);
    }
    if (!isSameOriginApi(url) || status < 400) return;
    const parsed = new URL(url);
    const method = response.request().method();
    const pathLabel = `${method} ${parsed.pathname}${parsed.search}`;
    if (method === "GET" && parsed.pathname === "/api/plugins") {
      const check = (async () => {
        let bodyText = "";
        try {
          bodyText = await response.text();
        } catch {
          // If the body is unavailable, treat the response as unexpected.
        }
        const expectedKernelFailure =
          (status === 400 || status === 500) &&
          /Plugin kernel is not configured|edgecart-plugins/i.test(bodyText);
        if (expectedKernelFailure) {
          expectedPluginFailureUrls.add(
            `${parsed.origin}${parsed.pathname}`
          );
          stats.expectedPluginFailures += 1;
          return;
        }
        issues.push(
          `api ${status}: ${pathLabel}${
            bodyText ? ` (${bodyText.slice(0, 200)})` : ""
          }`
        );
      })();
      pendingApiChecks.add(check);
      check.finally(() => pendingApiChecks.delete(check));
      return;
    }
    if (
      method === "GET" &&
      status === 404 &&
      /^\/api\/orders\/[^/]+\/edits\/current$/.test(parsed.pathname)
    ) {
      // The order editor treats 404 from "current edit" as "no active edit".
      expectedNoActiveEditUrls.add(`${parsed.origin}${parsed.pathname}`);
      stats.expectedNoActiveEdit404s += 1;
      return;
    }
    issues.push(`api ${status}: ${pathLabel}`);
  });

  async function flush() {
    while (pendingApiChecks.size > 0) {
      await Promise.allSettled([...pendingApiChecks]);
    }
    for (const entry of consoleErrors) {
      let expectedResourceConsole = false;
      if (
        entry.text.includes("Failed to load resource") &&
        entry.locationUrl
      ) {
        try {
          const parsed = new URL(entry.locationUrl);
          const key = `${parsed.origin}${parsed.pathname}`;
          if (parsed.origin === baseOrigin) {
            if (
              parsed.pathname === "/api/plugins" &&
              expectedPluginFailureUrls.has(key)
            ) {
              stats.expectedPluginConsoleErrors += 1;
              expectedResourceConsole = true;
            } else if (
              /^\/api\/orders\/[^/]+\/edits\/current$/.test(
                parsed.pathname
              ) &&
              expectedNoActiveEditUrls.has(key)
            ) {
              stats.expectedNoActiveEditConsoleErrors += 1;
              expectedResourceConsole = true;
            }
          }
        } catch {
          expectedResourceConsole = false;
        }
      }
      if (expectedResourceConsole) continue;
      issues.push(
        `console: ${entry.text}${
          entry.locationUrl ? ` (${entry.locationUrl})` : ""
        }`
      );
    }
    consoleErrors.length = 0;
  }

  return { issues, flush, stats };
}

async function launchBrowser() {
  if (process.env.CHROME_PATH) {
    return await chromium.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
    });
  }
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch (error) {
    throw new Error(
      "Chrome was not found. Install Google Chrome, set CHROME_PATH, or run " +
        `\`pnpm exec playwright install chromium\`.\n${error.message}`
    );
  }
}

async function waitFor(check, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `timed out waiting for ${description}${
      lastError ? `: ${lastError.message}` : ""
    }`
  );
}

async function waitForInputValue(locator, expected, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let current = null;
  while (Date.now() < deadline) {
    try {
      current = await locator.inputValue();
      if (current === expected) return;
    } catch {
      // The field is still loading.
    }
    await delay(100);
  }
  assert.equal(current, expected, "input value should persist");
}

const METAFIELD_OWNER_LABELS = {
  product: "Products",
  product_variant: "Product variants",
  collection: "Collections",
  category: "Categories",
  customer: "Customers",
  order: "Orders",
  store: "Store",
};

const METAFIELD_TYPE_LABELS = {
  single_line_text: "Single-line text",
  multi_line_text: "Multi-line text",
  integer: "Integer",
  decimal: "Decimal",
  boolean: "Boolean",
  date: "Date",
  date_time: "Date and time",
  url: "URL",
  json: "JSON",
  "list.single_line_text": "List of single-line text",
  "list.integer": "List of integers",
  "list.decimal": "List of decimals",
};

async function createMetafieldDefinition(
  page,
  {
    ownerType,
    namespace,
    key,
    name,
    type = "single_line_text",
    visibility,
  }
) {
  await page.getByRole("button", { name: "New definition" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("heading", { name: "New definition" })
    .waitFor();
  await chooseSelect(
    dialog.locator("#metafield-owner-type"),
    METAFIELD_OWNER_LABELS[ownerType] ?? ownerType
  );
  await dialog.locator("#metafield-namespace").fill(namespace);
  await dialog.locator("#metafield-key").fill(key);
  await dialog.locator("#metafield-name").fill(name);
  await chooseSelect(
    dialog.locator("#metafield-type"),
    METAFIELD_TYPE_LABELS[type] ?? type
  );
  if (visibility) {
    const visibilitySelect = dialog.locator("#metafield-visibility");
    if (await visibilitySelect.isEnabled()) {
      await chooseSelect(
        visibilitySelect,
        visibility === "public" ? "Public (storefront)" : "None"
      );
    }
  }
  await dialog
    .getByRole("button", { name: "Create definition" })
    .click();
  await dialog.waitFor({ state: "hidden" });
  const row = page.locator("tr").filter({ hasText: `${namespace}.${key}` });
  await row.waitFor();
  await row.getByText(name, { exact: true }).waitFor();
  return row;
}

let persistDir = null;
let previewConfigPath = null;
let devServer = null;
let serverLogs = "";
let browser = null;
let dialogs = [];
let stopAlertDialogAutoAccept = null;

function startDevServer(port) {
  serverLogs = "";
  devServer = spawn(
    "pnpm",
    [
      "exec",
      "vite",
      "preview",
      "--config",
      previewConfigPath,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: appDir,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    }
  );
  devServer.stdout.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });
  devServer.stderr.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });
}

async function stopDevServer() {
  if (!devServer) return;
  const proc = devServer;
  devServer = null;
  if (proc.exitCode !== null) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
  for (let attempt = 0; attempt < 20 && proc.exitCode === null; attempt += 1) {
    await delay(100);
  }
  if (proc.exitCode === null) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      proc.kill("SIGKILL");
    }
  }
}

try {
  persistDir = mkdtempSync(join(tmpdir(), "edgecart-admin-browser-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const envDir = join(persistDir, "env");
  writeTestDevVars(envDir, {
    BETTER_AUTH_SECRET: betterAuthSecret,
    BETTER_AUTH_URL: baseUrl,
    TRUSTED_ORIGINS: baseUrl,
    GIFT_CARD_ENCRYPTION_KEY: giftCardEncryptionKey,
  });
  previewConfigPath = writeIsolatedPreviewConfig({ persistDir, envDir });
  console.log("• migrating the admin browser test database");
  applyMigrations({ local: true, persistDir, dir: "drizzle/migrations" });

  console.log("• seeding the admin browser store and catalog");
  executeSql(staticSeedSql, "seed-admin.sql");

  console.log("• starting the built admin app for sign-up");
  startDevServer(port);
  await waitForServer(baseUrl);

  console.log("• creating a Better Auth user through the HTTP sign-up route");
  const signUpResponse = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      email: ownerEmail,
      password: ownerPassword,
      name: "Admin E2E",
    }),
  });
  const signUpBody = await signUpResponse.text();
  assert.equal(
    signUpResponse.status,
    200,
    `sign-up failed: ${signUpBody}`
  );

  await stopDevServer();

  console.log("• verifying the email and seeding the owner membership");
  executeSql(memberSeedSql, "seed-admin-member.sql");

  console.log(`• starting the admin server on ${baseUrl}`);
  startDevServer(port);
  await waitForServer(baseUrl);

  console.log("• launching Chrome");
  browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  // The app has no favicon route; satisfy Chrome's optional icon request so
  // it does not emit an unrelated resource console error.
  await context.route("**/favicon.ico", (route) =>
    route.fulfill({ status: 204 })
  );
  const page = await context.newPage();
  const { issues, flush: flushMonitor, stats: monitorStats } = monitor(
    page,
    new URL(baseUrl).origin
  );
  const alertDialogAutoAccept = installAlertDialogAutoAccept(page);
  dialogs = alertDialogAutoAccept.messages;
  stopAlertDialogAutoAccept = alertDialogAutoAccept.stop;

  console.log("• checking unauthenticated /admin redirects to /login");
  await page.goto(`${baseUrl}/admin`, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.pathname === "/login", {
    timeout: 15_000,
  });
  await page.getByText("Sign in to your account", { exact: true }).waitFor();

  console.log("• signing in through the login form");
  await page.locator("#email").fill(ownerEmail);
  await page.locator('input[name="password"]').fill(ownerPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin", {
    timeout: 20_000,
  });
  await page
    .getByRole("heading", { name: "Dashboard", exact: true })
    .waitFor({ timeout: 20_000 });

  console.log("• checking grouped admin navigation can collapse and expand");
  const ordersLink = page.getByRole("link", { name: "Orders", exact: true });
  const commerceTrigger = page.getByRole("button", {
    name: "Commerce",
    exact: true,
  });
  await commerceTrigger.waitFor();
  const groupFontSize = await commerceTrigger.evaluate(
    (element) => getComputedStyle(element).fontSize
  );
  assert.equal(groupFontSize, "14px");
  assert.ok(
    (await page.getByRole("separator").count()) >= 4,
    "admin navigation groups should be separated by dividers"
  );
  const storefrontLink = page.getByRole("link", {
    name: "Open storefront",
    exact: true,
  });
  await storefrontLink.waitFor();
  assert.equal(await storefrontLink.getAttribute("href"), "/");
  assert.equal(await storefrontLink.getAttribute("target"), "_blank");
  assert.equal(
    await page.getByRole("button", { name: "Online Store", exact: true }).count(),
    0
  );
  assert.equal(
    await page.getByRole("link", { name: "Plugin registry", exact: true }).count(),
    0,
    "ordinary merchants should not see the platform plugin registry"
  );
  assert.equal(
    await page.getByRole("link", { name: "Marketplace", exact: true }).count(),
    0,
    "marketplace should be reached from Settings, not the sidebar"
  );
  await page.getByRole("link", { name: "Discount rules", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Checkout rules", exact: true }).count(),
    0,
    "checkout rules should be reached from Settings, not the sidebar"
  );

  console.log("• checking sidebar header/footer and main header align on one row");
  const chromeLayout = await page.evaluate(() => {
    const sidebarHeader = document
      .querySelector('[data-slot="admin-sidebar-header"]')
      ?.getBoundingClientRect();
    const sidebarFooter = document
      .querySelector('[data-slot="admin-sidebar-footer"]')
      ?.getBoundingClientRect();
    const mainHeader = document
      .querySelector('[data-slot="admin-header"]')
      ?.getBoundingClientRect();
    return {
      sidebarHeader: sidebarHeader
        ? { height: sidebarHeader.height, bottom: sidebarHeader.bottom }
        : null,
      sidebarFooter: sidebarFooter
        ? { height: sidebarFooter.height, bottom: sidebarFooter.bottom }
        : null,
      mainHeader: mainHeader
        ? { height: mainHeader.height, bottom: mainHeader.bottom }
        : null,
    };
  });
  assert.ok(chromeLayout.sidebarHeader, "sidebar header should exist");
  assert.ok(chromeLayout.sidebarFooter, "sidebar footer should exist");
  assert.ok(chromeLayout.mainHeader, "main header should exist");
  assert.equal(chromeLayout.sidebarHeader.height, 64);
  assert.equal(chromeLayout.sidebarFooter.height, 64);
  assert.equal(chromeLayout.mainHeader.height, 64);
  assert.ok(
    Math.abs(
      chromeLayout.sidebarHeader.bottom - chromeLayout.mainHeader.bottom
    ) <= 0.5,
    "sidebar header divider should align with main header divider"
  );

  console.log("• checking admin header theme, language, and settings controls");
  const themeToggle = page.locator('[data-slot="theme-toggle"]');
  await themeToggle.waitFor();
  const initiallyDark = await page
    .locator("html")
    .evaluate((element) => element.classList.contains("dark"));
  await themeToggle.click();
  await page.waitForFunction(
    (wasDark) =>
      document.documentElement.classList.contains("dark") !== wasDark,
    initiallyDark
  );
  await themeToggle.click();
  await page.waitForFunction(
    (wasDark) =>
      document.documentElement.classList.contains("dark") === wasDark,
    initiallyDark
  );
  const languageSelect = page.getByRole("combobox", {
    name: "Language",
    exact: true,
  });
  await languageSelect.waitFor();
  await page.waitForFunction(() => {
    const text = document
      .querySelector('[aria-label="Language"]')
      ?.textContent?.trim();
    return Boolean(text && text.length > 0);
  });
  const initialLanguage = (await languageSelect.innerText())
    .trim()
    .toLowerCase()
    .startsWith("fr")
    ? "fr-FR"
    : "en-US";
  const alternateLanguage =
    initialLanguage === "fr-FR" ? "en-US" : "fr-FR";
  await languageSelect.click();
  const languageOptions = page.getByRole("option");
  await languageOptions.first().waitFor();
  assert.ok(
    (await languageOptions.count()) >= 2,
    "language select should expose both store locales"
  );
  await languageOptions
    .filter({ hasText: alternateLanguage.toUpperCase() })
    .click();
  await page.waitForFunction(
    (expected) => document.documentElement.lang === expected,
    alternateLanguage
  );
  assert.match(
    await page.evaluate(() => document.cookie),
    new RegExp(`edgecart_locale=${alternateLanguage}`)
  );
  await selectLanguage(page, initialLanguage);
  await page.waitForFunction(
    (expected) => document.documentElement.lang === expected,
    initialLanguage
  );

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/admin/settings" ||
      url.pathname === "/admin/settings/"
  );
  await page
    .getByRole("heading", { name: "Settings", exact: true })
    .waitFor();
  const settingsDestinations = [
    ["Store settings", "/admin/settings/store"],
    ["Themes", "/admin/themes"],
    ["Shipping & tax", "/admin/fulfillment"],
    ["Custom data", "/admin/settings/custom-data"],
    ["Storage", "/admin/settings/storage"],
    ["Marketplace", "/admin/marketplace"],
    ["Checkout rules", "/admin/checkout-rules"],
  ];
  for (const [label, path] of settingsDestinations) {
    await page.getByRole("link", { name: label, exact: true }).click();
    await page.waitForURL(
      (url) => url.pathname === path || url.pathname === `${path}/`
    );
    const backLink = page.getByRole("link", {
      name: "Back to settings",
      exact: true,
    });
    await backLink.waitFor();
    await backLink.click();
    await page.waitForURL(
      (url) =>
        url.pathname === "/admin/settings" ||
        url.pathname === "/admin/settings/"
    );
    await page
      .getByRole("heading", { name: "Settings", exact: true })
      .waitFor();
  }
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin");
  await page
    .getByRole("heading", { name: "Dashboard", exact: true })
    .waitFor();

  await page.getByRole("link", { name: "Discount rules", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin/discount-rules");
  await page
    .getByRole("heading", { name: "Discount rules", exact: true })
    .waitFor();
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin");
  await page
    .getByRole("heading", { name: "Dashboard", exact: true })
    .waitFor();

  await ordersLink.waitFor({ state: "visible" });
  await commerceTrigger.click();
  await ordersLink.waitFor({ state: "hidden" });
  await commerceTrigger.click();
  await ordersLink.waitFor({ state: "visible" });

  console.log("• checking dashboard default currency and multi-currency revenue breakdown");
  await page.getByText("Revenue by currency", { exact: true }).waitFor();
  const revenueCard = page
    .locator('[data-slot="card"]')
    .filter({ hasText: "Revenue (USD)" })
    .first();
  await revenueCard.waitFor();
  const revenueCardText = await revenueCard.innerText();
  assert.match(revenueCardText, /\$50\.00/);
  assert.match(revenueCardText, /Default currency/);
  const breakdownCard = page
    .locator('[data-slot="card"]')
    .filter({ hasText: "Revenue by currency" })
    .first();
  await breakdownCard.waitFor();
  const usdBreakdown = breakdownCard
    .locator("button[aria-pressed]")
    .filter({ hasText: "USD" });
  await usdBreakdown.waitFor();
  const usdBreakdownText = await usdBreakdown.innerText();
  assert.match(usdBreakdownText, /Default/);
  assert.match(usdBreakdownText, /\$50\.00/);
  assert.match(usdBreakdownText, /prior \$0\.00/);
  const eurBreakdown = breakdownCard
    .locator("button[aria-pressed]")
    .filter({ hasText: "EUR" });
  await eurBreakdown.waitFor();
  const eurBreakdownText = await eurBreakdown.innerText();
  assert.match(eurBreakdownText, /€70\.00/);
  assert.match(eurBreakdownText, /prior €0\.00/);
  const chartCurrency = breakdownCard.getByLabel("Chart currency", {
    exact: true,
  });
  await chartCurrency.waitFor();
  await chooseSelect(chartCurrency, "EUR");
  await breakdownCard
    .getByText("Last 14 days · EUR", { exact: true })
    .waitFor();

  console.log("• creating product, category and store metafield definitions in Custom data");
  await openAdminSettings(page, "Custom data");
  await page.waitForURL(
    (url) => url.pathname === "/admin/settings/custom-data"
  );
  await page
    .getByRole("heading", { name: "Custom data", exact: true })
    .waitFor();
  const productDefinitionRow = await createMetafieldDefinition(page, {
    ownerType: "product",
    namespace: "specs",
    key: "material",
    name: "Material",
    visibility: "public",
  });
  await productDefinitionRow
    .getByText("public", { exact: true })
    .waitFor();
  await createMetafieldDefinition(page, {
    ownerType: "category",
    namespace: "details",
    key: "badge",
    name: "Badge",
  });
  await createMetafieldDefinition(page, {
    ownerType: "store",
    namespace: "branding",
    key: "slogan",
    name: "Slogan",
  });

  console.log("• editing the product and saving a metafield value");
  await page.goto(`${baseUrl}/admin/products/${productId}`, {
    waitUntil: "networkidle",
  });
  await page
    .getByRole("heading", { name: "Admin E2E Tee", exact: true })
    .waitFor();
  const detailsForm = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save product" }) });
  await detailsForm
    .locator("textarea")
    .fill("Updated in admin browser E2E.");
  await detailsForm.getByRole("button", { name: "Save product" }).click();
  await page.getByText("Product saved.", { exact: true }).waitFor();

  const materialInput = page.getByLabel("Material", { exact: true });
  await materialInput.waitFor();
  await materialInput.fill("Organic cotton");
  await page.getByRole("button", { name: "Save metafields" }).click();
  await page.getByText("Metafields saved.", { exact: true }).waitFor();

  console.log("• reloading the product page to confirm persisted values");
  await page.reload({ waitUntil: "networkidle" });
  await page
    .getByRole("heading", { name: "Admin E2E Tee", exact: true })
    .waitFor();
  await waitForInputValue(
    page.getByLabel("Material", { exact: true }),
    "Organic cotton"
  );
  assert.equal(
    await page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Save product" }) })
      .locator("textarea")
      .inputValue(),
    "Updated in admin browser E2E."
  );

  console.log("• creating a category and saving a category metafield");
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin/categories");
  await page
    .getByRole("heading", { name: "Catalog structure", exact: true })
    .waitFor();
  const categorySection = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Categories", exact: true }),
  });
  await categorySection.getByLabel("Name", { exact: true }).fill("Apparel");
  await categorySection.getByRole("button", { name: "Add" }).click();
  await categorySection.getByText("Apparel", { exact: true }).waitFor();
  await categorySection
    .getByRole("button", { name: "Edit Apparel" })
    .click();
  const categoryDialog = page.getByRole("dialog");
  await categoryDialog
    .getByRole("heading", { name: "Edit category" })
    .waitFor();
  const categoryBadgeInput = categoryDialog.getByLabel("Badge", {
    exact: true,
  });
  await categoryBadgeInput.waitFor();
  await categoryBadgeInput.fill("New arrival");
  await categoryDialog
    .getByRole("button", { name: "Save metafields" })
    .click();
  await categoryDialog
    .getByText("Metafields saved.", { exact: true })
    .waitFor();
  await categoryDialog.getByRole("button", { name: "Cancel" }).click();
  await categoryDialog.waitFor({ state: "hidden" });

  console.log("• reloading the catalog to confirm the category metafield persisted");
  await page.reload({ waitUntil: "networkidle" });
  await page
    .getByRole("heading", { name: "Catalog structure", exact: true })
    .waitFor();
  await categorySection.getByText("Apparel", { exact: true }).waitFor();
  await categorySection
    .getByRole("button", { name: "Edit Apparel" })
    .click();
  const reloadedCategoryDialog = page.getByRole("dialog");
  await reloadedCategoryDialog
    .getByRole("heading", { name: "Edit category" })
    .waitFor();
  await waitForInputValue(
    reloadedCategoryDialog.getByLabel("Badge", { exact: true }),
    "New arrival"
  );
  await reloadedCategoryDialog
    .getByRole("button", { name: "Cancel" })
    .click();
  await reloadedCategoryDialog.waitFor({ state: "hidden" });

  console.log("• saving a store metafield and reloading to confirm persistence");
  await openAdminSettings(page, "Store settings");
  await page.waitForURL((url) => url.pathname === "/admin/settings/store");
  await page
    .getByRole("heading", { name: "Store settings", exact: true })
    .waitFor();
  const sloganInput = page.getByLabel("Slogan", { exact: true });
  await sloganInput.waitFor();
  await sloganInput.fill("Always here");
  await page.getByRole("button", { name: "Save metafields" }).click();
  await page.getByText("Metafields saved.", { exact: true }).waitFor();
  await page.reload({ waitUntil: "networkidle" });
  await page
    .getByRole("heading", { name: "Store settings", exact: true })
    .waitFor();
  await waitForInputValue(
    page.getByLabel("Slogan", { exact: true }),
    "Always here"
  );

  console.log("• checking dirty store metafield navigation guard");
  await page.getByLabel("Slogan", { exact: true }).fill("Unsaved slogan");
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin/categories");
  await page
    .getByRole("heading", { name: "Catalog structure", exact: true })
    .waitFor();
  assert.ok(
    dialogs.some((message) =>
      message.includes(
        "Discard unsaved metafield changes and leave store settings?"
      )
    ),
    "dirty store metafield navigation should prompt before leaving"
  );

  console.log("• adding, editing and deleting a customer address");
  await page
    .getByRole("link", { name: "Customers", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/admin/customers");
  await page
    .getByRole("heading", { name: "Customers", exact: true, level: 1 })
    .waitFor();
  console.log("• creating and deleting a customer from the list action");
  await page.getByRole("button", { name: "New customer" }).click();
  const createCustomerDialog = page.getByRole("dialog");
  await createCustomerDialog
    .getByRole("heading", { name: "New customer" })
    .waitFor();
  await createCustomerDialog
    .getByLabel("Email", { exact: true })
    .fill("temp-browser@example.net");
  await createCustomerDialog
    .getByLabel("First name", { exact: true })
    .fill("Temp");
  await createCustomerDialog
    .getByLabel("Last name", { exact: true })
    .fill("Customer");
  await createCustomerDialog
    .getByRole("button", { name: "Create customer" })
    .click();
  await createCustomerDialog.waitFor({ state: "hidden" });
  const tempCustomerRow = page
    .locator("tr")
    .filter({ hasText: "temp-browser@example.net" });
  await tempCustomerRow.waitFor();
  await tempCustomerRow
    .getByRole("button", { name: "Delete customer" })
    .click();
  await tempCustomerRow.waitFor({ state: "detached" });

  const aliceRow = page
    .locator("tr")
    .filter({ hasText: "alice@example.com" });
  await aliceRow.waitFor();
  await aliceRow.getByRole("button", { name: "Edit customer" }).click();
  const customerDialog = page.getByRole("dialog");
  await customerDialog
    .getByRole("heading", { name: "Edit customer" })
    .waitFor();
  await customerDialog.getByText(/No saved addresses yet/).first().waitFor();
  await customerDialog.getByRole("button", { name: "Add address" }).click();
  await customerDialog
    .getByRole("heading", { name: "New address" })
    .waitFor();
  const newAddressForm = customerDialog
    .locator("form")
    .filter({ hasText: "New address" });
  await newAddressForm
    .getByLabel("Address label", { exact: true })
    .fill("Home");
  await newAddressForm.getByLabel(/^First name/).fill("Alice");
  await newAddressForm.getByLabel(/^Last name/).fill("Buyer");
  await newAddressForm.getByLabel(/^Address line 1/).fill("42 Market St");
  await newAddressForm.getByLabel(/^City/).fill("San Francisco");
  await newAddressForm.getByLabel(/^Province/).fill("CA");
  await newAddressForm.getByLabel(/^Postal code/).fill("94105");
  await newAddressForm.getByLabel(/^Country code/).fill("US");
  await newAddressForm.getByLabel(/^Phone/).fill("+1 415 555 0100");
  await newAddressForm
    .getByRole("checkbox", { name: "Default shipping", exact: true })
    .check();
  await newAddressForm
    .getByRole("checkbox", { name: "Default billing", exact: true })
    .check();
  await newAddressForm
    .getByRole("button", { name: "Add address" })
    .click();
  const addedAddressLabel =
    "Home — 42 Market St, San Francisco, CA, 94105, US";
  await customerDialog
    .locator("ul > li")
    .filter({ hasText: addedAddressLabel })
    .waitFor();
  await customerDialog
    .getByText("Default shipping", { exact: true })
    .waitFor();
  await customerDialog
    .getByText("Default billing", { exact: true })
    .waitFor();
  await customerDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await customerDialog.waitFor({ state: "hidden" });

  console.log("• reloading to confirm the customer address persisted, then editing and deleting it");
  await page.reload({ waitUntil: "networkidle" });
  await page
    .getByRole("heading", { name: "Customers", exact: true, level: 1 })
    .waitFor();
  await page
    .locator("tr")
    .filter({ hasText: "alice@example.com" })
    .getByRole("button", { name: "Edit customer" })
    .click();
  const reopenedCustomerDialog = page.getByRole("dialog");
  await reopenedCustomerDialog
    .getByRole("heading", { name: "Edit customer" })
    .waitFor();
  await reopenedCustomerDialog
    .locator("ul > li")
    .filter({ hasText: addedAddressLabel })
    .waitFor();
  await reopenedCustomerDialog
    .getByRole("button", { name: /^Edit Home/ })
    .click();
  await reopenedCustomerDialog
    .getByRole("heading", { name: "Edit address" })
    .waitFor();
  const editAddressForm = reopenedCustomerDialog
    .locator("form")
    .filter({ hasText: "Edit address" });
  await editAddressForm.getByLabel(/^Address line 1/).fill("99 Broadway");
  await editAddressForm.getByLabel(/^City/).fill("Oakland");
  await editAddressForm
    .getByRole("button", { name: "Save address" })
    .click();
  const editedAddressLabel =
    "Home — 99 Broadway, Oakland, CA, 94105, US";
  await reopenedCustomerDialog
    .locator("ul > li")
    .filter({ hasText: editedAddressLabel })
    .waitFor();
  await reopenedCustomerDialog
    .getByRole("button", { name: /^Delete Home/ })
    .click();
  await reopenedCustomerDialog.getByText(/No saved addresses yet/).first().waitFor();
  await reopenedCustomerDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await reopenedCustomerDialog.waitFor({ state: "hidden" });

  console.log("• creating, renaming and managing a customer group");
  await page.getByRole("link", { name: "Groups", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === "/admin/customers/groups"
  );
  await page
    .getByRole("heading", { name: "Groups", exact: true, level: 1 })
    .waitFor();
  await page.getByRole("button", { name: "New group" }).click();
  const createGroupDialog = page.getByRole("dialog");
  await createGroupDialog
    .getByRole("heading", { name: "New group" })
    .waitFor();
  await createGroupDialog.getByLabel("Name", { exact: true }).fill("VIP E2E");
  await createGroupDialog
    .getByRole("button", { name: "Create group" })
    .click();
  await createGroupDialog.waitFor({ state: "hidden" });
  const createGroupRow = page
    .locator("tr")
    .filter({ hasText: "VIP E2E" });
  await createGroupRow.getByText("VIP E2E", { exact: true }).waitFor();
  await createGroupRow.getByText("0 members", { exact: true }).waitFor();
  await createGroupRow
    .getByRole("button", { name: "Rename VIP E2E" })
    .click();
  await page.getByLabel("New name for VIP E2E").fill("VIP Group E2E");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const groupRow = page
    .locator("tr")
    .filter({ hasText: "VIP Group E2E" });
  await groupRow.getByText("VIP Group E2E", { exact: true }).waitFor();
  await groupRow.getByText("0 members", { exact: true }).waitFor();
  await groupRow
    .getByRole("button", { name: "Manage members of VIP Group E2E" })
    .click();
  const membersDialog = page.getByRole("dialog");
  await membersDialog
    .getByRole("heading", { name: "Manage group members" })
    .waitFor();
  await membersDialog.getByText(/VIP Group E2E · 0 members/).waitFor();
  await membersDialog
    .getByText("No customers in this group yet. Add customers below.")
    .waitFor();
  await membersDialog
    .getByPlaceholder("Search customers by email or name")
    .fill("alice@example.com");
  const addAliceButton = membersDialog.getByRole("button", {
    name: "Add Alice Buyer to VIP Group E2E",
  });
  await addAliceButton.waitFor();
  await addAliceButton.click();
  await membersDialog
    .getByRole("button", { name: "Remove Alice Buyer from VIP Group E2E" })
    .waitFor();
  await membersDialog.getByText(/VIP Group E2E · 1 member/).waitFor();
  await membersDialog.getByRole("button", { name: "Done" }).click();
  await membersDialog.waitFor({ state: "hidden" });
  await groupRow.getByText("1 member", { exact: true }).waitFor();

  console.log("• checking customer groups in customer insights");
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/admin/customers" ||
      url.pathname === "/admin/customers/"
  );
  await page
    .locator("tr")
    .filter({ hasText: "alice@example.com" })
    .getByRole("button", { name: "Edit customer" })
    .click();
  const customerGroupDialog = page.getByRole("dialog");
  await customerGroupDialog
    .getByRole("heading", { name: "Edit customer" })
    .waitFor();
  await customerGroupDialog
    .getByRole("heading", { name: "Groups", exact: true })
    .waitFor();
  await customerGroupDialog
    .getByText("VIP Group E2E", { exact: true })
    .waitFor();
  await customerGroupDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await customerGroupDialog.waitFor({ state: "hidden" });

  await page.getByRole("link", { name: "Groups", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === "/admin/customers/groups"
  );
  const groupRowWithMember = page
    .locator("tr")
    .filter({ hasText: "VIP Group E2E" });
  await groupRowWithMember.getByText("1 member", { exact: true }).waitFor();
  await groupRowWithMember
    .getByRole("button", { name: "Manage members of VIP Group E2E" })
    .click();
  const removeMembersDialog = page.getByRole("dialog");
  await removeMembersDialog
    .getByRole("button", { name: "Remove Alice Buyer from VIP Group E2E" })
    .click();
  await removeMembersDialog
    .getByText("No customers in this group yet. Add customers below.")
    .waitFor();
  await removeMembersDialog.getByText(/VIP Group E2E · 0 members/).waitFor();
  await removeMembersDialog.getByRole("button", { name: "Done" }).click();
  await removeMembersDialog.waitFor({ state: "hidden" });
  await page
    .locator("tr")
    .filter({ hasText: "VIP Group E2E" })
    .getByText("0 members", { exact: true })
    .waitFor();

  console.log("• creating a customer segment, previewing and viewing matching members");
  await page.getByRole("link", { name: "Segments", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === "/admin/customers/segments"
  );
  await page
    .getByRole("heading", { name: "Customer segments", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "New segment" }).click();
  const segmentDialog = page.getByRole("dialog");
  await segmentDialog
    .getByRole("heading", { name: "New customer segment" })
    .waitFor();
  await segmentDialog
    .getByLabel("Name", { exact: true })
    .fill("Example Customers");
  await segmentDialog
    .getByLabel("Description", { exact: true })
    .fill("Buyers at example.com");
  await chooseSelect(
    segmentDialog.getByLabel("Rule field", { exact: true }),
    "Email (customer.email)"
  );
  await chooseSelect(
    segmentDialog.getByLabel("Rule operator", { exact: true }),
    "contains (contains)"
  );
  await segmentDialog
    .getByLabel("Rule value", { exact: true })
    .fill("@example.com");
  await segmentDialog
    .getByRole("button", { name: "Preview matching count" })
    .click();
  await segmentDialog.getByText(/1 matching customer/).waitFor();
  await segmentDialog.getByText("Alice Buyer", { exact: true }).waitFor();
  assert.equal(
    await segmentDialog.getByText(/Bob Other/).count(),
    0,
    "non-matching customer should not be in preview sample"
  );
  await segmentDialog
    .getByRole("button", { name: "Create segment" })
    .click();
  await segmentDialog.waitFor({ state: "hidden" });
  const segmentTableRow = page
    .locator("tr")
    .filter({ hasText: "Example Customers" });
  await segmentTableRow.waitFor();
  await segmentTableRow
    .getByText("Buyers at example.com", { exact: true })
    .waitFor();
  await segmentTableRow
    .getByRole("button", { name: "View members of Example Customers" })
    .click();
  const segmentMembersSection = page.locator("section").filter({
    has: page.getByRole("heading", {
      name: "Members of Example Customers",
      exact: true,
    }),
  });
  await segmentMembersSection.waitFor();
  await segmentMembersSection
    .getByText("Alice Buyer", { exact: true })
    .waitFor();
  await segmentMembersSection
    .getByText("alice@example.com", { exact: true })
    .waitFor();
  assert.equal(
    await segmentMembersSection.getByText("Bob Other", { exact: true }).count(),
    0,
    "segment members should exclude non-matching customer"
  );

  console.log("• creating a draft order, adding an item and shipping");
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin/orders");
  await page
    .getByRole("heading", { name: "Orders", exact: true })
    .waitFor();
  await page.getByRole("tab", { name: "Drafts" }).click();
  await waitFor(
    () => new URL(page.url()).searchParams.get("view") === "drafts",
    "drafts tab URL"
  );
  await page.getByRole("button", { name: "New draft" }).click();
  const draftDialog = page.getByRole("dialog");
  await draftDialog
    .getByRole("heading", { name: "New draft order" })
    .waitFor();
  await draftDialog
    .getByLabel("Customer email", { exact: true })
    .fill("draft-buyer@example.com");
  await chooseSelect(
    draftDialog.getByLabel("Sales channel", { exact: true }),
    "Storefront"
  );
  await chooseSelect(
    draftDialog.getByLabel("Region", { exact: true }),
    "US · USD"
  );
  assert.equal(
    (
      await draftDialog.locator('input[maxlength="3"]').inputValue()
    ).toLowerCase(),
    "usd"
  );
  await draftDialog.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL((url) =>
    /^\/admin\/orders\/drafts\/[^/]+$/.test(url.pathname)
  );
  const draftId = new URL(page.url()).pathname.split("/").pop();
  assert.ok(draftId && draftId !== "drafts", "draft id should be present");
  await page
    .getByRole("heading", { name: /^Draft #\d+$/ })
    .waitFor();
  await page.getByText("draft-buyer@example.com").first().waitFor();

  await page.locator('input[placeholder^="var_"]').fill(variantId);
  await page.getByRole("button", { name: "Add by id" }).click();
  await page.getByText("Admin E2E Tee", { exact: true }).first().waitFor();
  await page.getByText("$49.00").first().waitFor();

  const shippingAddressForm = page.locator("form").filter({
    has: page.getByRole("heading", { name: "Shipping address" }),
  });
  await shippingAddressForm.locator('input[name="firstName"]').fill("Draft");
  await shippingAddressForm.locator('input[name="lastName"]').fill("Buyer");
  await shippingAddressForm
    .locator('input[name="address1"]')
    .fill("1 Main St");
  await shippingAddressForm.locator('input[name="city"]').fill("Austin");
  await shippingAddressForm.locator('input[name="province"]').fill("TX");
  await shippingAddressForm.locator('input[name="postalCode"]').fill("78701");
  await shippingAddressForm.locator('input[name="countryCode"]').fill("US");
  const [addressResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/orders/drafts/${draftId}` &&
        response.request().method() === "POST"
    ),
    shippingAddressForm
      .getByRole("button", { name: "Save address" })
      .click(),
  ]);
  assert.equal(addressResponse.status(), 200, "shipping address should save");
  await waitFor(
    () =>
      shippingAddressForm
        .getByRole("button", { name: "Save address" })
        .isEnabled(),
    "shipping address form to settle"
  );

  const customShippingForm = page.locator("form").filter({
    has: page.getByRole("button", { name: "Set custom" }),
  });
  await customShippingForm
    .getByLabel("Custom name", { exact: true })
    .fill("Express E2E");
  await customShippingForm
    .getByLabel("Amount", { exact: true })
    .fill("12.50");
  await customShippingForm.getByRole("button", { name: "Set custom" }).click();
  await page.getByText("Express E2E").first().waitFor();
  await page.getByText("$12.50").first().waitFor();
  await page.getByText("$61.50").first().waitFor();

  console.log("• converting the draft with manual payment");
  await page.getByRole("button", { name: "Convert to order" }).click();
  const convertDialog = page.getByRole("dialog");
  await convertDialog
    .getByRole("heading", { name: "Convert draft" })
    .waitFor();
  assert.equal(
    await convertDialog.getByRole("radio").first().isChecked(),
    true,
    "manual payment is selected by default"
  );
  await convertDialog
    .getByRole("button", { name: "Convert to order" })
    .click();
  await page.waitForURL((url) =>
    /^\/admin\/orders\/[^/]+$/.test(url.pathname)
  );
  const orderId = new URL(page.url()).pathname.split("/").pop();
  assert.ok(orderId && orderId !== "drafts", "order id should be present");
  await page.getByRole("heading", { name: /^Order #\d+$/ }).waitFor();
  await page.getByText("draft-buyer@example.com").first().waitFor();
  await page.getByText("Version 1", { exact: true }).waitFor();
  await page.getByText("Payment: captured", { exact: true }).waitFor();
  await page.getByText("completed", { exact: true }).first().waitFor();
  await page.getByText("$61.50").first().waitFor();

  console.log("• editing the order, confirming, and checking the new version");
  await page.getByRole("button", { name: "Edit order" }).click();
  await page
    .getByRole("heading", { name: "Editing order", exact: true })
    .waitFor();
  await page.getByText("staged on v1").waitFor();
  const editRow = page
    .locator("tr")
    .filter({ has: page.getByRole("button", { name: "Update" }) })
    .filter({ hasText: "Admin E2E Tee" });
  await editRow.waitFor();
  await editRow.locator("input").fill("2");
  await editRow.getByRole("button", { name: "Update" }).click();
  await page.getByText(/1 staged action/).waitFor();
  await page.getByText("$110.50").first().waitFor();
  await page.getByRole("button", { name: "Confirm edit" }).click();
  await page
    .getByText(/Edit confirmed\. Order #\d+ is now version 2/)
    .waitFor();
  await page.getByText("Version 2", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Edit order" }).waitFor();
  await page
    .getByRole("heading", { name: "Editing order", exact: true })
    .waitFor({ state: "hidden" });
  await page.getByText("$110.50").first().waitFor();
  await page.getByText("$98.00").first().waitFor();

  console.log("• staging and canceling another order edit");
  await page.getByRole("button", { name: "Edit order" }).click();
  await page
    .getByRole("heading", { name: "Editing order", exact: true })
    .waitFor();
  await page.getByText("staged on v2").waitFor();
  const cancelRow = page
    .locator("tr")
    .filter({ has: page.getByRole("button", { name: "Update" }) })
    .filter({ hasText: "Admin E2E Tee" });
  await cancelRow.waitFor();
  await cancelRow.locator("input").fill("3");
  await cancelRow.getByRole("button", { name: "Update" }).click();
  await page.getByText("$159.50").first().waitFor();
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await page
    .getByText("Edit canceled. The order was not changed.", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Edit order" }).waitFor();
  await page
    .getByRole("heading", { name: "Editing order", exact: true })
    .waitFor({ state: "hidden" });
  await page.getByText("Version 2", { exact: true }).waitFor();
  await page.getByText("$110.50").first().waitFor();

  console.log("• issuing and revealing a gift card");
  await page.getByRole("link", { name: "Gift cards", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/admin/gift-cards");
  await page
    .getByRole("heading", { name: "Gift cards", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Issue gift card" }).click();
  const issueDialog = page.getByRole("dialog");
  await issueDialog
    .getByRole("heading", { name: "Issue gift card" })
    .waitFor();
  await issueDialog.getByLabel("Amount").fill("25.00");
  await chooseSelect(
    issueDialog.getByLabel("Currency", { exact: true }),
    "USD (default)"
  );
  await issueDialog.getByRole("button", { name: "Issue card" }).click();
  const issuedCodeLocator = issueDialog.locator("code").first();
  await issuedCodeLocator.waitFor({ timeout: 15_000 });
  const issuedCode = (await issuedCodeLocator.innerText()).trim();
  assert.match(issuedCode, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  await issueDialog.getByRole("button", { name: "Done" }).click();
  await issueDialog.waitFor({ state: "hidden" });

  const last4 = issuedCode.replace(/-/g, "").slice(-4);
  const cardRow = page.locator("tbody tr").filter({ hasText: last4 });
  await cardRow.waitFor();
  const cardRowText = await cardRow.innerText();
  assert.match(cardRowText, /active/);
  assert.match(cardRowText, /\$25\.00/);
  await cardRow.getByRole("button", { name: "Open" }).click();
  const detailDialog = page.getByRole("dialog");
  await detailDialog
    .getByRole("heading", { name: new RegExp(last4) })
    .waitFor();
  await detailDialog.getByRole("button", { name: "Reveal code" }).click();
  const revealedCodeLocator = detailDialog.locator("code").first();
  await revealedCodeLocator.waitFor();
  const revealedCode = (await revealedCodeLocator.innerText()).trim();
  assert.equal(revealedCode, issuedCode, "revealed code should match issued code");

  console.log("• disabling and re-enabling the gift card");
  await detailDialog.getByRole("button", { name: "Disable card" }).click();
  await detailDialog
    .getByRole("button", { name: "Enable card" })
    .waitFor();
  await detailDialog.getByText(/disabled ·/).waitFor();
  await detailDialog.getByRole("button", { name: "Enable card" }).click();
  await detailDialog
    .getByRole("button", { name: "Disable card" })
    .waitFor();
  await detailDialog.getByRole("button", { name: "Close" }).click();
  await detailDialog.waitFor({ state: "hidden" });
  await page
    .locator("tbody tr")
    .filter({ hasText: last4 })
    .getByText("active", { exact: true })
    .waitFor();

  assert.ok(
    dialogs.some((message) => message.includes("Apply this edit")),
    "confirm edit should prompt for confirmation"
  );
  assert.ok(
    dialogs.some((message) => message.includes("Cancel this edit")),
    "cancel edit should prompt for confirmation"
  );

  await page.waitForLoadState("networkidle").catch(() => {});
  await flushMonitor();
  assert.ok(
    monitorStats.expectedPluginFailures > 0,
    "the local /api/plugins kernel fallback should have been observed"
  );
  assert.deepEqual(
    issues,
    [],
    `browser reported page, console, asset or API issues:\n${issues.join("\n")}`
  );
  console.log(
    `• monitor ok (allowlisted /api/plugins fallback: ${monitorStats.expectedPluginFailures} API, ${monitorStats.expectedPluginConsoleErrors} console; allowlisted inactive edit 404: ${monitorStats.expectedNoActiveEdit404s} API, ${monitorStats.expectedNoActiveEditConsoleErrors} console)`
  );

  console.log("admin browser flow ok");
} catch (error) {
  if (serverLogs) {
    console.error("--- recent admin server logs ---");
    console.error(serverLogs.slice(-4_000));
  }
  throw error;
} finally {
  await stopAlertDialogAutoAccept?.();
  await browser?.close().catch(() => {});
  await stopDevServer();
  removeIsolatedPreviewConfig(previewConfigPath);
  if (persistDir) {
    rmSync(persistDir, { recursive: true, force: true });
  }
}
