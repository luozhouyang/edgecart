import type {
  ThemeSectionDefinition,
  ThemeSectionRegistry,
} from "./types";

export function createThemeRegistry(
  definitions: readonly ThemeSectionDefinition[]
): ThemeSectionRegistry {
  const registry: Record<string, ThemeSectionDefinition> = {};
  for (const definition of definitions) {
    if (registry[definition.type]) {
      throw new Error(`duplicate section ${definition.type}`);
    }
    registry[definition.type] = definition;
  }
  return Object.freeze(registry);
}
