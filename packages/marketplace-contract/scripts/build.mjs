import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const dist = join(packageRoot, "dist");

function run(command, args, env = {}) {
  execFileSync(command, args, {
    cwd: packageRoot,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
}

try {
  rmSync(dist, { recursive: true, force: true });
  run("node", ["scripts/build-dts-input.mjs"]);
  run("pnpm", ["exec", "vp", "pack"]);
  run("pnpm", ["exec", "vp", "pack"], { PACK_TARGET: "dts" });
  run("node", ["scripts/finalize-release.mjs"]);
  run("node", ["scripts/check-dist.mjs"]);
} catch (error) {
  // Never leave a partially built publishable artifact behind.
  rmSync(dist, { recursive: true, force: true });
  throw error;
}
