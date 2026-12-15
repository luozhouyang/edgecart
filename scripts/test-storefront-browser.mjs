import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

/**
 * Browser hydration smoke test for the production storefront bundle.
 *
 * Builds on the route-level SSR suites by running real Chrome against the
 * built Worker: client routing, hydrated search, hydrated head updates, and
 * console/hydration errors are checked in a browser context.
 *
 * Run with `pnpm test:browser`. Set `CHROME_PATH` to use a specific Chrome.
 */

const repoRoot = resolve(import.meta.dirname, "..");
const wranglerConfig = "dist/server/wrangler.json";
const storeId = "str_e2e";
const localizedLocale = "fr-FR";
const localizedTitle = "Sweat capuche hydratant";
const localizedDescription =
  "Un sweat confortable pour le test navigateur.";
const giftCardCode = "E2E1-2345-6789-ABCD";
const giftCardLast4 = giftCardCode.replace(/[\s-]/g, "").slice(-4);
const giftCardCodeHash = createHash("sha256")
  .update(
    `${storeId}:${giftCardCode.replace(/[\s-]/g, "").toUpperCase()}`
  )
  .digest("hex");

const seedSql = `
INSERT INTO store (id, name, handle, domain, description, status, timezone, default_region_id)
VALUES ('${storeId}', 'Browser Store', 'browser-store', '127.0.0.1', 'Browser test storefront', 'active', 'UTC', 'reg_e2e');

INSERT INTO region (id, store_id, name, currency_code)
VALUES ('reg_e2e', '${storeId}', 'US', 'usd');

INSERT INTO store_currency (id, store_id, currency_code, is_default)
VALUES ('scur_e2e', '${storeId}', 'usd', 1);

INSERT INTO sales_channel (id, store_id, name)
VALUES ('sc_e2e', '${storeId}', 'Storefront');

INSERT INTO store_member (id, store_id, user_id, role)
VALUES ('stmem_e2e', '${storeId}', 'user_e2e_owner', 'owner');

INSERT INTO product (id, store_id, title, handle, description, status)
VALUES ('prod_e2e', '${storeId}', 'Hydration Hoodie', 'hydration-hoodie', 'A product used by the browser test.', 'published');

INSERT INTO product_variant (id, store_id, product_id, title, manage_inventory)
VALUES ('var_e2e', '${storeId}', 'prod_e2e', 'Default', 0);

INSERT INTO price_set (id, store_id) VALUES ('pset_e2e', '${storeId}');

INSERT INTO product_variant_price_set (variant_id, price_set_id)
VALUES ('var_e2e', 'pset_e2e');

INSERT INTO price (id, store_id, price_set_id, currency_code, amount)
VALUES ('price_e2e', '${storeId}', 'pset_e2e', 'usd', 4900);

INSERT INTO product_sales_channel (product_id, sales_channel_id)
VALUES ('prod_e2e', 'sc_e2e');

INSERT INTO store_locale (id, store_id, locale_code, is_default)
VALUES
  ('loc_e2e_en', '${storeId}', 'en', 1),
  ('loc_e2e_fr', '${storeId}', '${localizedLocale}', 0);

-- Digital fulfillment keeps the checkout flow on the zero-total path without
-- requiring shipping options.
INSERT INTO inventory_item (id, store_id, sku, title, requires_shipping)
VALUES ('inv_e2e_digital', '${storeId}', 'E2E-DIGITAL', 'Digital delivery', 0);

INSERT INTO product_variant_inventory_item (
  variant_id, inventory_item_id, required_quantity
)
VALUES ('var_e2e', 'inv_e2e_digital', 1);

INSERT INTO translation (id, store_id, entity_type, entity_id, locale, field, value)
VALUES
  ('tr_e2e_fr_title', '${storeId}', 'product', 'prod_e2e', '${localizedLocale}', 'title', '${localizedTitle}'),
  ('tr_e2e_fr_description', '${storeId}', 'product', 'prod_e2e', '${localizedLocale}', 'description', '${localizedDescription}');

-- The admin API normally builds localized search documents with translations;
-- this browser test seeds the equivalent rows directly.
INSERT INTO product_search_doc (store_id, product_id, locale)
VALUES ('${storeId}', 'prod_e2e', '${localizedLocale}');

INSERT INTO product_search_doc_content (rowid, title, subtitle, description, handle)
SELECT d.id, '${localizedTitle}', '', '${localizedDescription}', 'hydration-hoodie'
FROM product_search_doc d
WHERE d.store_id = '${storeId}'
  AND d.product_id = 'prod_e2e'
  AND d.locale = '${localizedLocale}';

INSERT INTO product_search_localized (rowid, title, subtitle, description, handle)
SELECT c.rowid, c.title, c.subtitle, c.description, c.handle
FROM product_search_doc_content c
JOIN product_search_doc d ON d.id = c.rowid
WHERE d.store_id = '${storeId}'
  AND d.product_id = 'prod_e2e'
  AND d.locale = '${localizedLocale}';

INSERT INTO metafield_definition (
  id, store_id, owner_type, namespace, key, name, type, storefront_visibility
)
VALUES
  ('mfdef_e2e_public', '${storeId}', 'product', 'specs', 'material', 'Material', 'single_line_text', 'public'),
  ('mfdef_e2e_private', '${storeId}', 'product', 'internal', 'note', 'Internal note', 'single_line_text', 'none');

INSERT INTO metafield (id, store_id, definition_id, owner_type, owner_id, value)
VALUES
  ('mf_e2e_public', '${storeId}', 'mfdef_e2e_public', 'product', 'prod_e2e', '"cotton"'),
  ('mf_e2e_private', '${storeId}', 'mfdef_e2e_private', 'product', 'prod_e2e', '"do not expose"');

INSERT INTO gift_card (
  id, store_id, code_hash, code_last4, currency_code, initial_amount, balance, status
)
VALUES (
  'gc_e2e', '${storeId}', '${giftCardCodeHash}', '${giftCardLast4}', 'usd', 5000, 5000, 'active'
);

INSERT INTO gift_card_transaction (
  id, store_id, gift_card_id, type, amount, balance_after
)
VALUES ('gctx_e2e_issue', '${storeId}', 'gc_e2e', 'issue', 5000, 5000);
`;

