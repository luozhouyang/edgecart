import { readFileSync, readdirSync, statSync } from "node:fs";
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
  if (rel.startsWith("packages/theme-")) {
    if (/from\s+["']@edgecart\/plugin(?:-[^"']+)?["']/.test(text)) {
      errors.push(`${rel}: theme packages must not import @edgecart/plugin-*`);
    }
  }
  if (rel.startsWith("packages/infra/")) {
    if (/from\s+["']@edgecart\/[^"']+["']/.test(text)) {
      errors.push(`${rel}: infra must not import any @edgecart/* package`);
    }
  }
}

for (const dir of [
  "packages/theme-sdk",
  "packages/theme-package",
  "packages/theme-runtime",
  "packages/theme-renderer",
  "packages/theme-cli",
  "packages/infra",
]) {
  try {
    walk(join(root, dir, "src"));
  } catch {
    // Package not created yet.
  }
}

try {
  const json = JSON.parse(
    readFileSync(join(root, "packages/infra/package.json"), "utf8")
  );
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ]) {
    for (const name of Object.keys(json[section] ?? {})) {
      if (name.startsWith("@edgecart/")) {
        errors.push(
          `packages/infra/package.json: infra must not depend on ${name}`
        );
      }
    }
  }
} catch {}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("package boundaries ok");
