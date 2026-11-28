#!/usr/bin/env node
/**
 * EdgeCart plugin CLI (plain ESM, no build step).
 *
 * Commands:
 *   keygen   [--out key.json]
 *   validate <manifest.json>
 *   publish  <manifest.json> <bundle.js> --endpoint <url> --api-key <key>
 *            --private-key <base64>
 *
 * `validate` and `publish` re-exec Node with `--experimental-strip-types` so
 * they can import the TypeScript plugin SDK directly. Secrets (API keys and
 * private keys) are never printed; keygen output is the only place a private
 * key is written, either to stdout or to a 0600 file.
 */
import { spawnSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
const STRIP_TYPES_FLAG = "--experimental-strip-types";

const USAGE = `EdgeCart plugin CLI

Usage:
  edgecart-plugin keygen [--out key.json]
  edgecart-plugin validate <manifest.json>
  edgecart-plugin publish <manifest.json> <bundle.js> \\
    --endpoint https://plugins.example.com --api-key ec_sk_... \\
    --private-key <base64 PKCS8 Ed25519>

Commands:
  keygen     Generate an Ed25519 keypair (base64 SPKI public key,
             base64 PKCS8 private key). Writes 0600 with --out.
  validate   Parse a manifest with the plugin SDK and print its id,
             version and trust hash.
  publish    Sign a bundle and POST it to /v1/releases on the endpoint.`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      flags.help = true;
      continue;
    }
    if (argument.startsWith("--")) {
      const name = argument.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[name] = true;
      } else {
        flags[name] = next;
        index += 1;
      }
      continue;
    }
    positional.push(argument);
  }
  return { positional, flags };
}

function requireFlag(flags, name, command) {
  const value = flags[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${command} requires --${name}`);
  }
  return value;
}

async function loadSdk() {
  // The SDK is TypeScript; callers run under --experimental-strip-types.
  return await import(
    new URL("../../plugin-sdk/src/manifest.ts", import.meta.url).href
  );
}

async function readManifest(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new Error(`Cannot read manifest: ${path}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Manifest is not valid JSON: ${path}`);
  }
  const sdk = await loadSdk();
  return sdk.parsePluginManifest(parsed);
}

async function keygen(flags) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyBase64 = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  const privateKeyBase64 = privateKey
    .export({ type: "pkcs8", format: "der" })
    .toString("base64");
  const payload = JSON.stringify(
    { publicKey: publicKeyBase64, privateKey: privateKeyBase64 },
    null,
    2
  );

  const out = flags.out;
  if (typeof out === "string" && out.length > 0) {
    await writeFile(out, `${payload}\n`, { mode: 0o600 });
    // writeFile's `mode` only applies when the file is created. Tighten an
    // existing file (or the umask result) explicitly before logging success.
    await chmod(out, 0o600);
    // The path is safe to log; the key material is not.
    console.log(`Wrote Ed25519 keypair to ${out}`);
    return 0;
  }
  console.log(payload);
  return 0;
}

async function validate(positional) {
  const manifestPath = positional[1];
  if (!manifestPath) {
    throw new Error("validate requires <manifest.json>");
  }
  try {
    const manifest = await readManifest(manifestPath);
    const sdk = await loadSdk();
    const trustHash = await sdk.computePluginTrustHash(manifest);
    console.log(`id: ${manifest.id}`);
    console.log(`version: ${manifest.version}`);
    console.log(`trust_hash: ${trustHash}`);
    return 0;
  } catch (error) {
    console.error(
      `Invalid manifest: ${error instanceof Error ? error.message : String(error)}`
    );
    return 1;
  }
}

async function publish(positional, flags) {
  const manifestPath = positional[1];
  const bundlePath = positional[2];
  if (!manifestPath || !bundlePath) {
    throw new Error(
      "publish requires <manifest.json> <bundle.js> and --endpoint, --api-key, --private-key"
    );
  }
  const endpoint = requireFlag(flags, "endpoint", "publish").replace(
    /\/+$/,
    ""
  );
  let parsedEndpoint;
  try {
    // Validate the URL shape without printing it (it is not secret).
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error("--endpoint must be an absolute URL");
  }
  const localDevelopmentHost =
    parsedEndpoint.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsedEndpoint.hostname);
  if (parsedEndpoint.protocol !== "https:" && !localDevelopmentHost) {
    throw new Error(
      "--endpoint must use HTTPS; the publisher API key is sent as a bearer token"
    );
  }
  const apiKey = requireFlag(flags, "api-key", "publish");
  const privateKeyBase64 = requireFlag(flags, "private-key", "publish");

  const manifest = await readManifest(manifestPath);
  const sdk = await loadSdk();
  const trustHash = await sdk.computePluginTrustHash(manifest);

  let bundle;
  try {
    bundle = await readFile(bundlePath);
  } catch {
    throw new Error(`Cannot read bundle: ${bundlePath}`);
  }
  if (bundle.byteLength > MAX_BUNDLE_BYTES) {
    throw new Error(`Bundle exceeds ${MAX_BUNDLE_BYTES} bytes`);
  }
  const bundleHash = createHash("sha256").update(bundle).digest("hex");
  const payload = `${manifest.id}@${manifest.version}\n${trustHash}\n${bundleHash}`;

  let privateKey;
  try {
    privateKey = createPrivateKey({
      key: Buffer.from(privateKeyBase64, "base64"),
      format: "der",
      type: "pkcs8",
    });
  } catch {
    throw new Error("--private-key must be a base64 PKCS8 Ed25519 key");
  }
  const signature = sign(
    null,
    Buffer.from(payload, "utf8"),
    privateKey
  ).toString("base64");

  const response = await fetch(`${endpoint}/v1/releases`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      manifest,
      bundle_base64: bundle.toString("base64"),
      signature,
    }),
  });

  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const message =
      body?.error?.message ?? text.slice(0, 300) ?? "no response body";
    // Never echo the API key or private key on failure.
    console.error(`Publish failed (${response.status}): ${message}`);
    return 1;
  }

  const release = body?.plugin_release;
  if (!release) {
    console.error("Publish failed: response did not include plugin_release");
    return 1;
  }
  console.log(
    `Published ${release.plugin_id}@${release.version} (${release.id}) review_status=${release.review_status}`
  );
  return 0;
}

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];

  if (!command || command === "help" || flags.help) {
    console.log(USAGE);
    return command ? 0 : 1;
  }

  if (command === "keygen") {
    return await keygen(flags);
  }

  if (command === "validate" || command === "publish") {
    const alreadyStripped =
      process.execArgv.includes(STRIP_TYPES_FLAG) ||
      (process.env.NODE_OPTIONS ?? "").includes(STRIP_TYPES_FLAG);
    if (!alreadyStripped) {
      const result = spawnSync(
        process.execPath,
        [
          STRIP_TYPES_FLAG,
          fileURLToPath(import.meta.url),
          ...process.argv.slice(2),
        ],
        { stdio: "inherit" }
      );
      if (result.error) {
        console.error(
          `Failed to start Node with ${STRIP_TYPES_FLAG}: ${result.error.message}`
        );
        return 1;
      }
      return result.status ?? 1;
    }
    return command === "validate"
      ? await validate(positional)
      : await publish(positional, flags);
  }

  console.error(`Unknown command: ${command}`);
  console.error(USAGE);
  return 1;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
