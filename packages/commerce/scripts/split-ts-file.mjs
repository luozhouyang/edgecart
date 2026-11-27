#!/usr/bin/env node
/**
 * Temporary mechanical splitter for the commerce service files.
 *
 * Usage:
 *   node split-ts-file.mjs <source.ts> <mapping.json> <outDirName> <packageIndex.ts>
 *
 * The mapping is a flat object of top-level declaration name -> target file
 * base name. Every exported declaration must be mapped; unexported helpers are
 * assigned to the file(s) that use them, or to `_shared` when several files do.
 */
import { readFileSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const [sourceArg, mappingArg, outDirName, packageIndexArg] = process.argv.slice(2);
const sourcePath = resolve(sourceArg ?? "");
const mappingPath = resolve(mappingArg ?? "");
const packageIndexPath = resolve(packageIndexArg ?? "");
if (!sourceArg || !mappingArg || !outDirName || !packageIndexArg) {
  console.error(
    "usage: split-ts-file.mjs <source.ts> <mapping.json> <outDirName> <packageIndex.ts>"
  );
  process.exit(1);
}

const mapping = JSON.parse(readFileSync(mappingPath, "utf8"));
const program = ts.createProgram([sourcePath], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(sourcePath);
if (!source) {
  console.error(`Cannot load ${sourcePath}`);
  process.exit(1);
}

const importMap = new Map();
const sideEffectImports = new Set();
for (const statement of source.statements) {
  if (!ts.isImportDeclaration(statement)) continue;
  const moduleName = statement.moduleSpecifier.text;
  const clause = statement.importClause;
  if (!clause) {
    sideEffectImports.add(moduleName);
    continue;
  }
  if (clause.name) {
    importMap.set(clause.name.text, {
      module: moduleName,
      imported: "default",
      kind: "default",
      typeOnly: clause.isTypeOnly,
    });
  }
  if (clause.namedBindings) {
    if (ts.isNamespaceImport(clause.namedBindings)) {
      importMap.set(clause.namedBindings.name.text, {
        module: moduleName,
        imported: "*",
        kind: "namespace",
        typeOnly: clause.isTypeOnly,
      });
    } else {
      for (const element of clause.namedBindings.elements) {
        importMap.set(element.name.text, {
          module: moduleName,
          imported: element.propertyName?.text ?? element.name.text,
          kind: "named",
          typeOnly: clause.isTypeOnly || element.isTypeOnly,
        });
      }
    }
  }
}

function statementNames(statement) {
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isClassDeclaration(statement)
  ) {
    return statement.name ? [statement.name.text] : [];
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => {
      if (!ts.isIdentifier(declaration.name)) {
        console.error(
          `Unsupported binding pattern at line ${lineOf(statement)}`
        );
        process.exit(1);
      }
      return declaration.name.text;
    });
  }
  return [];
}

