import { describe, expect, it, vi } from "vitest";
import { withSavedAssets } from "../timelineStore";

describe("withSavedAssets", () => {
  it("asks again after saving when the asset wasn't on disk yet", async () => {
    const call = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('No asset "a1" in the timeline.')).mockResolvedValueOnce("thumb.jpg");
    await expect(withSavedAssets(call)).resolves.toBe("thumb.jpg");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("asks once when it works, and gives up after the second failure", async () => {
    const ok = vi.fn(async () => 1);
    await expect(withSavedAssets(ok)).resolves.toBe(1);
    expect(ok).toHaveBeenCalledTimes(1);
    const broken = vi.fn(async () => {
      throw new Error("ffmpeg failed");
    });
    await expect(withSavedAssets(broken)).rejects.toThrow("ffmpeg failed");
    expect(broken).toHaveBeenCalledTimes(2);
  });
});
