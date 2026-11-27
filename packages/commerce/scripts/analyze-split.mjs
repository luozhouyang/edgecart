#!/usr/bin/env node
/**
 * Temporary helper for the commerce service split. Prints top-level
 * declarations, their kind/export status and references to other top-level
 * declarations, so a split mapping can be reviewed before moving code.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const file = resolve(process.argv[2]);
const program = ts.createProgram([file], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(file);
if (!source) throw new Error(`Cannot load ${file}`);

function nameOf(statement) {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isClassDeclaration(statement)
  ) {
    return statement.name?.text;
  }
  if (ts.isVariableStatement(statement)) {
    const names = statement.declarationList.declarations.map((decl) =>
      ts.isIdentifier(decl.name) ? decl.name.text : "<pattern>"
    );
    return names.join(",");
  }
  return undefined;
}

const declarations = new Map();
const statements = [];
for (const statement of source.statements) {
  if (ts.isImportDeclaration(statement)) continue;
  const name = nameOf(statement);
  if (!name) {
    statements.push({
      kind: ts.SyntaxKind[statement.kind],
      line: source.getLineAndCharacterOfPosition(statement.getStart()).line + 1,
      text: statement.getText().slice(0, 80),
    });
    continue;
  }
  const exported = Boolean(
    statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
  const line = source.getLineAndCharacterOfPosition(statement.getStart()).line + 1;
  statements.push({ name, kind: ts.SyntaxKind[statement.kind], exported, line });
  const entry = declarations.get(name) ?? { names: new Set(), statements: [] };
  entry.statements.push(statement);
  entry.names.add(name);
  declarations.set(name, entry);
}

const refs = new Map();
for (const [name, entry] of declarations) {
  const found = new Set();
  for (const statement of entry.statements) {
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol) {
          for (const decl of symbol.declarations ?? []) {
            const parent = decl.parent;
            if (parent === source) {
              const target = nameOf(decl);
              if (target && target !== name) found.add(target);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
  }
  refs.set(name, found);
}

console.log(`file: ${file}`);
console.log(`top-level declarations: ${declarations.size}`);
for (const [name, entry] of declarations) {
  const exported = entry.statements.some((s) =>
    s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
  const line = source.getLineAndCharacterOfPosition(entry.statements[0].getStart()).line + 1;
  const refsText = [...refs.get(name)].sort().join(", ");
  console.log(
    `${String(line).padStart(5)} ${exported ? "pub " : "int "} ${name}  ->  ${refsText}`
  );
}
if (statements.some((s) => !s.name)) {
  console.log("\nnon-declaration statements:");
  for (const s of statements.filter((x) => !x.name)) {
    console.log(`  ${s.line} ${s.kind}: ${s.text}`);
  }
}
