import { valueAt, type ProgramInput, type TransitionProgram } from "./program";

/** How a clip's picture sits in the frame before the program sees it. */
export type Fit = "cover" | "contain" | "fill";

export interface SidePicture {
  source: CanvasImageSource;
  /** Its own size in px. */
  width: number;
  height: number;
  fit: Fit;
}

const VERTEX = `attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = corner * 0.5 + 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

// Puts a picture in the frame as the clip shows it: `place` is the rect it covers, in shares of the frame.
const FIT = `precision highp float;
varying vec2 uv;
uniform sampler2D picture;
uniform vec4 place;
void main() {
  vec2 p = (uv - place.xy) / place.zw;
  if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) { gl_FragColor = vec4(0.0); return; }
  gl_FragColor = texture2D(picture, p);
}`;

interface Target {
  texture: WebGLTexture;
  buffer: WebGLFramebuffer;
  width: number;
  height: number;
}

interface CompiledPass {
  program: WebGLProgram;
  target: Target | null;
  uniforms: Map<string, WebGLUniformLocation>;
  samplers: [WebGLUniformLocation, ProgramInput][];
  values: [WebGLUniformLocation, string][];
}

/** The rect a picture of `w`×`h` covers in a frame of `fw`×`fh`, as x, y, width, height in shares. */
export function placeOf(w: number, h: number, fw: number, fh: number, fit: Fit): [number, number, number, number] {
  if (fit === "fill" || w <= 0 || h <= 0) return [0, 0, 1, 1];
  const s = fit === "cover" ? Math.max(fw / w, fh / h) : Math.min(fw / w, fh / h);
  const sw = (w * s) / fw;
  const sh = (h * s) / fh;
  return [(1 - sw) / 2, (1 - sh) / 2, sw, sh];
}

/** Draws a transition program on a canvas the size of the frame. One per transition on screen. */
export class TransitionPainter {
  private gl: WebGLRenderingContext;
  private quad: WebGLBuffer;
  private fit: WebGLProgram;
  private fitPlace: WebGLUniformLocation | null;
  private raw: WebGLTexture;
  private sides: Record<"from" | "to", Target>;
  private passes: CompiledPass[] = [];
  private images = new Map<string, WebGLTexture>();
  private empty: WebGLTexture;
  private width: number;
  private height: number;

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    this.width = width;
    this.height = height;
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext("webgl", { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false, alpha: true });
    if (!gl) throw new Error("WebGL isn't available");
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.quad = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.fit = this.link(FIT);
    this.fitPlace = gl.getUniformLocation(this.fit, "place");
    this.raw = this.texture();
    this.empty = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.sides = { from: this.target(width, height), to: this.target(width, height) };
  }

  /** Compiles a program; throws with the GL's own message when a shader doesn't. */
  use(program: TransitionProgram, images: Map<string, TexImageSource>): void {
    const gl = this.gl;
    this.dropPasses();
    for (const [name, picture] of images) {
      const tex = this.texture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      this.images.set(name, tex);
    }
    program.passes.forEach((pass, i) => {
      const linked = this.link(pass.shader);
      const last = i === program.passes.length - 1;
      const scale = pass.scale ?? 1;
      const uniforms = new Map<string, WebGLUniformLocation>();
      for (const name of ["progress", "resolution", "time"]) {
        const at = gl.getUniformLocation(linked, name);
        if (at) uniforms.set(name, at);
      }
      const samplers: CompiledPass["samplers"] = [];
      for (const [name, input] of Object.entries(pass.inputs ?? {})) {
        const at = gl.getUniformLocation(linked, name);
        if (at) samplers.push([at, input]);
      }
      const values: CompiledPass["values"] = [];
      for (const name of Object.keys(pass.values ?? {})) {
        const at = gl.getUniformLocation(linked, name);
        if (at) values.push([at, name]);
      }
      this.passes.push({
        program: linked,
        target: last ? null : this.target(Math.max(1, Math.round(this.width * scale)), Math.max(1, Math.round(this.height * scale))),
        uniforms,
        samplers,
        values,
      });
    });
    this.programData = program;
  }

  private programData: TransitionProgram | null = null;

  /** Puts a side's picture in the frame; null leaves it transparent. */
  side(which: "from" | "to", picture: SidePicture | null): void {
    const gl = this.gl;
    const target = this.sides[which];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!picture) return;
    gl.bindTexture(gl.TEXTURE_2D, this.raw);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture.source as TexImageSource);
    gl.useProgram(this.fit);
    gl.uniform4fv(this.fitPlace, placeOf(picture.width, picture.height, this.width, this.height, picture.fit));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.raw);
    gl.uniform1i(gl.getUniformLocation(this.fit, "picture"), 0);
    this.drawQuad(this.fit);
  }

  /** Draws the program at `progress` (0 to 1), `seconds` after the transition started. */
  draw(progress: number, seconds: number): void {
    const gl = this.gl;
    const program = this.programData;
    if (!program) return;
    const outputs: WebGLTexture[] = [];
    this.passes.forEach((pass, i) => {
      const own = program.passes[i];
      const w = pass.target ? pass.target.width : this.width;
      const h = pass.target ? pass.target.height : this.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, pass.target ? pass.target.buffer : null);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(pass.program);
      const set = (name: string, f: (at: WebGLUniformLocation) => void) => {
        const at = pass.uniforms.get(name);
        if (at) f(at);
      };
      set("progress", (at) => gl.uniform1f(at, progress));
      set("resolution", (at) => gl.uniform2f(at, w, h));
      set("time", (at) => gl.uniform1f(at, seconds));
      pass.samplers.forEach(([at, input], unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, this.inputTexture(input, outputs));
        gl.uniform1i(at, unit);
      });
      for (const [at, name] of pass.values) {
        const v = valueAt((own.values ?? {})[name], progress);
        if (typeof v === "number") gl.uniform1f(at, v);
        else if (v.length === 2) gl.uniform2fv(at, v);
        else if (v.length === 3) gl.uniform3fv(at, v);
        else if (v.length === 4) gl.uniform4fv(at, v);
        else gl.uniform1fv(at, v);
      }
      this.drawQuad(pass.program);
      if (pass.target) outputs[i] = pass.target.texture;
    });
  }

  dispose(): void {
    this.dropPasses();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private inputTexture(input: ProgramInput, outputs: WebGLTexture[]): WebGLTexture {
    if (input === "from" || input === "to") return this.sides[input].texture;
    if ("pass" in input) return outputs[input.pass] ?? this.empty;
    return this.images.get(input.image) ?? this.empty;
  }

  private dropPasses(): void {
    const gl = this.gl;
    for (const p of this.passes) {
      gl.deleteProgram(p.program);
      if (p.target) {
        gl.deleteTexture(p.target.texture);
        gl.deleteFramebuffer(p.target.buffer);
      }
    }
    this.passes = [];
    for (const tex of this.images.values()) gl.deleteTexture(tex);
    this.images.clear();
  }

  private drawQuad(program: WebGLProgram): void {
    const gl = this.gl;
    const corner = gl.getAttribLocation(program, "corner");
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private texture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private target(width: number, height: number): Target {
    const gl = this.gl;
    const texture = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const buffer = gl.createFramebuffer() as WebGLFramebuffer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, buffer, width, height };
  }

  private link(fragment: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type) as WebGLShader;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`Shader didn't compile: ${log}`);
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, fragment);
    const program = gl.createProgram() as WebGLProgram;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Program didn't link: ${gl.getProgramInfoLog(program)}`);
    return program;
  }
}
