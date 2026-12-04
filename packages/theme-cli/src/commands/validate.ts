import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  readThemeZip,
  validateThemePackage,
  type ThemePackageFile,
  type ThemeValidationReport,
} from "../../../theme-package/src/index.ts";

const SKIP_DIRECTORIES = new Set(["node_modules", ".git"]);
const SKIP_FILES = new Set([".DS_Store"]);

export interface ThemeRegistryFile {
  sections: string[];
  slots: string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function readThemeDirectory(
  root: string
): Promise<ThemePackageFile[]> {
  const files: ThemePackageFile[] = [];

  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        await walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SKIP_FILES.has(entry.name)) continue;
      const path = relative(root, fullPath).split(sep).join("/");
      files.push({ path, bytes: await readFile(fullPath) });
    }
  }

  await walk(root);
  return files;
}

export async function loadThemeFiles(
  input: string
): Promise<ThemePackageFile[]> {
  let info;
  try {
    info = await stat(input);
  } catch {
    throw new Error(`Cannot read theme package: ${input}`);
  }
  if (info.isDirectory()) {
    return await readThemeDirectory(input);
  }
  if (info.isFile()) {
    return await readThemeZip(await readFile(input));
  }
  throw new Error(`Theme package is not a directory or file: ${input}`);
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Registry ${field} must be an array of strings`);
  }
  return value as string[];
}

export async function readRegistryFile(
  path: string
): Promise<ThemeRegistryFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`Cannot read registry: ${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Registry is not valid JSON: ${path}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Registry must be an object with sections and slots");
  }
  const record = raw as Record<string, unknown>;
  return {
    sections: stringArray(record.sections, "sections"),
    slots: stringArray(record.slots, "slots"),
  };
}

function printReport(report: ThemeValidationReport): void {
  if (report.manifest) {
    console.log(`id: ${report.manifest.id}`);
    console.log(`version: ${report.manifest.version}`);
  }
  if (report.hashes) {
    console.log(`trust_hash: ${report.hashes.trust}`);
  }
  console.log(
    `summary: files=${report.summary.files} templates=${report.summary.templates} sections=${report.summary.sections} assets=${report.summary.assets}`
  );
  console.log(`ok: ${report.ok}`);
  if (report.issues.length === 0) {
    console.log("issues: none");
    return;
  }
  console.log("issues:");
  for (const issue of report.issues) {
    const path = issue.path ? ` ${issue.path}` : "";
    console.log(
      `  ${issue.severity} ${issue.code}${path}: ${issue.message}`
    );
  }
}

export async function validateCommand(
  positional: readonly string[],
  flags: Record<string, string | boolean | undefined>
): Promise<number> {
  const input = positional[1];
  if (!input) {
    throw new Error("validate requires <dir|zip>");
  }

  const registryPath = flags.registry;
  if (registryPath !== undefined && typeof registryPath !== "string") {
    throw new Error("--registry requires a file path");
  }
  const registry =
    registryPath === undefined ? undefined : await readRegistryFile(registryPath);

  const files = await loadThemeFiles(input);

  let report: ThemeValidationReport;
  try {
    report = await validateThemePackage(
      files,
      registry
        ? {
            knownSectionTypes: registry.sections,
            knownSlots: registry.slots,
          }
        : {}
    );
  } catch (error) {
    throw new Error(`Could not validate theme: ${errorMessage(error)}`);
  }

  printReport(report);
  return report.ok ? 0 : 1;
}
