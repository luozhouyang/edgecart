import { unzipSync } from "fflate";
import { THEME_PACKAGE_LIMITS, type ThemePackageLimits } from "./limits";
import { normalizeThemePath } from "./paths";
import type { ThemePackageFile } from "./types";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIZE = 22;
const CENTRAL_HEADER_SIZE = 46;
const MAX_COMMENT_SIZE = 0xffff;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function fail(message: string): never {
  throw new Error(message);
}

function findEocd(bytes: Uint8Array, view: DataView): number {
  if (bytes.length < EOCD_SIZE) {
    fail("invalid zip: file is too small");
  }
  const min = Math.max(0, bytes.length - EOCD_SIZE - MAX_COMMENT_SIZE);
  for (let offset = bytes.length - EOCD_SIZE; offset >= min; offset -= 1) {
    if (u32(view, offset) !== EOCD_SIGNATURE) continue;
    const commentLength = u16(view, offset + 20);
    if (offset + EOCD_SIZE + commentLength === bytes.length) {
      return offset;
    }
  }
  fail("invalid zip: end of central directory not found");
}

interface CentralEntry {
  name: string;
  rawName: string;
  uncompressed: number;
}

export async function readThemeZip(
  bytes: Uint8Array,
  limits: ThemePackageLimits = THEME_PACKAGE_LIMITS
): Promise<ThemePackageFile[]> {
  if (bytes.byteLength > limits.maxCompressedBytes) {
    fail("zip is too large");
  }

  const view = viewOf(bytes);
  const eocd = findEocd(bytes, view);

  const diskNumber = u16(view, eocd + 4);
  const centralDisk = u16(view, eocd + 6);
  if (diskNumber !== 0 || centralDisk !== 0) {
    fail("multi-disk zip archives are not supported");
  }

  const entriesThisDisk = u16(view, eocd + 8);
  const entryCount = u16(view, eocd + 10);
  const centralSize = u32(view, eocd + 12);
  const centralOffset = u32(view, eocd + 16);

  if (
    entriesThisDisk === 0xffff ||
    entryCount === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    fail("zip64 is not supported");
  }
  if (entriesThisDisk !== entryCount) {
    fail("invalid zip: inconsistent entry count");
  }
  if (entryCount > limits.maxFiles) {
    fail(`zip has too many files (${entryCount})`);
  }
  if (
    centralOffset > bytes.length ||
    centralSize > bytes.length ||
    centralOffset + centralSize > bytes.length
  ) {
    fail("invalid zip: central directory is out of bounds");
  }

  const centralEnd = centralOffset + centralSize;
  const entries: CentralEntry[] = [];
  const names = new Set<string>();
  let total = 0;
  let offset = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + CENTRAL_HEADER_SIZE > centralEnd) {
      fail("invalid zip: truncated central directory");
    }
    if (u32(view, offset) !== CENTRAL_SIGNATURE) {
      fail("invalid zip central directory");
    }

    const flags = u16(view, offset + 8);
    const method = u16(view, offset + 10);
    const compressed = u32(view, offset + 20);
    const uncompressed = u32(view, offset + 24);
    const nameLength = u16(view, offset + 28);
    const extraLength = u16(view, offset + 30);
    const commentLength = u16(view, offset + 32);
    const external = u32(view, offset + 38);
    const localOffset = u32(view, offset + 42);

    const nextOffset =
      offset +
      CENTRAL_HEADER_SIZE +
      nameLength +
      extraLength +
      commentLength;
    if (nextOffset > centralEnd) {
      fail("invalid zip: truncated central directory entry");
    }
    if (localOffset + CENTRAL_HEADER_SIZE > bytes.length) {
      fail("invalid zip: local header is out of bounds");
    }

    const nameStart = offset + CENTRAL_HEADER_SIZE;
    const name = new TextDecoder().decode(
      bytes.subarray(nameStart, nameStart + nameLength)
    );
    offset = nextOffset;

    if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
      fail(`zip entry is encrypted: ${name}`);
    }
    if (method !== 0 && method !== 8) {
      fail(`unsupported zip method for ${name}`);
    }
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
      fail("zip64 is not supported");
    }

    const mode = (external >>> 16) & 0xf000;
    if (mode === 0xa000) {
      fail(`symlink is not allowed: ${name}`);
    }
    if (name.endsWith("/") || mode === 0x4000) {
      fail(`directories are not allowed: ${name}`);
    }

    const normalized = normalizeThemePath(name);
    if (!normalized) {
      fail(`unsafe path in zip: ${name}`);
    }
    const key = normalized.toLowerCase();
    if (names.has(key)) {
      fail(`duplicate path in zip: ${normalized}`);
    }
    names.add(key);

    if (uncompressed > limits.maxFileBytes) {
      fail(`file is too large: ${normalized}`);
    }
    total += uncompressed;
    if (total > limits.maxUncompressedBytes) {
      fail("zip expands beyond the limit");
    }

    entries.push({ name: normalized, rawName: name, uncompressed });
  }

  if (offset > centralEnd) {
    fail("invalid zip: central directory overflow");
  }

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (error) {
    fail(
      `invalid zip: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  return entries.map((entry) => {
    // fflate keys the result by the raw central-directory name. Unicode
    // normalization can change `name`, so look up the raw name first and
    // return the normalized path to the caller.
    const content = unzipped[entry.rawName] ?? unzipped[entry.name];
    if (content === undefined) {
      fail(`missing zip entry: ${entry.name}`);
    }
    if (content.byteLength !== entry.uncompressed) {
      fail(`zip entry size mismatch: ${entry.name}`);
    }
    return { path: entry.name, bytes: content };
  });
}