function wrangler(args, options = {}) {
  return execFileSync(
    "pnpm",
    ["--filter", "edgecart", "exec", "wrangler", ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: options.stdio ?? "pipe",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    }
  );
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

async function waitForServer(baseUrl, logs) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
    } catch {
      // The dev server is still starting.
    }
    await delay(250);
  }
  throw new Error(
    `storefront server did not become ready\n\n${logs.slice(-4_000)}`
  );
}

function monitor(page) {
  const issues = [];
  page.on("pageerror", (error) => {
    issues.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    const text = message.text();
    if (/hydrat|did not match|server rendered html/i.test(text)) {
      issues.push(`${message.type()}: ${text}`);
      return;
    }
    if (
      message.type() === "error" &&
      !text.includes("Failed to load resource")
    ) {
      issues.push(`console: ${text}`);
    }
  });
  // Only local app assets are checked here: importing the checkout chunk
  // starts Stripe's background script preload, which aborts cleanly when the
  // zero-total flow navigates to the order confirmation page.
  const isLocalAsset = (url) => {
    if (!/\.(?:js|css)(?:\?|$)/.test(url)) return false;
    try {
      return new URL(url).origin === new URL(page.url()).origin;
    } catch {
      return false;
    }
  };
  page.on("requestfailed", (request) => {
    if (isLocalAsset(request.url())) {
      issues.push(
        `requestfailed: ${request.url()} (${request.failure()?.errorText})`
      );
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && isLocalAsset(response.url())) {
      issues.push(`asset ${response.status()}: ${response.url()}`);
    }
  });
  return issues;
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

async function stopDevServer(server) {
  if (!server || server.exitCode !== null) return;
  server.kill("SIGTERM");
  const deadline = Date.now() + 3_000;
  while (server.exitCode === null && Date.now() < deadline) {
    await delay(100);
  }
  if (server.exitCode === null) server.kill("SIGKILL");
}

function queryD1(sql) {
  const output = wrangler([
    "d1",
    "execute",
    "edgecart",
    "--local",
    "--persist-to",
    persistDir,
    "-c",
    wranglerConfig,
    "--json",
    "--command",
    sql,
  ]);
  const start = output.indexOf("[");
  assert.notEqual(start, -1, `unexpected wrangler d1 output: ${output}`);
  const parsed = JSON.parse(output.slice(start));
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  return entries.flatMap((entry) => entry.results ?? []);
}

function writeIsolatedDevConfig(directory) {
  const sourcePath = resolve(repoRoot, "apps/edgecart", wranglerConfig);
  const sourceDir = resolve(sourcePath, "..");
  const config = JSON.parse(readFileSync(sourcePath, "utf8"));
  delete config.configPath;
  delete config.userConfigPath;
  // The built config binds the optional plugin kernel Worker. The storefront
  // falls back to no plugin hooks when that binding is absent, so strip it for
  // this self-contained single-Worker run instead of requiring a second dev
  // server.
  delete config.services;
  if (typeof config.main === "string") {
    config.main = resolve(sourceDir, config.main);
  }
  if (typeof config.assets?.directory === "string") {
    config.assets.directory = resolve(sourceDir, config.assets.directory);
  }
  for (const database of config.d1_databases ?? []) {
    if (typeof database.migrations_dir === "string") {
      database.migrations_dir = resolve(sourceDir, database.migrations_dir);
    }
  }
  const configPath = join(directory, "wrangler.e2e.json");
  writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  return configPath;
}

const persistDir = mkdtempSync(join(tmpdir(), "edgecart-browser-"));
let devServer = null;
let browser = null;

try {
  console.log("• migrating the browser test database");
  wrangler(
    [
      "d1",
      "migrations",
      "apply",
      "edgecart",
      "--local",
      "--persist-to",
      persistDir,
      "-c",
      wranglerConfig,
    ],
    { stdio: "ignore" }
  );

  console.log("• seeding the browser test catalog");
  const seedFile = join(persistDir, "seed.sql");
  writeFileSync(seedFile, seedSql, "utf8");
  wrangler(
    [
      "d1",
      "execute",
      "edgecart",
      "--local",
      "--persist-to",
      persistDir,
      "-c",
      wranglerConfig,
      "--file",
      seedFile,
    ],
    { stdio: "ignore" }
  );

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const devConfigPath = writeIsolatedDevConfig(persistDir);
  console.log(`• starting the built storefront on ${baseUrl}`);
  devServer = spawn(
    "pnpm",
    [
      "--filter",
      "edgecart",
      "exec",
      "wrangler",
      "dev",
      "-c",
      devConfigPath,
      "--local",
      "--persist-to",
      persistDir,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let logs = "";
  devServer.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  devServer.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });
  await waitForServer(baseUrl, logs);

  console.log("• launching Chrome");
  browser = await launchBrowser();
  const page = await browser.newPage();
  const issues = monitor(page);

  console.log("• checking SSR document and hydration");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  assert.equal(await page.title(), "Browser Store — Shop");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  assert.ok(
    await page.getByText("Hydration Hoodie").first().isVisible(),
    "the server-rendered product is visible"
  );
  assert.ok(
    await page.getByText("$49.00").first().isVisible(),
    "the server-rendered product price is visible"
  );

  console.log("• checking client-side routing");
  await page.evaluate(() => {
    window.__edgecartHydrated = true;
  });
  await page.getByRole("link", { name: "Hydration Hoodie" }).first().click();
  await page.waitForURL("**/products/hydration-hoodie");
  await page
    .getByText("A product used by the browser test.")
    .waitFor({ timeout: 10_000 });
  assert.equal(
    await page.evaluate(() => window.__edgecartHydrated),
    true,
    "the same JavaScript context handled the navigation (no full reload)"
  );
  assert.equal(await page.title(), "Hydration Hoodie — Shop");

  console.log("• checking hydrated search");
  await page.goBack();
  await page.waitForURL(`${baseUrl}/`);
  await page.getByPlaceholder("Search products").fill("missing");
  await page.getByPlaceholder("Search products").press("Enter");
  await page
    .getByText('No products match "missing".')
    .waitFor({ timeout: 10_000 });

  console.log("• checking the SSR 404 route");
  const notFound = await page.goto(`${baseUrl}/products/does-not-exist`, {
    waitUntil: "networkidle",
  });
  assert.equal(notFound?.status(), 404);
  assert.equal(await page.title(), "Product not found — Shop");
  await page.getByText("Page not found").waitFor({ timeout: 10_000 });

  console.log("• checking localized search, fallback, and translated product");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const productApiRequests = [];
  const trackProductRequest = (request) => {
    if (request.url().includes("/api/store/products")) {
      productApiRequests.push({
        url: request.url(),
        localeHeader: request.headers()["x-medusa-locale"] ?? null,
      });
    }
  };
  page.on("request", trackProductRequest);
  await page.getByLabel("Language").selectOption(localizedLocale);
  await page.waitForFunction(
    (locale) => document.documentElement.lang === locale,
    localizedLocale
  );
  await page
    .getByRole("heading", { name: localizedTitle, level: 3 })
    .first()
    .waitFor({ timeout: 10_000 });

  const searchInput = page.getByPlaceholder("Search products");
  const searchWithLocale = async (query) => {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/store/products") &&
        new URL(response.url()).searchParams.get("q") === query &&
        response.request().method() === "GET"
    );
    await searchInput.fill(query);
    await searchInput.press("Enter");
    const response = await responsePromise;
    assert.equal(response.status(), 200);
    assert.equal(
      response.request().headers()["x-medusa-locale"],
      localizedLocale,
      'search request for "' + query + '" carries x-medusa-locale'
    );
    const body = await response.json();
    assert.equal(
      body.count,
      1,
      'localized search "' + query + '" returns one product'
    );
    assert.equal(body.products[0]?.title, localizedTitle);
    assert.equal(body.products[0]?.description, localizedDescription);
    await page
      .getByRole("heading", { name: localizedTitle, level: 3 })
      .first()
      .waitFor({ timeout: 10_000 });
  };
  await searchWithLocale("sweat");
  await searchWithLocale("browser");
  assert.ok(
    productApiRequests.some(
      (request) =>
        request.url.includes("q=sweat") &&
        request.localeHeader === localizedLocale
    ),
    "storefront search sent the selected locale header"
  );
  page.off("request", trackProductRequest);

  await page
    .getByRole("link", { name: new RegExp(localizedTitle) })
    .first()
    .click();
  await page.waitForURL("**/products/hydration-hoodie");
  await page
    .getByRole("heading", { level: 1, name: localizedTitle })
    .waitFor({ timeout: 10_000 });
  await page.getByText(localizedDescription).waitFor({ timeout: 10_000 });
  assert.equal(await page.title(), localizedTitle + " — Shop");
  assert.equal(
    await page.locator("html").getAttribute("lang"),
    localizedLocale
  );

  console.log("• checking public metafields and localized search APIs");
  const apiResults = await page.evaluate(async (locale) => {
    const configResponse = await fetch("/api/storefront-config");
    const config = await configResponse.json();
    const baseHeaders = { "x-publishable-api-key": config.publishableKey };
    const get = async (path, extraHeaders = {}) => {
      const response = await fetch(path, {
        headers: { ...baseHeaders, ...extraHeaders },
      });
      return { status: response.status, body: await response.json() };
    };
    return {
      configStatus: configResponse.status,
      supportedLocales: config.supportedLocales,
      localizedQuery: await get(
        "/api/store/products?q=sweat&locale=" + locale + "&regionId=reg_e2e"
      ),
      localizedHeader: await get(
        "/api/store/products?q=sweat&regionId=reg_e2e",
        { "x-medusa-locale": locale }
      ),
      fallbackQuery: await get(
        "/api/store/products?q=browser&locale=" + locale + "&regionId=reg_e2e"
      ),
      baseSearch: await get("/api/store/products?q=sweat&regionId=reg_e2e"),
      productList: await get(
        "/api/store/products?handle=hydration-hoodie&locale=" + locale + "&regionId=reg_e2e"
      ),
      productGet: await get(
        "/api/store/products/prod_e2e?locale=" + locale + "&regionId=reg_e2e"
      ),
    };
  }, localizedLocale);
  assert.equal(apiResults.configStatus, 200);
  assert.deepEqual(apiResults.supportedLocales, ["en", localizedLocale]);
  for (const [label, result] of [
    ["localized query", apiResults.localizedQuery],
    ["localized header", apiResults.localizedHeader],
    ["base fallback", apiResults.fallbackQuery],
  ]) {
    assert.equal(result.status, 200, label + " status");
    assert.equal(result.body.count, 1, label + " count");
    assert.equal(result.body.products[0]?.title, localizedTitle, label);
    assert.equal(
      result.body.products[0]?.description,
      localizedDescription,
      label
    );
  }
  assert.equal(apiResults.baseSearch.status, 200);
  assert.equal(
    apiResults.baseSearch.body.count,
    0,
    "the French keyword is absent from the base search index"
  );
  assert.equal(apiResults.productList.status, 200);
  assert.equal(apiResults.productGet.status, 200);
  assert.equal(apiResults.productGet.body.product?.title, localizedTitle);
  for (const [label, product] of [
    ["product list", apiResults.productList.body.products[0]],
    ["product get", apiResults.productGet.body.product],
  ]) {
    assert.equal(product?.metafields["specs.material"], "cotton", label);
    assert.equal(
      Object.hasOwn(product.metafields, "internal.note"),
      false,
      label + " hides private metafields"
    );
    assert.equal(
      JSON.stringify(product).includes("do not expose"),
      false,
      label + " does not leak the private value"
    );
  }

  console.log("• checking gift-card apply/remove and zero-total checkout");
  await page.getByLabel("Language").selectOption("en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  await page
    .getByRole("heading", { level: 1, name: "Hydration Hoodie" })
    .waitFor({ timeout: 10_000 });
  await page.getByRole("button", { name: "Add to cart" }).click();
  await page
    .getByRole("button", { name: "Added" })
    .waitFor({ timeout: 10_000 });
  await page.getByRole("link", { name: "View cart" }).click();
  await page.waitForURL("**/cart");
  await page
    .getByRole("heading", { name: "Your cart" })
    .waitFor({ timeout: 10_000 });
  assert.equal(await page.title(), "Cart");
  assert.ok(
    await page.getByText("Hydration Hoodie").first().isVisible(),
    "the cart lists the added product"
  );

  const amountDue = page
    .locator("dl > div")
    .filter({ hasText: "Amount due" })
    .locator("dd");
  const giftCodeInput = page.getByPlaceholder("Gift card code");
  const applyGiftCard = async () => {
    const form = page.locator("form").filter({ has: giftCodeInput });
    await giftCodeInput.fill(giftCardCode);
    await form.getByRole("button", { name: "Apply" }).click();
    await page
      .getByText("Gift card ending in " + giftCardLast4)
      .waitFor({ timeout: 10_000 });
  };

  await applyGiftCard();
  assert.ok(
    await page.getByRole("button", { name: "Remove gift card" }).isVisible(),
    "the applied gift card can be removed"
  );
  assert.equal((await amountDue.textContent())?.trim(), "$0.00");

  await page.getByRole("button", { name: "Remove gift card" }).click();
  await page
    .getByText("Gift card ending in " + giftCardLast4)
    .waitFor({ state: "detached", timeout: 10_000 });
  await page
    .getByText("Amount due")
    .first()
    .waitFor({ state: "detached", timeout: 10_000 });

  await applyGiftCard();
  assert.equal((await amountDue.textContent())?.trim(), "$0.00");

  await page.getByRole("link", { name: "Checkout" }).click();
  await page.waitForURL("**/checkout");
  await page
    .getByRole("heading", { name: "Checkout" })
    .waitFor({ timeout: 10_000 });
  assert.equal((await amountDue.textContent())?.trim(), "$0.00");
  await page.getByPlaceholder("Email").fill("buyer@example.com");
  await page.getByPlaceholder("First name").fill("Ada");
  await page.getByPlaceholder("Last name").fill("Lovelace");
  await page.getByPlaceholder("Address", { exact: true }).fill("1 Test Street");
  await page.getByPlaceholder("City").fill("Testville");
  await page.getByPlaceholder("State / Province").fill("CA");
  await page.getByPlaceholder("Postal code").fill("94105");
  const countryInput = page.getByPlaceholder("Country (ISO 2)");
  if ((await countryInput.count()) > 0) {
    await countryInput.fill("US");
  } else {
    await page.locator("select[required]").selectOption("US");
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(
    (url) => url.pathname.startsWith("/order/order_"),
    { timeout: 20_000 }
  );

  const orderId = new URL(page.url()).pathname.split("/").pop();
  assert.ok(orderId?.startsWith("order_"), "checkout redirected to the order");
  assert.equal(await page.title(), "Order confirmation");
  await page
    .getByRole("heading", { name: /Thank you — order #\d+/ })
    .waitFor({ timeout: 10_000 });
  await page
    .getByText(/Ordered with buyer@example\.com\./)
    .waitFor({ timeout: 10_000 });
  assert.ok(
    await page.getByText("Paid.").first().isVisible(),
    "the order is marked paid"
  );
  assert.ok(
    await page.getByText("Hydration Hoodie").first().isVisible(),
    "the order lists the purchased product"
  );

  const orderCheck = await page.evaluate(async (id) => {
    const config = await (await fetch("/api/storefront-config")).json();
    const token = sessionStorage.getItem(
      "edgecart:storefront:order-token:" + id
    );
    const response = await fetch("/api/store/orders/" + id, {
      headers: {
        "x-publishable-api-key": config.publishableKey,
        ...(token ? { "x-guest-token": token } : {}),
      },
    });
    return {
      status: response.status,
      hasToken: Boolean(token),
      body: await response.json(),
    };
  }, orderId);
  assert.equal(orderCheck.status, 200);
  assert.equal(orderCheck.hasToken, true);
  assert.equal(orderCheck.body.order?.id, orderId);
  assert.equal(orderCheck.body.order?.email, "buyer@example.com");
  assert.equal(orderCheck.body.order?.total, 4900);
  assert.equal(orderCheck.body.order?.paymentStatus, "captured");
  assert.equal(orderCheck.body.order?.items[0]?.title, "Hydration Hoodie");

  await stopDevServer(devServer);
  devServer = null;
  const tenderRows = queryD1(
    'SELECT o.id AS order_id, o.payment_status AS payment_status, ' +
      "p.provider_id AS provider_id, p.amount AS payment_amount, " +
      "gc.balance AS gift_card_balance, tx.type AS tx_type, " +
      "tx.amount AS tx_amount " +
      'FROM "order" AS o ' +
      "JOIN payment_collection AS pc ON pc.order_id = o.id " +
      "JOIN payment AS p ON p.payment_collection_id = pc.id " +
      "  AND p.provider_id = 'gift_card' AND p.canceled_at IS NULL " +
      "JOIN gift_card_transaction AS tx ON tx.payment_id = p.id " +
      "JOIN gift_card AS gc ON gc.id = tx.gift_card_id " +
      "WHERE o.id = '" + orderId + "' AND tx.type = 'redeem'"
  );
  assert.equal(tenderRows.length, 1, "one gift-card tender backs the order");
  assert.equal(tenderRows[0].order_id, orderId);
  assert.equal(tenderRows[0].payment_status, "captured");
  assert.equal(tenderRows[0].provider_id, "gift_card");
  assert.equal(tenderRows[0].payment_amount, 4900);
  assert.equal(tenderRows[0].tx_type, "redeem");
  assert.equal(tenderRows[0].tx_amount, -4900);
  assert.equal(tenderRows[0].gift_card_balance, 100);

  assert.deepEqual(
    issues,
    [],
    `browser reported hydration or console issues:\n${issues.join("\n")}`
  );

  console.log("browser hydration ok");
} finally {
  await browser?.close().catch(() => {});
  if (devServer && devServer.exitCode === null) {
    devServer.kill("SIGTERM");
    await delay(500);
    if (devServer.exitCode === null) devServer.kill("SIGKILL");
  }
  rmSync(persistDir, { recursive: true, force: true });
}
