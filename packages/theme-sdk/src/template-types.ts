import type { ThemeTemplateKey } from "./constants";

export interface ThemeBlockInstance {
  id: string;
  type: string;
  settings?: Record<string, unknown>;
}

export type ThemeSectionZone = "header" | "main" | "footer";

export interface ThemeSectionInstance {
  id: string;
  type: string;
  zone?: ThemeSectionZone;
  settings?: Record<string, unknown>;
  blocks?: ThemeBlockInstance[];
}

export interface ThemeTemplate {
  key: ThemeTemplateKey;
  sections: ThemeSectionInstance[];
}
