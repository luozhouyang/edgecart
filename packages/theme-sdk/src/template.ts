import { ThemeManifestError } from "./errors";
import type { ThemeTemplateKey } from "./constants";
import type {
  ThemeBlockInstance,
  ThemeSectionInstance,
  ThemeTemplate,
} from "./template-types";
import type { ThemeSettingField } from "./settings";

const TYPE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function fail(path: string, message: string): never {
  throw new ThemeManifestError(`${path}: ${message}`);
}

function parseSettings(
  value: unknown,
  path: string
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "must be an object");
  }
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 32 * 1024) {
    fail(path, "is too large");
  }
  return value as Record<string, unknown>;
}

export interface ThemeTemplateParseOptions {
  knownSectionTypes?: readonly string[];
}

export function parseThemeTemplate(
  key: ThemeTemplateKey,
  input: unknown,
  options: ThemeTemplateParseOptions = {}
): ThemeTemplate {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input)
  ) {
    fail(key, "must be an object");
  }
  const raw = input as Record<string, unknown>;
  for (const field of Object.keys(raw)) {
    if (field === "sections") continue;
    if (field === "key") {
      if (raw.key !== key) fail(`${key}.key`, "must match the template key");
      continue;
    }
    fail(`${key}.${field}`, "unknown field");
  }
  if (!Array.isArray(raw.sections)) fail(`${key}.sections`, "must be an array");
  if (raw.sections.length > 64) fail(`${key}.sections`, "has too many sections");
  const ids = new Set<string>();
  const sections: ThemeSectionInstance[] = raw.sections.map((value, index) => {
    const path = `${key}.sections[${index}]`;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail(path, "must be an object");
    }
    const section = value as Record<string, unknown>;
    const id =
      typeof section.id === "string" && ID.test(section.id)
        ? section.id
        : fail(`${path}.id`, "is invalid");
    if (ids.has(id)) fail(`${path}.id`, "must be unique");
    ids.add(id);
    const type =
      typeof section.type === "string" && TYPE.test(section.type)
        ? section.type
        : fail(`${path}.type`, "is invalid");
    if (
      options.knownSectionTypes &&
      !options.knownSectionTypes.includes(type)
    ) {
      fail(`${path}.type`, `unknown section ${type}`);
    }
    const zone =
      section.zone === undefined
        ? undefined
        : section.zone === "header" ||
            section.zone === "main" ||
            section.zone === "footer"
          ? section.zone
          : fail(`${path}.zone`, "must be header, main or footer");
    const settings = parseSettings(section.settings, `${path}.settings`);
    const blocks =
      section.blocks === undefined
        ? undefined
        : parseBlocks(section.blocks, `${path}.blocks`);
    return {
      id,
      type,
      ...(zone ? { zone } : {}),
      ...(settings ? { settings } : {}),
      ...(blocks ? { blocks } : {}),
    };
  });
  return { key, sections };
}

function parseBlocks(
  input: unknown,
  path: string
): ThemeBlockInstance[] {
  if (!Array.isArray(input)) fail(path, "must be an array");
  if (input.length > 64) fail(path, "has too many blocks");
  const ids = new Set<string>();
  return input.map((value, index) => {
    const blockPath = `${path}[${index}]`;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail(blockPath, "must be an object");
    }
    const block = value as Record<string, unknown>;
    const id =
      typeof block.id === "string" && ID.test(block.id)
        ? block.id
        : fail(`${blockPath}.id`, "is invalid");
    if (ids.has(id)) fail(`${blockPath}.id`, "must be unique");
    ids.add(id);
    const type =
      typeof block.type === "string" && TYPE.test(block.type)
        ? block.type
        : fail(`${blockPath}.type`, "is invalid");
    const settings = parseSettings(block.settings, `${blockPath}.settings`);
    return { id, type, ...(settings ? { settings } : {}) };
  });
}

export function mergeThemeTemplates(
  base: ThemeTemplate | null | undefined,
  child: ThemeTemplate
): ThemeTemplate {
  return child.sections.length > 0 ? child : base ?? child;
}

export function mergeThemeSettingsSchema(
  base: ThemeSettingField[],
  child: ThemeSettingField[]
): ThemeSettingField[] {
  const merged = new Map<string, ThemeSettingField>();
  for (const field of base) {
    if (field.type !== "heading") merged.set(field.name, field);
  }
  for (const field of child) {
    if (field.type !== "heading") merged.set(field.name, field);
  }
  return [...merged.values()];
}
