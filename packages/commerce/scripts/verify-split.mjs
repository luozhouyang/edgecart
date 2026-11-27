import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ts = require("typescript");

const cases = [
  ["c9083b0^", "packages/commerce-catalog/src/catalog.ts", "packages/commerce-catalog/src/catalog"],
  ["2c30168^", "packages/commerce-sales/src/promotion.ts", "packages/commerce-sales/src/promotion"],
  ["6f0cb20^", "packages/commerce-catalog/src/pricing.ts", "packages/commerce-catalog/src/pricing"],
  ["13ddfdb^", "packages/commerce-catalog/src/inventory.ts", "packages/commerce-catalog/src/inventory"],
  ["c46b857^", "packages/commerce-orders/src/order.ts", "packages/commerce-orders/src/order"],
  ["33e318d^", "packages/commerce-orders/src/fulfillment.ts", "packages/commerce-orders/src/fulfillment"],
  ["788591f^", "packages/commerce-payments/src/payment.ts", "packages/commerce-payments/src/payment"],
  ["c67f0f8^", "packages/commerce-order-changes/src/order-change.ts", "packages/commerce-order-changes/src/order-change"],
];

function nameOf(statement) {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isClassDeclaration(statement)
  ) return statement.name?.text;
  if (ts.isVariableStatement(statement)) {
    const names = statement.declarationList.declarations
      .map((d) => (ts.isIdentifier(d.name) ? d.name.text : null));
    if (names.some((name) => !name)) throw new Error("binding pattern");
    return names.join(",");
  }
  return undefined;
}

function groups(text) {
  const source = ts.createSourceFile("x.ts", text, ts.ScriptTarget.ES2022, true);
  const map = new Map();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
    const name = nameOf(statement);
    if (!name) throw new Error(`unsupported statement: ${ts.SyntaxKind[statement.kind]}`);
    const normalized = statement.getText().replace(/^export\s+/, "");
    const list = map.get(name) ?? [];
    list.push(normalized);
    map.set(name, list);
  }
  for (const [name, list] of map) map.set(name, list.sort().join("\n\n"));
  return map;
}

let ok = true;
for (const [commit, originalPath, dir] of cases) {
  const original = execFileSync("git", ["show", `${commit}:${originalPath}`], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "index.ts");
  const moved = groups(files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n"));
  const before = groups(original);
  const missing = [...before.keys()].filter((name) => !moved.has(name));
  const extra = [...moved.keys()].filter((name) => !before.has(name));
  const changed = [...before.keys()].filter(
    (name) => moved.has(name) && moved.get(name) !== before.get(name)
  );
  if (missing.length || extra.length || changed.length) {
    ok = false;
    console.log(`FAIL ${originalPath}`);
    if (missing.length) console.log(`  missing: ${missing.join(", ")}`);
    if (extra.length) console.log(`  extra: ${extra.join(", ")}`);
    if (changed.length) console.log(`  body changed: ${changed.join(", ")}`);
  } else {
    console.log(`OK   ${originalPath} (${before.size} declarations)`);
  }
}
process.exit(ok ? 0 : 1);