function lineOf(node) {
  return source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

const groups = new Map();
const extraStatements = [];
for (const statement of source.statements) {
  if (ts.isImportDeclaration(statement)) continue;
  const names = statementNames(statement);
  if (names.length !== 1) {
    if (names.length === 0 && ts.isEmptyStatement(statement)) continue;
    extraStatements.push(statement);
    continue;
  }
  const name = names[0];
  const group = groups.get(name) ?? {
    name,
    statements: [],
    exported: false,
    isType:
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement),
    start: statement.getStart(),
  };
  group.statements.push(statement);
  group.exported ||= Boolean(
    statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
  group.start = Math.min(group.start, statement.getStart());
  groups.set(name, group);
}

if (extraStatements.length) {
  console.error("Unsupported top-level statements:");
  for (const statement of extraStatements) {
    console.error(`  line ${lineOf(statement)}: ${statement.getText().slice(0, 100)}`);
  }
  process.exit(1);
}

function topLevelStatement(node) {
  let current = node;
  while (current.parent && current.parent !== source) current = current.parent;
  return current.parent === source ? current : null;
}

const refs = new Map();
for (const [name, group] of groups) {
  const found = new Set();
  for (const statement of group.statements) {
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        for (const declaration of symbol?.declarations ?? []) {
          const top = topLevelStatement(declaration);
          if (!top) continue;
          for (const referencedName of statementNames(top)) {
            if (referencedName !== name && groups.has(referencedName)) {
              found.add(referencedName);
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

for (const name of Object.keys(mapping)) {
  if (!groups.has(name)) {
    console.error(`Mapping references unknown declaration: ${name}`);
    process.exit(1);
  }
}
for (const [name, group] of groups) {
  if (group.exported && !mapping[name]) {
    console.error(`Exported declaration is not mapped: ${name} (line ${lineOf(group.statements[0])})`);
    process.exit(1);
  }
}

const targetOf = new Map(Object.entries(mapping));
const users = new Map();
for (const [name] of groups) {
  if (!targetOf.has(name)) users.set(name, new Set());
}

function recordUsers(name, target, seen) {
  if (targetOf.has(name)) return;
  const key = `${target}:${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  users.get(name).add(target);
  for (const ref of refs.get(name)) recordUsers(ref, target, seen);
}

for (const [name, target] of [...targetOf]) {
  for (const ref of refs.get(name)) recordUsers(ref, target, new Set());
}
for (const [name, targets] of users) {
  if (targets.size === 1) {
    targetOf.set(name, [...targets][0]);
  } else {
    targetOf.set(name, "_shared");
  }
}

const targetGraph = new Map();
for (const [name, target] of targetOf) {
  const edges = targetGraph.get(target) ?? new Set();
  for (const ref of refs.get(name)) {
    const refTarget = targetOf.get(ref);
    if (refTarget && refTarget !== target) edges.add(refTarget);
  }
  targetGraph.set(target, edges);
}

const visiting = new Set();
const visited = new Set();
const cycles = [];
function visitTarget(target, path) {
  if (visiting.has(target)) {
    cycles.push([...path, target].join(" -> "));
    return;
  }
  if (visited.has(target)) return;
  visiting.add(target);
  for (const next of targetGraph.get(target) ?? []) visitTarget(next, [...path, target]);
  visiting.delete(target);
  visited.add(target);
}
for (const target of targetGraph.keys()) visitTarget(target, []);
if (cycles.length) {
  console.error("Cross-file cycles detected:\n  " + cycles.join("\n  "));
  process.exit(1);
}

const files = new Map();
for (const [name, group] of groups) {
  const target = targetOf.get(name);
  const entries = files.get(target) ?? [];
  entries.push({ ...group, name });
  files.set(target, entries);
}
for (const entries of files.values()) entries.sort((a, b) => a.start - b.start);

const crossFileNames = new Set();
for (const [name] of groups) {
  const target = targetOf.get(name);
  for (const ref of refs.get(name)) {
    if (targetOf.get(ref) !== target) crossFileNames.add(ref);
  }
}

function formatSpecifiers(kind, entries) {
  const parts = entries.map((entry) =>
    entry.imported === entry.local || entry.kind !== "named"
      ? entry.imported === "default" || entry.imported === "*"
        ? entry.local
        : entry.local
      : `${entry.imported} as ${entry.local}`
  );
  const oneLine = `import ${kind}{ ${parts.join(", ")} } from "${entries[0].module}";`;
  if (oneLine.length <= 88) return oneLine;
  return `import ${kind}{\n${parts.map((part) => `  ${part},\n`).join("")}} from "${entries[0].module}";`;
}

function buildImports(entries, target) {
  const external = new Map();
  const normalizeModule = (moduleName) =>
    moduleName.startsWith("./") ? `../${moduleName.slice(2)}` : moduleName;
  const siblings = new Map();
  const referenced = new Set();
  for (const entry of entries) {
    for (const statement of entry.statements) {
      const visit = (node) => {
        if (ts.isIdentifier(node)) {
          const symbol = checker.getSymbolAtLocation(node);
          for (const declaration of symbol?.declarations ?? []) {
            if (
              ts.isImportSpecifier(declaration) ||
              ts.isImportClause(declaration) ||
              ts.isNamespaceImport(declaration)
            ) {
              if (declaration.name) referenced.add(declaration.name.text);
              continue;
            }
            const top = topLevelStatement(declaration);
            if (!top) continue;
            for (const name of statementNames(top)) {
              if (groups.has(name)) referenced.add(name);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(statement);
    }
  }
  for (const name of referenced) {
    if (targetOf.get(name) === target) continue;
    if (importMap.has(name)) {
      const spec = importMap.get(name);
      const key = normalizeModule(spec.module);
      const bucket = external.get(key) ?? { value: [], type: [] };
      const entry = { ...spec, module: key, local: name };
      (spec.typeOnly ? bucket.type : bucket.value).push(entry);
      external.set(key, bucket);
      continue;
    }
    const refTarget = targetOf.get(name);
    if (!refTarget) continue;
    const bucket = siblings.get(refTarget) ?? { value: [], type: [] };
    const isType = groups.get(name).isType;
    (isType ? bucket.type : bucket.value).push({
      imported: name,
      local: name,
      kind: "named",
      module: `./${refTarget}`,
    });
    siblings.set(refTarget, bucket);
  }

  const lines = [];
  for (const moduleName of sideEffectImports) {
    lines.push(`import "${normalizeModule(moduleName)}";`);
  }
  const externalNames = [...external.keys()].sort();
  for (const moduleName of externalNames) {
    const bucket = external.get(moduleName);
    if (bucket.value.length) {
      lines.push(formatSpecifiers("", bucket.value.map((e) => ({ ...e, module: moduleName }))));
    }
    if (bucket.type.length) {
      lines.push(formatSpecifiers("type ", bucket.type.map((e) => ({ ...e, module: moduleName }))));
    }
  }
  for (const refTarget of [...siblings.keys()].sort()) {
    const bucket = siblings.get(refTarget);
    if (bucket.value.length) {
      lines.push(formatSpecifiers("", bucket.value.map((e) => ({ ...e, module: `./${refTarget}` }))));
    }
    if (bucket.type.length) {
      lines.push(formatSpecifiers("type ", bucket.type.map((e) => ({ ...e, module: `./${refTarget}` }))));
    }
  }
  return lines;
}

const outDir = resolve(dirname(sourcePath), outDirName);
mkdirSync(outDir, { recursive: true });
for (const [target, entries] of files) {
  const imports = buildImports(entries, target);
  const body = entries
    .flatMap((entry) =>
      entry.statements.map((statement) => {
        const fullStart = statement.getFullStart();
        let text = source.text.slice(fullStart, statement.end);
        const alreadyExported = statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
        );
        if (crossFileNames.has(entry.name) && !alreadyExported) {
          const offset = statement.getStart() - fullStart;
          text = `${text.slice(0, offset)}export ${text.slice(offset)}`;
        }
        return text.trim();
      })
    )
    .filter(Boolean)
    .join("\n\n");
  const text = [imports.join("\n"), body].filter(Boolean).join("\n\n") + "\n";
  writeFileSync(resolve(outDir, `${target}.ts`), text);
}

const publicTargets = [];
for (const [target, entries] of files) {
  if (entries.some((entry) => entry.exported)) publicTargets.push(target);
}
const indexLines = [];
function formatExport(keyword, names, target) {
  const oneLine = `export ${keyword}{ ${names.join(", ")} } from "./${target}";`;
  if (oneLine.length <= 88) return oneLine;
  const inner = names.map((name) => `  ${name},\n`).join("");
  return `export ${keyword}{\n${inner}} from "./${target}";`;
}
for (const target of publicTargets) {
  const entries = files.get(target);
  const everyExported = entries.every((entry) => entry.exported);
  if (everyExported) {
    indexLines.push(`export * from "./${target}";`);
    continue;
  }
  const values = entries.filter((entry) => entry.exported && !entry.isType).map((e) => e.name);
  const types = entries.filter((entry) => entry.exported && entry.isType).map((e) => e.name);
  if (values.length) indexLines.push(formatExport("", values, target));
  if (types.length) indexLines.push(formatExport("type ", types, target));
}
writeFileSync(resolve(outDir, "index.ts"), indexLines.join("\n") + "\n");

const oldModule = `./${basename(sourcePath, ".ts")}`;
const newModule = `./${outDirName}/index`;
const packageIndex = readFileSync(packageIndexPath, "utf8");
const needle = `export * from "${oldModule}";`;
if (!packageIndex.includes(needle)) {
  console.error(`Package index does not contain ${needle}`);
  process.exit(1);
}
writeFileSync(
  packageIndexPath,
  packageIndex.replace(needle, `export * from "${newModule}";`)
);

unlinkSync(sourcePath);
console.log(`Split ${basename(sourcePath)} into ${outDirName}/`);
for (const [target, entries] of files) {
  console.log(`  ${target}.ts (${entries.length} declarations)`);
}
console.log(`  index.ts (${publicTargets.join(", ")})`);
