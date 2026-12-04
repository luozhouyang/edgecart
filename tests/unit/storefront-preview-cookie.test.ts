import { describe, expect, it } from "vitest";
import {
  THEME_PREVIEW_COOKIE,
  THEME_PREVIEW_COOKIE_MAX_AGE,
  THEME_PREVIEW_TOKEN_MAX_LENGTH,
} from "../../apps/edgecart/src/lib/theme/preview-cookie.ts";

describe("theme preview cookie constants", () => {
  it("uses the documented name and TTL", () => {
    expect(THEME_PREVIEW_COOKIE).toBe("edgecart_theme_preview");
    expect(THEME_PREVIEW_COOKIE_MAX_AGE).toBe(900);
    expect(THEME_PREVIEW_TOKEN_MAX_LENGTH).toBe(4096);
  });
});
