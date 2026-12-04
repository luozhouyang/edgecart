import type {
  ThemeManifest,
  ThemeTemplate,
  ThemeTemplateKey,
} from "@edgecart/theme-sdk";

export interface ThemePackageFile {
  path: string;
  bytes: Uint8Array;
}

export interface ThemeValidationIssue {
  severity: "error" | "warning";
  code: string;
  path?: string;
  message: string;
}

export interface ThemeValidationReport {
  ok: boolean;
  issues: ThemeValidationIssue[];
  manifest?: ThemeManifest;
  templates?: Partial<Record<ThemeTemplateKey, ThemeTemplate>>;
  hashes?: { manifest: string; trust: string; content: string };
  summary: {
    files: number;
    bytes: number;
    templates: number;
    sections: number;
    assets: number;
  };
}

export interface ThemeValidateOptions {
  knownSectionTypes?: readonly string[];
  knownSlots?: readonly string[];
}
