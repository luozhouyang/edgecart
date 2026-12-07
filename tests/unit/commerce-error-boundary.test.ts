import { describe, expect, test } from "vitest";

import {
  CommerceError,
  commerceErrorLike,
} from "../../packages/commerce-core/src/index.ts";

describe("commerce error normalization", () => {
  test("returns the same instance for local errors", () => {
    const error = new CommerceError("conflict", "conflict", "code");
    expect(commerceErrorLike(error)).toBe(error);
  });

  test("reconstructs an error that lost its prototype over RPC", () => {
    // Workers service bindings preserve enumerable error fields but not the
    // prototype; simulate that exact shape.
    const remote = {
      name: "CommerceError",
      message: "Plugin release is not installable",
      type: "conflict",
      code: "plugin_release_not_installable",
    };
    const normalized = commerceErrorLike(remote);
    expect(normalized).toBeInstanceOf(CommerceError);
    expect(normalized).toMatchObject({
      type: "conflict",
      status: 409,
      message: "Plugin release is not installable",
      code: "plugin_release_not_installable",
    });
  });

  test("ignores unrelated or malformed errors", () => {
    expect(commerceErrorLike(new Error("boom"))).toBeNull();
    expect(
      commerceErrorLike({
        name: "CommerceError",
        type: "not_a_real_type",
        message: "x",
      })
    ).toBeNull();
    expect(commerceErrorLike(null)).toBeNull();
  });
});
