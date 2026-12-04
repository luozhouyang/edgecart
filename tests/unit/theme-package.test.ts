import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  THEME_PACKAGE_LIMITS,
  computeThemeContentHash,
  normalizeThemePath,
  readThemeZip,
  scanThemeCss,
  validateThemePackage,
} from "../../packages/theme-package/src/index.ts";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

function findSignature(bytes: Uint8Array, signature: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 4 <= bytes.length; offset += 1) {
    if (view.getUint32(offset, true) === signature) return offset;
  }
  return -1;
}

describe("theme package paths and zip", () => {
  it("normalizes safe paths and rejects unsafe ones", () => {
    expect(normalizeThemePath("templates/index.json")).toBe(
      "templates/index.json"
    );
    expect(normalizeThemePath("assets/images/hero.png")).toBe(
      "assets/images/hero.png"
    );
    expect(normalizeThemePath("../evil.json")).toBeNull();
    expect(normalizeThemePath("/etc/passwd")).toBeNull();
    expect(normalizeThemePath("assets\\theme.css")).toBeNull();
    expect(normalizeThemePath("assets/theme.js")).toBeNull();
    expect(normalizeThemePath("templates/../theme.json")).toBeNull();
    expect(normalizeThemePath("unknown/file.json")).toBeNull();
  });

  it("reads a valid zip", async () => {
    const bytes = zipSync({
      "theme.json": strToU8("{}"),
      "templates/index.json": strToU8('{"sections":[]}'),
      "assets/theme.css": strToU8(""),
    });
    const files = await readThemeZip(bytes);
    expect(files.map((file) => file.path).sort()).toEqual([
      "assets/theme.css",
      "templates/index.json",
      "theme.json",
    ]);
    const css = files.find((file) => file.path === "assets/theme.css");
    expect(css).toBeDefined();
    expect(new TextDecoder().decode(css?.bytes)).toBe("");
  });

  it("rejects a traversal path", async () => {
    const bytes = zipSync({ "../evil.json": strToU8("{}") });
    await expect(readThemeZip(bytes)).rejects.toThrow(/unsafe path/);
  });

  it("rejects duplicate paths after Unicode normalization", async () => {
    const bytes = zipSync({
      "assets/caf\u00e9.css": strToU8("a"),
      "assets/cafe\u0301.css": strToU8("b"),
    });
    await expect(readThemeZip(bytes)).rejects.toThrow(/duplicate path/);
  });

  it("returns NFC paths while looking entries up by raw name", async () => {
    const bytes = zipSync({
      "assets/cafe\u0301.css": strToU8("body{}"),
    });
    const files = await readThemeZip(bytes);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("assets/caf\u00e9.css");
    expect(new TextDecoder().decode(files[0].bytes)).toBe("body{}");
  });

  it("rejects symlink entries", async () => {
    const bytes = zipSync({
      "assets/link.css": [
        strToU8("../theme.css"),
        { os: 3, attrs: (0o120000 << 16) >>> 0 },
      ],
      "theme.json": strToU8("{}"),
    });
    await expect(readThemeZip(bytes)).rejects.toThrow(/symlink/);
  });

  it("rejects directory entries", async () => {
    const bytes = zipSync({ "assets/": strToU8("") });
    await expect(readThemeZip(bytes)).rejects.toThrow(/directories/);
  });

  it("rejects encrypted entries", async () => {
    const bytes = zipSync({ "theme.json": strToU8("{}") });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const central = findSignature(bytes, CENTRAL_SIGNATURE);
    expect(central).toBeGreaterThanOrEqual(0);
    view.setUint16(central + 8, view.getUint16(central + 8, true) | 0x1, true);
    await expect(readThemeZip(bytes)).rejects.toThrow(/encrypted/);
  });

  it("rejects zip64 markers", async () => {
    const bytes = zipSync({ "theme.json": strToU8("{}") });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = findSignature(bytes, EOCD_SIGNATURE);
    expect(eocd).toBeGreaterThanOrEqual(0);
    view.setUint16(eocd + 10, 0xffff, true);
    await expect(readThemeZip(bytes)).rejects.toThrow(/zip64/);
  });

  it("enforces file count limits", async () => {
    const bytes = zipSync({
      "theme.json": strToU8("{}"),
      "assets/theme.css": strToU8(""),
    });
    await expect(
      readThemeZip(bytes, { ...THEME_PACKAGE_LIMITS, maxFiles: 1 })
    ).rejects.toThrow(/too many files/);
  });
});

