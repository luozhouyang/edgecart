import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(
  new URL("../bin/edgecart-theme.mjs", import.meta.url)
);
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STARTER = join(REPO_ROOT, "examples", "themes", "starter");

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("validate accepts the starter theme", () => {
  const result = run(["validate", STARTER]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /acme\.starter/);
  assert.match(result.stdout, /trust_hash: [a-f0-9]{64}/);
});

test("pack creates a zip that validate accepts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgecart-theme-cli-"));
  const output = join(directory, "theme.zip");

  const pack = run(["pack", STARTER, "-o", output]);
  assert.equal(pack.status, 0, pack.stderr);
  assert.match(pack.stdout, /Wrote/);

  const validate = run(["validate", output]);
  assert.equal(validate.status, 0, validate.stderr);
  assert.match(validate.stdout, /acme\.starter/);
});

test("validate rejects a theme without a manifest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgecart-theme-cli-"));
  await mkdir(join(directory, "templates"), { recursive: true });
  await mkdir(join(directory, "assets"), { recursive: true });
  await writeFile(
    join(directory, "templates", "index.json"),
    JSON.stringify({ key: "index", sections: [] })
  );
  await writeFile(join(directory, "assets", "theme.css"), "body {}\n");

  const result = run(["validate", directory]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /MISSING_MANIFEST/);
});
