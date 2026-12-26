import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const appDir = resolve(repoRoot, "apps/edgecart");
const appConfigPath = join(appDir, "cloudflare.config.ts");

function readDatabaseId() {
  const config = readFileSync(appConfigPath, "utf8");
  const match = config.match(
    /DB:\s*bindings\.d1\(\{[\s\S]*?id:\s*"([0-9a-f-]{36})"/
  );
  if (!match) {
    throw new Error(
      `Could not find the DB D1 binding id in ${appConfigPath}`
    );
  }
  return match[1];
}

export const DATABASE_ID = readDatabaseId();

export function runCf(args, options = {}) {
  return execFileSync("pnpm", ["exec", "cf", ...args], {
    cwd: options.cwd ?? appDir,
    encoding: "utf8",
    stdio: options.stdio ?? "pipe",
  });
}

export function applyMigrations({
  local = false,
  persistDir,
  cwd = appDir,
  dir = "drizzle/migrations",
} = {}) {
  const args = ["d1", "migrations", "apply", DATABASE_ID, "--dir", dir];
  if (local) args.push("--local");
  if (persistDir) args.push("--persist-to", persistDir);
  return runCf(args, { cwd });
}

export function runLocalSql(sql, persistDir) {
  return runCf([
    "d1",
    "raw",
    DATABASE_ID,
    "--local",
    "--persist-to",
    persistDir,
    "--sql",
    sql,
  ]);
}

export function queryLocalD1(sql, persistDir) {
  const output = runLocalSql(sql, persistDir);
  const start = output.indexOf("[");
  if (start === -1) {
    throw new Error(`unexpected cf d1 raw output: ${output}`);
  }
  const entries = JSON.parse(output.slice(start));
  const results = Array.isArray(entries) ? entries.at(-1)?.results : undefined;
  if (!results) return [];
  const { columns = [], rows = [] } = results;
  return rows.map((row) =>
    Object.fromEntries(columns.map((column, index) => [column, row[index]]))
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...flags] = process.argv.slice(2);
  if (command !== "migrations") {
    console.error("usage: node scripts/cf-d1.mjs migrations [--local]");
    process.exit(2);
  }
  applyMigrations({ local: flags.includes("--local") });
}
