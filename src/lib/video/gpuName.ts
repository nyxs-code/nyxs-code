// The graphics card's name, for Settings › Export: WebGL names the card the window draws with,
// which is the one an export encodes on.

/** Drivers that draw without a graphics card: there is no card to name. */
const SOFTWARE = /swiftshader|llvmpipe|basic render|software|microsoft basic/i;

/** The card's own name in what WebGL reports: on Windows ANGLE wraps it
 *  ("ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)"). */
export function cardName(renderer: string): string | null {
  let name = renderer.trim();
  const angle = /^ANGLE \((.*)\)$/.exec(name);
  if (angle) {
    const parts = angle[1].split(", ");
    name = parts.length >= 2 ? parts[1] : parts[0];
  }
  name = name
    .replace(/^ANGLE Metal Renderer:\s*/i, "")
    .replace(/\s*\(0x[0-9a-f]+\)/gi, "")
    .replace(/\s+(Direct3D\d*|OpenGL|Vulkan)\b.*$/i, "")
    .trim();
  if (!name || SOFTWARE.test(name)) return null;
  return name;
}

let known: string | null | undefined;

/** The card's name, or null when it can't be told (or there is none). Asked once. */
export function graphicsCardName(): string | null {
  if (known !== undefined) return known;
  known = null;
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    if (gl && info) known = cardName(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    /* no WebGL */
  }
  return known;
}