describe("theme css scan", () => {
  const files = new Set(["assets/theme.css", "assets/images/hero.png"]);

  it("accepts local references", () => {
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(./images/hero.png)}",
        files
      )
    ).toEqual([]);
  });

  it("accepts data urls", () => {
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(data:image/png;base64,AAAA)}",
        files
      )
    ).toEqual([]);
  });

  it("rejects external and dangerous constructs", () => {
    expect(
      scanThemeCss(
        "assets/theme.css",
        "@import url(https://evil.example/x.css);",
        files
      )[0].code
    ).toBe("CSS_EXTERNAL_IMPORT");
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(https://evil.example/x.png)}",
        files
      )[0].code
    ).toBe("CSS_EXTERNAL_URL");
    expect(
      scanThemeCss("assets/theme.css", ".a{behavior:url(x.htc)}", files)[0]
        .code
    ).toBe("CSS_DANGEROUS_PROPERTY");
  });

  it("rejects missing local assets", () => {
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(./images/missing.png)}",
        files
      )[0].code
    ).toBe("CSS_MISSING_ASSET");
  });

  it("rejects @import even when local", () => {
    expect(
      scanThemeCss("assets/theme.css", '@import "other.css";', files)[0].code
    ).toBe("CSS_IMPORT");
  });

  it("rejects image-set resource references", () => {
    const issues = scanThemeCss(
      "assets/theme.css",
      '.a{background-image:image-set("hero.png" 1x)}',
      files
    );
    expect(issues.map((issue) => issue.code)).toContain("CSS_EXTERNAL_URL");
  });

  it("rejects escaped resource identifiers", () => {
    const escapedImport = scanThemeCss(
      "assets/theme.css",
      "@\\69mport \"other.css\";",
      files
    );
    expect(
      escapedImport.map((issue) => issue.code)
    ).toContain("CSS_ESCAPED_IDENTIFIER");

    const escapedUrl = scanThemeCss(
      "assets/theme.css",
      ".a{background:u\\72l(https://evil.example/x.png)}",
      files
    );
    expect(
      escapedUrl.map((issue) => issue.code)
    ).toContain("CSS_ESCAPED_IDENTIFIER");
  });

  it("rejects protocol-relative tokens and data html", () => {
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(//evil.example/x.png)}",
        files
      ).map((issue) => issue.code)
    ).toContain("CSS_EXTERNAL_URL");
    expect(
      scanThemeCss(
        "assets/theme.css",
        ".a{background:url(data:text/html;base64,AAAA)}",
        files
      ).map((issue) => issue.code)
    ).toContain("CSS_DANGEROUS_PROPERTY");
  });
});

const theme = {
  schemaVersion: 1,
  kind: "theme",
  id: "acme.bold",
  name: "Bold",
  version: "1.0.0",
  engines: { edgecart: "^0.1.0" },
  runtime: "declarative",
  templates: ["index"],
  slots: ["theme.home.after"],
  assets: { css: "assets/theme.css", js: null },
};
const options = {
  knownSectionTypes: ["hero", "plugin-slot"],
  knownSlots: ["theme.home.after"],
};

function file(path: string, value: string) {
  return { path, bytes: strToU8(value) };
}

describe("validateThemePackage", () => {
  it("accepts a valid package and reports hashes and summary", async () => {
    const report = await validateThemePackage(
      [
        file("theme.json", JSON.stringify(theme)),
        file(
          "templates/index.json",
          JSON.stringify({
            sections: [
              { id: "hero", type: "hero", settings: { heading: "Hi" } },
              {
                id: "slot",
                type: "plugin-slot",
                settings: { slot: "theme.home.after" },
              },
            ],
          })
        ),
        file("assets/theme.css", ".hero{color:red}"),
      ],
      options
    );
    expect(report.ok).toBe(true);
    expect(report.hashes?.trust).toHaveLength(64);
    expect(report.hashes?.manifest).toHaveLength(64);
    expect(report.hashes?.content).toHaveLength(64);
    expect(report.templates?.index?.sections).toHaveLength(2);
    expect(report.summary).toEqual({
      files: 3,
      bytes: expect.any(Number),
      templates: 1,
      sections: 2,
      assets: 1,
    });
  });

  it("rejects unknown sections and bad slots", async () => {
    const report = await validateThemePackage(
      [
        file("theme.json", JSON.stringify(theme)),
        file(
          "templates/index.json",
          JSON.stringify({
            sections: [
              { id: "x", type: "nope" },
              {
                id: "s",
                type: "plugin-slot",
                settings: { slot: "nope" },
              },
            ],
          })
        ),
        file("assets/theme.css", ""),
      ],
      options
    );
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain(
      "UNKNOWN_SECTION"
    );
    expect(report.issues.map((issue) => issue.code)).toContain("UNKNOWN_SLOT");
  });

  it("rejects JavaScript and missing templates", async () => {
    const report = await validateThemePackage(
      [
        file("theme.json", JSON.stringify(theme)),
        file("assets/theme.css", ""),
        file("assets/theme.js", "alert(1)"),
      ],
      options
    );
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain(
      "DISALLOWED_FILE"
    );
    expect(report.issues.map((issue) => issue.code)).toContain(
      "MISSING_TEMPLATE"
    );
  });

  it("reports a missing manifest", async () => {
    const report = await validateThemePackage(
      [file("assets/theme.css", "")],
      options
    );
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain(
      "MISSING_MANIFEST"
    );
  });

  it("works without registry options for CLI-style validation", async () => {
    const report = await validateThemePackage([
      file("theme.json", JSON.stringify(theme)),
      file(
        "templates/index.json",
        JSON.stringify({ sections: [{ id: "x", type: "anything" }] })
      ),
      file("assets/theme.css", ""),
    ]);
    expect(report.ok).toBe(true);
  });
});

describe("computeThemeContentHash", () => {
  it("is deterministic regardless of file order", async () => {
    const a = file("theme.json", "{}");
    const b = file("assets/theme.css", "body{}");
    expect(await computeThemeContentHash([a, b])).toBe(
      await computeThemeContentHash([b, a])
    );
    expect(await computeThemeContentHash([a, b])).toHaveLength(64);
  });

  it("changes when content changes", async () => {
    const base = [file("theme.json", "{}")];
    const changed = [file("theme.json", '{"a":1}')];
    expect(await computeThemeContentHash(base)).not.toBe(
      await computeThemeContentHash(changed)
    );
  });
});

it("rejects extends until inheritance is implemented", async () => {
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
  };
  const report = await validateThemePackage([
    { path: "theme.json", bytes: strToU8(JSON.stringify(manifest)) },
    { path: "templates/index.json", bytes: strToU8('{"sections":[]}') },
    { path: "assets/theme.css", bytes: strToU8("body{}") },
  ]);

  expect(report.ok).toBe(false);
  expect(report.issues).toContainEqual(
    expect.objectContaining({
      severity: "error",
      code: "THEME_INHERITANCE_UNSUPPORTED",
      path: "theme.json",
    })
  );
});
