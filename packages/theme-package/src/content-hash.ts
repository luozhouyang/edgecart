import { sha256Hex } from "@edgecart/infra";
import type { ThemePackageFile } from "./types";

export async function computeThemeContentHash(
  files: readonly ThemePackageFile[]
): Promise<string> {
  const sorted = [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  );
  const parts: string[] = [];
  for (const file of sorted) {
    parts.push(`${file.path}:${await sha256Hex(file.bytes)}`);
  }
  return sha256Hex(new TextEncoder().encode(parts.join("\n")));
}
