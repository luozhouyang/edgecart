import { describe, expect, it, vi } from "vitest";
import { readStableSnapshot } from "../../apps/edgecart/src/lib/storefront/snapshot.ts";

describe("readStableSnapshot", () => {
  it("loads once when the revision is unchanged", async () => {
    const load = vi.fn(async () => "data");
    const readRevision = vi.fn(async () => "rev-1");

    await expect(
      readStableSnapshot({ readRevision, load })
    ).resolves.toBe("data");
    expect(load).toHaveBeenCalledTimes(1);
    expect(readRevision).toHaveBeenCalledTimes(2);
  });

  it("retries after a write changes the revision", async () => {
    let revision = "rev-1";
    const values = ["before", "after"];
    const load = vi.fn(async () => {
      const value = values.shift();
      revision = "rev-2";
      return value;
    });

    const onRetry = vi.fn();
    await expect(
      readStableSnapshot({
        readRevision: async () => revision,
        load,
        onRetry,
      })
    ).resolves.toBe("after");
    expect(load).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledWith({
      attempt: 1,
      before: "rev-1",
      after: "rev-2",
    });
  });

  it("returns the last read and reports an unstable snapshot after the retry limit", async () => {
    const load = vi.fn(async () => "data");
    const onUnstable = vi.fn();
    let revision = 0;

    await expect(
      readStableSnapshot({
        readRevision: async () => `rev-${revision++}`,
        load,
        attempts: 2,
        onUnstable,
      })
    ).resolves.toBe("data");
    expect(load).toHaveBeenCalledTimes(2);
    expect(onUnstable).toHaveBeenCalledTimes(1);
    expect(onUnstable).toHaveBeenCalledWith({
      attempts: 2,
      before: "rev-2",
      after: "rev-3",
    });
  });

  it("does not retry when loading fails", async () => {
    const load = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(
      readStableSnapshot({ readRevision: async () => "rev", load })
    ).rejects.toThrow("boom");
    expect(load).toHaveBeenCalledTimes(1);
  });
});
