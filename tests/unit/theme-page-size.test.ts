import { describe, expect, it } from "vitest";
import {
  DEFAULT_SECTION_PAGE_SIZE,
  normalizeSectionPageSize,
} from "../../apps/edgecart/src/lib/theme/page-size.ts";

describe("section page size", () => {
  it("uses the shared default for missing or invalid values", () => {
    expect(DEFAULT_SECTION_PAGE_SIZE).toBe(24);
    expect(normalizeSectionPageSize(undefined)).toBe(24);
    expect(normalizeSectionPageSize(12.5)).toBe(24);
  });

  it("clamps configured values to the SSR-safe range", () => {
    expect(normalizeSectionPageSize(1)).toBe(1);
    expect(normalizeSectionPageSize(24)).toBe(24);
    expect(normalizeSectionPageSize(64)).toBe(48);
    expect(normalizeSectionPageSize(0)).toBe(1);
  });
});
