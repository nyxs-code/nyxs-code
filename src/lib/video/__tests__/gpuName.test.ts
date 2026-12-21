import { describe, expect, it } from "vitest";
import { cardName } from "../gpuName";

describe("the graphics card's name", () => {
  it("comes out of what ANGLE wraps it in", () => {
    expect(cardName("ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("NVIDIA GeForce RTX 4060");
    expect(cardName("ANGLE (Intel, Intel(R) UHD Graphics 730 (0x00004692) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("Intel(R) UHD Graphics 730");
    expect(cardName("ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)")).toBe("Apple M2");
  });

  it("is none for a driver that draws without a card", () => {
    expect(cardName("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)")).toBeNull();
    expect(cardName("ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBeNull();
    expect(cardName("")).toBeNull();
  });
});
