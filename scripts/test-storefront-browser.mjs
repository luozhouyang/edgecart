import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const seedSql = `
INSERT INTO store (id, name, handle, domain, description, status, timezone, default_region_id)
VALUES ('${storeId}', 'Browser Store', 'browser-store', '127.0.0.1', 'Browser test storefront', 'active', 'UTC', 'reg_e2e');

INSERT INTO region (id, store_id, name, currency_code)
VALUES ('reg_e2e', '${storeId}', 'US', 'usd');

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
  page.on("requestfailed", (request) => {
    if (/\.(?:js|css)(?:\?|$)/.test(request.url())) {
      issues.push(
        `requestfailed: ${request.url()} (${request.failure()?.errorText})`
      );
    }
  });
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      /\.(?:js|css)(?:\?|$)/.test(response.url())
    ) {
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
      wranglerConfig,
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
