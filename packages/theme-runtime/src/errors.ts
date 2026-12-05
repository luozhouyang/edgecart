export type ThemeErrorCode =
  | "theme_not_found"
  | "release_not_found"
  | "release_yanked"
  | "theme_incompatible"
  | "theme_not_installed"
  | "theme_conflict"
  | "theme_release_conflict"
  | "theme_runtime_unsupported"
  | "theme_consent_required"
  | "theme_invalid_settings"
  | "theme_invalid_template"
  | "theme_invalid_package"
  | "theme_activation_failed";

export class ThemeError extends Error {
  constructor(
    readonly code: ThemeErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ThemeError";
  }
}
