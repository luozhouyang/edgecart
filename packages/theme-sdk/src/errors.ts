export class ThemeManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThemeManifestError";
  }
}
