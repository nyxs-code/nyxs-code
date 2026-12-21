import { sequenceFrame, valueAt, type ProgramInput, type TransitionProgram, type Wrap } from "./program";

/** How a clip's picture sits in the frame before the program sees it. */
export type Fit = "cover" | "contain" | "fill";

export interface SidePicture {
  source: CanvasImageSource;
  /** Its own size in px. */
  width: number;
  height: number;
  fit: Fit;
}

/** The engine's vertex shader, for a pass that brings none: `uv` goes from 0,0 (bottom left) to 1,1. */
const VERTEX = `attribute vec2 position;
attribute vec2 texcoord;
varying vec2 uv;
void main() {
  uv = texcoord;
  gl_Position = vec4(position, 0.0, 1.0);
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

/** A uniform of a linked program: where it is and what GL type it has. */
interface Slot {
  at: WebGLUniformLocation;
  type: number;
}

interface CompiledPass {
  program: WebGLProgram;
  target: Target | null;
  slots: Map<string, Slot>;
  samplers: [WebGLUniformLocation, ProgramInput, Wrap][];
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
  private corners: WebGLBuffer;
  private texcoords: WebGLBuffer;
  private fit: WebGLProgram;
  private fitPlace: WebGLUniformLocation | null;
  private fitPicture: WebGLUniformLocation | null;
  private raw: WebGLTexture;
  private sides: Record<"from" | "to", Target>;
  private passes: CompiledPass[] = [];
  private images = new Map<string, WebGLTexture>();
  /** A sequence keeps its pictures, not textures: only the frame on screen is on the card, one texture
   *  per sequence, sent again when the frame changes. Sixty full-size frames would take hundreds of MB. */
  private sequences = new Map<string, { pictures: TexImageSource[]; texture: WebGLTexture; shown: number }>();
  /** WebGL2 reads any picture mirrored or repeated; WebGL1 only those of a power of two, so there it keeps the edge. */
  private wraps: boolean;
  private empty: WebGLTexture;
  private width: number;
  private height: number;
  private programData: TransitionProgram | null = null;

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    this.width = width;
    this.height = height;
    canvas.width = width;
    canvas.height = height;
    const options = { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false, alpha: true };
    const gl2 = canvas.getContext("webgl2", options) as WebGL2RenderingContext | null;
    // WebGL2 has every call WebGL1 has; the painter only uses those.
    const gl = (gl2 ?? canvas.getContext("webgl", options)) as WebGLRenderingContext | null;
    if (!gl) throw new Error("WebGL isn't available");
    this.gl = gl;
    this.wraps = !!gl2;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.corners = this.buffer([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.texcoords = this.buffer([0, 0, 1, 0, 0, 1, 1, 1]);
    this.fit = this.link(FIT);
    this.fitPlace = gl.getUniformLocation(this.fit, "place");
    this.fitPicture = gl.getUniformLocation(this.fit, "picture");
    this.raw = this.texture();
    this.empty = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.sides = { from: this.target(width, height), to: this.target(width, height) };
  }

  /** Compiles a program; throws with the GL's own message when a shader doesn't. */
  use(program: TransitionProgram, images: Map<string, TexImageSource>, sequences: Map<string, TexImageSource[]> = new Map()): void {
    const gl = this.gl;
    this.dropPasses();
    const upload = (picture: TexImageSource) => {
      const tex = this.texture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      return tex;
    };
    for (const [name, picture] of images) this.images.set(name, upload(picture));
    for (const [name, pictures] of sequences) this.sequences.set(name, { pictures, texture: this.texture(), shown: -1 });
    program.passes.forEach((pass, i) => {
      const linked = this.link(pass.shader, pass.vertex);
      const last = i === program.passes.length - 1;
      const scale = pass.scale ?? 1;
      const samplers: CompiledPass["samplers"] = [];
      for (const [name, input] of Object.entries(pass.inputs ?? {})) {
        const at = gl.getUniformLocation(linked, name);
        if (at) samplers.push([at, input, pass.wrap?.[name] ?? "clamp"]);
      }
      this.passes.push({
        program: linked,
        target: last ? null : this.target(Math.max(1, Math.round(this.width * scale)), Math.max(1, Math.round(this.height * scale))),
        slots: this.slotsOf(linked),
        samplers,
      });
    });
    this.programData = program;
  }

  /** Puts a side's picture in the frame; null leaves it transparent. */
  side(which: "from" | "to", picture: SidePicture | null): void {
    const gl = this.gl;
    const target = this.sides[which];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!picture) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.raw);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture.source as TexImageSource);
    gl.useProgram(this.fit);
    gl.uniform4fv(this.fitPlace, placeOf(picture.width, picture.height, this.width, this.height, picture.fit));
    gl.uniform1i(this.fitPicture, 0);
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
      this.setValue(pass.slots.get("progress"), progress);
      this.setValue(pass.slots.get("resolution"), [w, h]);
      this.setValue(pass.slots.get("time"), seconds);
      this.setValue(pass.slots.get("frameSize"), [this.width, this.height]);
      for (const [name, value] of Object.entries(own.values ?? {})) this.setValue(pass.slots.get(name), valueAt(value, progress));
      pass.samplers.forEach(([at, input, wrap], unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, this.inputTexture(input, outputs, progress));
        // Wrapping belongs to the texture, which other passes read too: set every time it's bound.
        const mode = !this.wraps || wrap === "clamp" ? gl.CLAMP_TO_EDGE : wrap === "mirror" ? gl.MIRRORED_REPEAT : gl.REPEAT;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mode);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mode);
        gl.uniform1i(at, unit);
      });
      this.drawQuad(pass.program);
      if (pass.target) outputs[i] = pass.target.texture;
    });
  }

  dispose(): void {
    this.dropPasses();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  /** The uniforms a program kept after linking, by name (an array by its own name too). */
  private slotsOf(program: WebGLProgram): Map<string, Slot> {
    const gl = this.gl;
    const slots = new Map<string, Slot>();
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const name = info.name.replace(/\[0\]$/, "");
      const at = gl.getUniformLocation(program, info.name);
      if (at) slots.set(name, { at, type: info.type });
    }
    return slots;
  }

  /** Sets a uniform by the type the shader gave it: GL refuses a float for an int and the other way round. */
  private setValue(slot: Slot | undefined, value: number | number[]): void {
    if (!slot) return;
    const gl = this.gl;
    const v = typeof value === "number" ? [value] : value;
    const ints = () => Int32Array.from(v, (n) => Math.round(n));
    switch (slot.type) {
      case gl.INT:
      case gl.BOOL:
        return gl.uniform1iv(slot.at, ints());
      case gl.INT_VEC2:
      case gl.BOOL_VEC2:
        return gl.uniform2iv(slot.at, ints());
      case gl.INT_VEC3:
      case gl.BOOL_VEC3:
        return gl.uniform3iv(slot.at, ints());
      case gl.INT_VEC4:
      case gl.BOOL_VEC4:
        return gl.uniform4iv(slot.at, ints());
      case gl.FLOAT_VEC2:
        return gl.uniform2fv(slot.at, v);
      case gl.FLOAT_VEC3:
        return gl.uniform3fv(slot.at, v);
      case gl.FLOAT_VEC4:
        return gl.uniform4fv(slot.at, v);
      case gl.FLOAT:
        return gl.uniform1fv(slot.at, v);
      default:
        // Samplers are bound by the inputs; matrices aren't a program value.
        return;
    }
  }

  private inputTexture(input: ProgramInput, outputs: WebGLTexture[], progress: number): WebGLTexture {
    if (input === "from" || input === "to") return this.sides[input].texture;
    if (input === "midway") return this.sides[progress < 0.5 ? "from" : "to"].texture;
    if ("pass" in input) return outputs[input.pass] ?? this.empty;
    if ("sequence" in input) {
      const seq = this.programData?.sequences?.[input.sequence];
      const held = this.sequences.get(input.sequence);
      if (!seq || !held) return this.empty;
      const k = sequenceFrame(seq, progress);
      if (k !== held.shown && held.pictures[k]) {
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, held.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, held.pictures[k]);
        held.shown = k;
      }
      return held.texture;
    }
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
    for (const held of this.sequences.values()) gl.deleteTexture(held.texture);
    this.sequences.clear();
  }

  private drawQuad(program: WebGLProgram): void {
    const gl = this.gl;
    for (const [name, buffer] of [["position", this.corners], ["texcoord", this.texcoords]] as const) {
      const at = gl.getAttribLocation(program, name);
      if (at < 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private buffer(data: number[]): WebGLBuffer {
    const gl = this.gl;
    const b = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return b;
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

  private link(fragment: string, vertex: string = VERTEX): WebGLProgram {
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
    const vs = compile(gl.VERTEX_SHADER, vertex);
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
