#!/usr/bin/env node
/**
 * Enumerates the public exports of the @edgecart/commerce facade and compares
 * them with the committed baseline. This guards the package split against
 * silently dropped or duplicated re-exports.
 *
 * Usage:
 *   node packages/commerce/scripts/check-exports.mjs --write   # refresh baseline
 *   node packages/commerce/scripts/check-exports.mjs --check   # CI (default)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(scriptDir, "..");
const entry = resolve(packageRoot, "src/index.ts");
const baselinePath = resolve(scriptDir, "exports.baseline.json");
const write = process.argv.includes("--write");

const program = ts.createProgram([entry], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(entry);
if (!source) {
  console.error(`Cannot load ${entry}`);
  process.exit(1);
}
const moduleSymbol = checker.getSymbolAtLocation(source);
if (!moduleSymbol) {
  console.error(`No module symbol for ${entry}`);
  process.exit(1);
}
const exports = checker
  .getExportsOfModule(moduleSymbol)
  .map((symbol) => symbol.getName())
  .sort((a, b) => a.localeCompare(b));

if (write) {
  const baseline = {
    entry: relative(process.cwd(), entry),
    exports,
  };
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(
    `Wrote ${relative(process.cwd(), baselinePath)} (${exports.length} exports)`
  );
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const expected = new Set(baseline.exports);
const actual = new Set(exports);
const missing = [...expected].filter((name) => !actual.has(name));
const added = [...actual].filter((name) => !expected.has(name));

if (missing.length || added.length) {
  if (missing.length) {
    console.error(`Missing exports:\n  ${missing.join("\n  ")}`);
  }
  if (added.length) {
    console.error(`Unexpected exports:\n  ${added.join("\n  ")}`);
  }
  process.exit(1);
}

console.log(`Exports match baseline (${exports.length} names)`);
