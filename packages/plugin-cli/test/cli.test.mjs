import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(
  new URL("../bin/edgecart-plugin.mjs", import.meta.url)
);

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    ...options,
  });
}

test("keygen writes a 0600 keypair even over an existing world-readable file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgecart-plugin-cli-"));
  const output = join(directory, "key.json");
  await writeFile(output, "old", { mode: 0o644 });
  await chmod(output, 0o644);

  const result = run(["keygen", "--out", output]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(await readFile(output, "utf8"));
  assert.match(parsed.publicKey, /^[A-Za-z0-9+/]+=*$/);
  assert.match(parsed.privateKey, /^[A-Za-z0-9+/]+=*$/);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
});

test("publish rejects plaintext HTTP endpoints", () => {
  const result = run([
    "publish",
    "missing-manifest.json",
    "missing-bundle.js",
    "--endpoint",
    "http://plugins.example.com",
    "--api-key",
    "test",
    "--private-key",
    "test",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /HTTPS/);
});

test("validate parses a manifest and prints its trust hash", async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgecart-plugin-cli-"));
  const manifestPath = join(directory, "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "acme.cli",
      name: "Acme CLI",
      version: "1.0.0",
      runtime: "sandboxed",
      capabilities: ["discounts:propose"],
      hooks: ["cart:calculate"],
    })
  );

  const result = run(["validate", manifestPath], { timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /id: acme\.cli/);
  assert.match(result.stdout, /trust_hash: [a-f0-9]{64}/);
});
