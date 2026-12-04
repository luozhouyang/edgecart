import { describe, expect, it } from "vitest";
import { themeEngineEnabled } from "../../apps/edgecart/src/server/theme-flags.ts";

describe("theme engine flag", () => {
  it("defaults to enabled", () => {
    expect(themeEngineEnabled({} as Env)).toBe(true);
  });

  it("disables only for off", () => {
    expect(themeEngineEnabled({ THEME_ENGINE: "off" } as Env)).toBe(false);
    expect(themeEngineEnabled({ THEME_ENGINE: " OFF " } as Env)).toBe(false);
    expect(themeEngineEnabled({ THEME_ENGINE: "on" } as Env)).toBe(true);
  });
});
