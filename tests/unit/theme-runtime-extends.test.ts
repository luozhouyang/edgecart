import { describe, expect, it, vi } from "vitest";
import { warnOnUnsupportedExtends } from "../../packages/theme-runtime/src/resolve.ts";
import type { ThemeManifest } from "../../packages/theme-sdk/src/index.ts";

const manifest = {
  schemaVersion: 1,
  kind: "theme",
  id: "acme.child",
  name: "Child",
  version: "1.0.0",
  engines: { edgecart: "^0.1.0" },
  runtime: "declarative",
  extends: "edgecart.baseline",
  capabilities: [],
  allowedHosts: [],
  settings: [],
  templates: ["index"],
  slots: [],
  assets: { css: "assets/theme.css", js: null },
} as ThemeManifest;

describe("theme runtime extends warning", () => {
  it("warns once with the release label", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnOnUnsupportedExtends(manifest, "acme.child@1.0.0");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("acme.child@1.0.0")
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("inheritance is not supported")
    );
    warn.mockRestore();
  });
});
