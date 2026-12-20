// Puts the people of a picture over what goes behind them, with WebGL. One painter for the whole page,
// and the same for the player and a render, so both draw the same. It is given the picture and its matte
// (how much of each point is a person); the player has both in one video, one above the other.

export type Behind = "none" | "blur" | "color";

export interface CutoutLook {
  behind: Behind;
  /** 0..1, for a blurred background. */
  blur: number;
  /** Any CSS color. */
  color: string;
  /** Only the people, whatever goes behind: what is put over a text. */
  peopleOnly?: boolean;
  /** The clip's vignette over them, which must not darken the text: its middle, and its corners from it,
   *  in shares of this picture's width and height, where it starts (%) and how dark it gets. */
  shade?: { x: number; y: number; rx: number; ry: number; clear: number; dark: number };
}

export interface CutoutPictures {
  color: TexImageSource;
  matte: TexImageSource;
  /** The size of the picture itself, not of the source it comes in. */
  width: number;
  height: number;
  /** The colors are the upper half of their source. */
  stacked: boolean;
}

/** The background is worked on with its shorter side this small: any blur fits in it, at any size. */
const SMALL = 96;
/** The strongest blur, as a share of the picture's shorter side. */
const BLUR_REACH = 0.12;
/** What the old background looked like behind soft hair, to take its color away: near, not exact. */
const NEAR = 0.012;
const KERNEL = 32;

const VERTEX = "attribute vec2 a;varying vec2 t;void main(){t=a*.5+.5;gl_Position=vec4(a,0.,1.);}";
const HEAD = "precision highp float;varying vec2 t;";
/** A point of the picture (0,0 is its upper left) in a source that has the picture above and the matte below. */
const SAMPLE = `uniform sampler2D color;uniform sampler2D matte;uniform float stacked;
vec3 picture(vec2 p){return texture2D(color,vec2(p.x,stacked>.5?clamp(p.y,.001,.999)*.5:p.y)).rgb;}
float people(vec2 p){return texture2D(matte,vec2(p.x,.5+clamp(p.y,.001,.999)*.5)).r;}`;
/** Small, and without the people: the points near one count for nothing, so none of their color spreads
 *  around them once it is blurred. */
const BEHIND = `${HEAD}${SAMPLE}uniform vec2 step;
void main(){vec2 p=vec2(t.x,1.-t.y);vec4 sum=vec4(0.);
for(int y=0;y<4;y++)for(int x=0;x<4;x++){vec2 q=p+(vec2(float(x),float(y))-1.5)*step*.25;
float w=1.-smoothstep(.02,.2,max(people(q),max(max(people(q+vec2(step.x,0.)),people(q-vec2(step.x,0.))),max(people(q+vec2(0.,step.y)),people(q-vec2(0.,step.y))))));
sum+=vec4(picture(q)*w,w);}
gl_FragColor=sum/16.;}`;
const BLUR = `${HEAD}uniform sampler2D from;uniform vec2 step;uniform float sigma;
void main(){vec4 sum=vec4(0.);float all=0.;
for(int i=-${KERNEL};i<=${KERNEL};i++){float d=float(i);float w=exp(-.5*d*d/(sigma*sigma));if(abs(d)>sigma*3.)continue;sum+=texture2D(from,t+step*d)*w;all+=w;}
gl_FragColor=sum/all;}`;
const PEOPLE = `${HEAD}${SAMPLE}uniform sampler2D soft;uniform sampler2D near;uniform vec4 fill;uniform float mode;
vec3 whole(vec4 c,vec3 other){return c.a>.004?c.rgb/c.a:other;}
void main(){vec2 p=vec2(t.x,1.-t.y);vec3 c=picture(p);float m=smoothstep(.05,.95,people(p));
vec3 old=whole(texture2D(near,t),c);
vec3 own=m>.98?c:clamp((c-(1.-m)*old)/max(m,.12),0.,1.);own=mix(c,own,smoothstep(0.,.25,m));
vec4 back=vec4(0.);
if(mode>1.5)back=vec4(fill.rgb*fill.a,fill.a);
else if(mode>.5)back=vec4(whole(texture2D(soft,t),old),1.);
gl_FragColor=vec4(own*m,m)+back*(1.-m);}`;

interface Program {
  id: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
}
interface Target {
  frame: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}
interface Painter {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  /** Drawn by the processor: slower, so the player asks it for less. */
  software: boolean;
  programs: { behind: Program; blur: Program; people: Program };
  color: WebGLTexture;
  matte: WebGLTexture;
  targets: Map<string, Target>;
}

let shared: Painter | null = null;

