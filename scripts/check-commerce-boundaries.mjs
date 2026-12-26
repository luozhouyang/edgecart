#!/usr/bin/env node
/**
 * Enforces the commerce package graph.
 *
 * - every workspace dependency is declared exactly as the approved DAG allows;
 * - split packages never import the compatibility facade;
 * - cross-package imports use the package entrypoint (no `/src/` deep paths);
 * - relative imports stay inside the package;
 * - third-party imports are declared in the package manifest;
 * - no import cycles within a package;
 * - the facade contains only its re-export shims.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(root, "packages");
const FACADE = "@edgecart/commerce";

const ALLOWED = {
  "@edgecart/commerce-core": ["@edgecart/contract"],
  "@edgecart/commerce-sales": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-catalog": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/commerce-sales",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-observability": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-cart": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/commerce-catalog",
    "@edgecart/commerce-sales",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-storefront": [
    "@edgecart/commerce-core",
    "@edgecart/commerce-catalog",
    "@edgecart/commerce-sales",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-orders": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/commerce-cart",
    "@edgecart/commerce-observability",
    "@edgecart/commerce-sales",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-payments": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/commerce-cart",
    "@edgecart/commerce-observability",
    "@edgecart/commerce-orders",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-order-changes": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/commerce-catalog",
    "@edgecart/commerce-sales",
    "@edgecart/commerce-observability",
    "@edgecart/commerce-payments",
    "@edgecart/contract",
  ],
  "@edgecart/commerce-rules": [
    "@edgecart/api-schemas",
    "@edgecart/commerce-core",
    "@edgecart/contract",
  ],
};
const FACADE_DEPS = [
  "@edgecart/commerce-cart",
  "@edgecart/commerce-catalog",
  "@edgecart/commerce-core",
  "@edgecart/commerce-observability",
  "@edgecart/commerce-order-changes",
  "@edgecart/commerce-orders",
  "@edgecart/commerce-payments",
  "@edgecart/commerce-sales",
  "@edgecart/commerce-storefront",
];

const expectedPackageNames = new Set([FACADE, ...Object.keys(ALLOWED)]);
const errors = [];
const fail = (message) => errors.push(message);

function readPackage(dir) {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (entry.endsWith(".ts")) files.push(path);
  }
  return files;
}

function importsOf(text) {
  const specifiers = new Set();
  // Restrict matches to import/export statements; raw SQL also contains
  // `from "order"` and must not be treated as a module dependency.
  for (const match of text.matchAll(
    /^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm
  )) {
    specifiers.add(match[1]);
  }
  for (const match of text.matchAll(
    /^\s*import\s*["']([^"']+)["']/gm
  )) {
    specifiers.add(match[1]);
  }
  return specifiers;
}

function packageNameOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function resolveRelative(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = specifier.endsWith(".ts")
    ? [base]
    : [base, `${base}.ts`, join(base, "index.ts")];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // keep trying
    }
  }
  return null;
}

function findCycle(graph) {
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  let cycle = null;
  const visit = (node) => {
    if (cycle) return;
    if (visiting.has(node)) {
      cycle = [...stack.slice(stack.indexOf(node)), node];
      return;
    }
    if (visited.has(node)) return;
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) ?? []) visit(next);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };
  for (const node of graph.keys()) visit(node);
  return cycle;
}

const packageDirs = readdirSync(packagesDir)
  .filter((name) => name.startsWith("commerce"))
  .map((name) => join(packagesDir, name))
  .filter((dir) => {
    try {
      return statSync(join(dir, "package.json")).isFile();
    } catch {
      return false;
    }
  })
  .sort();

const seenNames = new Set();
for (const pkgDir of packageDirs) {
  const manifest = readPackage(pkgDir);
  const name = manifest.name;
  const dirName = relative(packagesDir, pkgDir);
  if (!expectedPackageNames.has(name)) {
    fail(`${dirName}: unexpected package name ${name}`);
    continue;
  }
  seenNames.add(name);
  if (`@edgecart/${dirName}` !== name) {
    fail(`${dirName}: directory does not match package name ${name}`);
  }

  const workspaceDeps = Object.keys(manifest.dependencies ?? {})
    .filter((dep) => dep.startsWith("@edgecart/"))
    .sort();
  const expectedDeps = name === FACADE ? [...FACADE_DEPS].sort() : [...(ALLOWED[name] ?? [])].sort();
  if (JSON.stringify(workspaceDeps) !== JSON.stringify(expectedDeps)) {
    fail(
      `${name}: workspace dependencies [${workspaceDeps.join(", ")}] do not match [${expectedDeps.join(", ")}]`
    );
  }

  const allowedExports =
    name === FACADE
      ? [".", "./schema", "./currency"]
      : name === "@edgecart/commerce-core"
        ? [".", "./schema", "./customer-stats-sql"]
        : ["."];
  const actualExports = Object.keys(manifest.exports ?? {}).sort();
  if (JSON.stringify(actualExports) !== JSON.stringify([...allowedExports].sort())) {
    fail(
      `${name}: exports [${actualExports.join(", ")}] do not match [${allowedExports.join(", ")}]`
    );
  }

  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);

  const srcDir = join(pkgDir, "src");
  const files = walk(srcDir);
  if (name === FACADE) {
    const allowedFiles = new Set(["currency.ts", "index.ts", "schema.ts"]);
    for (const file of files) {
      const rel = relative(srcDir, file);
      if (!allowedFiles.has(rel)) {
        fail(`${name}: facade must only contain shims, found ${rel}`);
      }
    }
  }

  const graph = new Map();
  for (const file of files) {
    const rel = relative(root, file);
    const text = readFileSync(file, "utf8");
    for (const specifier of importsOf(text)) {
      if (specifier.startsWith(".")) {
        const target = resolveRelative(file, specifier);
        if (!target) {
          fail(`${rel}: cannot resolve relative import ${specifier}`);
          continue;
        }
        if (!target.startsWith(srcDir + sep)) {
          fail(`${rel}: relative import ${specifier} escapes ${relative(root, srcDir)}`);
          continue;
        }
        const edges = graph.get(file) ?? new Set();
        edges.add(target);
        graph.set(file, edges);
        continue;
      }
      if (specifier.startsWith("node:")) continue;

      const importedPackage = packageNameOf(specifier);
      if (specifier.includes("/src/")) {
        fail(`${rel}: deep package import ${specifier}`);
      }
      if (importedPackage === FACADE && name !== FACADE) {
        fail(`${rel}: split package must not import the facade`);
        continue;
      }
      if (importedPackage.startsWith("@edgecart/")) {
        const allowed = name === FACADE ? FACADE_DEPS : (ALLOWED[name] ?? []);
        if (!allowed.includes(importedPackage)) {
          fail(`${rel}: forbidden workspace import ${specifier}`);
        }
        continue;
      }
      if (!declared.has(importedPackage)) {
        fail(`${rel}: undeclared dependency ${importedPackage}`);
      }
    }
  }

  const cycle = findCycle(graph);
  if (cycle) {
    fail(
      `${name}: import cycle ${cycle
        .map((file) => relative(pkgDir, file))
        .join(" -> ")}`
    );
  }
}

for (const name of expectedPackageNames) {
  if (!seenNames.has(name)) fail(`missing package ${name}`);
}

if (errors.length) {
  console.error("Commerce package boundary violations:");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(
  `Commerce package boundaries OK (${packageDirs.length} packages, ${Object.keys(ALLOWED).length + 1} expected)`
);
