import { describe, expect, it } from "vitest";
import {
  decodeBase64,
  encodeBase64,
  jsonByteLength,
  parseSemver,
  satisfiesRange,
  sha256Hex,
  stableStringify,
} from "../../packages/infra/src/index.ts";

describe("infra", () => {
  it("canonicalizes objects deterministically", () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      '{"a":[2,{"c":4,"d":3}],"b":1}'
    );
    expect(jsonByteLength("你好")).toBe(6);
  });

  it("hashes bytes as hex", async () => {
    const hash = await sha256Hex(new TextEncoder().encode("edgecart"));
    expect(hash).toHaveLength(64);
    expect(/^[0-9a-f]{64}$/.test(hash)).toBe(true);
  });

  it("round-trips base64", () => {
    const bytes = new TextEncoder().encode("hello");
    expect(decodeBase64(encodeBase64(bytes))).toEqual(bytes);
  });

  it("parses semver ranges", () => {
    expect(parseSemver("1.2.3")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: [],
      build: null,
    });
    expect(satisfiesRange("0.1.5", "^0.1.0")).toBe(true);
    expect(satisfiesRange("1.0.0", "^0.1.0")).toBe(false);
  });
});