function program(gl: WebGLRenderingContext, fragment: string): Program {
  const id = gl.createProgram() as WebGLProgram;
  for (const [kind, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(kind) as WebGLShader;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`The background can't be drawn here: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(id, shader);
  }
  gl.bindAttribLocation(id, 0, "a");
  gl.linkProgram(id);
  const places = new Map<string, WebGLUniformLocation | null>();
  return {
    id,
    at: (name) => {
      if (!places.has(name)) places.set(name, gl.getUniformLocation(id, name));
      return places.get(name) ?? null;
    },
  };
}

function texture(gl: WebGLRenderingContext): WebGLTexture {
  const t = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  return t;
}

function painter(): Painter {
  if (shared && !shared.gl.isContextLost()) return shared;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false, depth: false });
  if (!gl) throw new Error("The background can't be taken out here: this computer has no WebGL.");
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  shared = {
    canvas,
    gl,
    software: /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name),
    programs: { behind: program(gl, BEHIND), blur: program(gl, BLUR), people: program(gl, PEOPLE) },
    color: texture(gl),
    matte: texture(gl),
    targets: new Map(),
  };
  return shared;
}

/** Whether the processor does the drawing here. */
export const drawsInSoftware = (): boolean => painter().software;

/** A picture to draw into, kept by its size: two clips of different sizes on screen don't make them again
 *  on every frame. */
function target(p: Painter, name: string, width: number, height: number): Target {
  const { gl } = p;
  const key = `${name} ${width}x${height}`;
  const old = p.targets.get(key);
  if (old) return old;
  const made: Target = { frame: gl.createFramebuffer() as WebGLFramebuffer, texture: texture(gl), width, height };
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.texture, 0);
  p.targets.set(key, made);
  return made;
}

function draw(p: Painter, with_: Program, to: Target | null, size: { width: number; height: number }, textures: [string, WebGLTexture][], set: (at: Program["at"]) => void) {
  const { gl } = p;
  gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
  gl.viewport(0, 0, size.width, size.height);
  gl.useProgram(with_.id);
  textures.forEach(([name, t], i) => {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(with_.at(name), i);
  });
  set(with_.at);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

const colors = new Map<string, [number, number, number, number]>();
/** A CSS color as numbers from 0 to 1. */
function rgba(css: string): [number, number, number, number] {
  const known = colors.get(css);
  if (known) return known;
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const ctx = c.getContext("2d");
  let out: [number, number, number, number] = [0, 0, 0, 1];
  if (ctx) {
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    out = [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
  }
  colors.set(css, out);
  return out;
}

let loaded: { behind: Target; near: Target } | null = null;

/** The picture's pixels, ready to be painted once or more with `paint`. */
export function load(pictures: CutoutPictures): void {
  const p = painter();
  const { gl } = p;
  const same = pictures.color === pictures.matte;
  for (const [t, source] of same ? ([[p.color, pictures.color]] as const) : ([[p.color, pictures.color], [p.matte, pictures.matte]] as const)) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }
  const sources: [string, WebGLTexture][] = [["color", p.color], ["matte", same ? p.color : p.matte]];
  const k = Math.min(1, SMALL / Math.min(pictures.width, pictures.height));
  const sw = Math.max(2, Math.round(pictures.width * k));
  const sh = Math.max(2, Math.round(pictures.height * k));
  const behind = target(p, "behind", sw, sh);
  draw(p, p.programs.behind, behind, behind, sources, (at) => {
    gl.uniform1f(at("stacked"), pictures.stacked ? 1 : 0);
    gl.uniform2f(at("step"), 1 / sw, 1 / sh);
  });
  loaded = { behind, near: blurInto(p, "near", behind, Math.max(1.2, NEAR * Math.min(sw, sh))) };
}

function blurInto(p: Painter, name: string, from: Target, sigma: number): Target {
  const { gl } = p;
  const half = target(p, `${name}-half`, from.width, from.height);
  const out = target(p, name, from.width, from.height);
  for (const [a, b, x, y] of [[from, half, 1 / from.width, 0], [half, out, 0, 1 / from.height]] as const) {
    draw(p, p.programs.blur, b, b, [["from", a.texture]], (at) => {
      gl.uniform2f(at("step"), x, y);
      gl.uniform1f(at("sigma"), sigma);
    });
  }
  return out;
}

/** Paints what `load` took into a canvas, at the canvas's own size. */
export function paint(to: HTMLCanvasElement, look: CutoutLook, pictures: Pick<CutoutPictures, "color" | "matte" | "stacked">): void {
  const p = painter();
  const { gl, canvas } = p;
  const ctx = to.getContext("2d");
  if (!ctx || !to.width || !to.height) return;
  // It only grows: giving a canvas a size makes it again.
  if (canvas.width < to.width) canvas.width = to.width;
  if (canvas.height < to.height) canvas.height = to.height;
  if (!loaded) return;
  const { behind, near } = loaded;
  const mode = look.peopleOnly || look.behind === "none" ? 0 : look.behind === "blur" ? 1 : 2;
  const soft = mode === 1 ? blurInto(p, "soft", behind, Math.max(1.2, look.blur * BLUR_REACH * Math.min(behind.width, behind.height))) : near;
  const sources: [string, WebGLTexture][] = [["color", p.color], ["matte", pictures.color === pictures.matte ? p.color : p.matte], ["soft", soft.texture], ["near", near.texture]];
  draw(p, p.programs.people, null, to, sources, (at) => {
    gl.uniform1f(at("stacked"), pictures.stacked ? 1 : 0);
    gl.uniform1f(at("mode"), mode);
    gl.uniform4f(at("fill"), ...rgba(look.color));
  });
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(canvas, 0, canvas.height - to.height, to.width, to.height, 0, 0, to.width, to.height);
  if (look.shade) {
    const { x, y, rx, ry, clear, dark } = look.shade;
    const dim = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    dim.addColorStop(Math.min(1, clear / 100), "rgba(0,0,0,0)");
    dim.addColorStop(1, `rgba(0,0,0,${dark})`);
    ctx.globalCompositeOperation = "source-atop";
    ctx.save();
    ctx.translate(x * to.width, y * to.height);
    ctx.scale(rx * to.width, ry * to.height);
    ctx.fillStyle = dim;
    ctx.fillRect(-x / rx, -y / ry, 1 / rx, 1 / ry);
    ctx.restore();
  }
  ctx.globalCompositeOperation = "source-over";
}
