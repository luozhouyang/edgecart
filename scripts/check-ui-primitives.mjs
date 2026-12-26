import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const sourceRoot = join(repoRoot, "apps/edgecart/src");
const routesDir = join(sourceRoot, "routes");
const uiPrimitivesDir = "components/ui";

const forbiddenTags = new Set([
  "button",
  "input",
  "label",
  "select",
  "option",
  "optgroup",
  "textarea",
  "dialog",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "details",
  "summary",
]);

const forbiddenPatterns = [
  { name: "window.confirm", pattern: /\bwindow\.confirm\s*\(/ },
  { name: "window.alert", pattern: /\bwindow\.alert\s*\(/ },
  { name: "window.prompt", pattern: /\bwindow\.prompt\s*\(/ },
  { name: "custom dialog role", pattern: /\brole\s*=\s*["']dialog["']/ },
];

function walkSource(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSource(path));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(path);
    }
  }
  return files;
}

const violations = [];
for (const file of walkSource(sourceRoot)) {
  const relativePath = relative(sourceRoot, file).replaceAll("\\", "/");
  if (relativePath.startsWith(`${uiPrimitivesDir}/`)) continue;

  const isTsx = file.endsWith(".tsx");
  const isRouteFile = file.startsWith(`${routesDir}/`);
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n");
  const routeComponents = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const location = `apps/edgecart/src/${relativePath}:${index + 1}`;

    if (isTsx) {
      for (const match of line.matchAll(/<([a-z][a-z0-9-]*)\b/g)) {
        const tag = match[1];
        if (forbiddenTags.has(tag)) {
          violations.push(
            `${location}: native <${tag}>; use a shadcn primitive`
          );
        }
      }
    }

    for (const { name, pattern } of forbiddenPatterns) {
      if (pattern.test(line)) {
        violations.push(`${location}: ${name}; use Dialog / useConfirm`);
      }
    }

    if (isRouteFile && isTsx) {
      const functionMatch = line.match(
        /^(?:export\s+)?(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\b/
      );
      const constMatch = line.match(
        /^(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?(?:\(|function\b|memo\(|forwardRef\()/
      );
      const name =
        functionMatch?.[1] ?? (constMatch?.[1] !== "Route" ? constMatch?.[1] : null);
      if (name) {
        routeComponents.push({ name, location });
      }
    }
  }

  if (isRouteFile && isTsx) {
    if (routeComponents.length > 1) {
      const names = routeComponents.map((entry) => entry.name).join(", ");
      violations.push(
        `apps/edgecart/src/${relativePath}: route files may define only the route page component; move helper components to components/ (found: ${names})`
      );
    }
    if (/^\s*component:\s*/m.test(source) && routeComponents.length === 0) {
      violations.push(
        `apps/edgecart/src/${relativePath}: route with a component config must define its page component in the route file; move the page implementation back from components/`
      );
    }
  }
}

if (violations.length > 0) {
  console.error(
    `UI primitive check failed with ${violations.length} violation(s):`
  );
  for (const violation of violations) {
    console.error(`  ${violation}`);
  }
  process.exit(1);
}

console.log("UI primitive check passed.");
