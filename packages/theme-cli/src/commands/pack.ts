import {
  mkdir,
  readFile,
  readdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { zipSync } from "fflate";
import { readThemeZip } from "../../../theme-package/src/index.ts";

const SKIP_DIRECTORIES = new Set(["node_modules", ".git"]);
const SKIP_FILES = new Set([".DS_Store"]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function collectFiles(root: string): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};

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
      files[path] = await readFile(fullPath);
    }
  }

  await walk(root);
  return files;
}

export async function packCommand(
  positional: readonly string[],
  flags: Record<string, string | boolean | undefined>
): Promise<number> {
  const input = positional[1];
  if (!input) {
    throw new Error("pack requires <dir>");
  }
  const output =
    typeof flags.o === "string"
      ? flags.o
      : typeof flags.output === "string"
        ? flags.output
        : undefined;
  if (!output) {
    throw new Error("pack requires -o <out.zip>");
  }

  let info;
  try {
    info = await stat(input);
  } catch {
    throw new Error(`Cannot read theme directory: ${input}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`pack requires a directory: ${input}`);
  }

  const files = await collectFiles(input);
  const zipped = zipSync(files);

  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, zipped);

  try {
    await readThemeZip(zipped);
  } catch (error) {
    await unlink(output).catch(() => undefined);
    throw new Error(`Packed zip failed validation: ${errorMessage(error)}`);
  }

  const count = Object.keys(files).length;
  console.log(`Wrote ${output} (${count} files, ${zipped.byteLength} bytes)`);
  return 0;
}
