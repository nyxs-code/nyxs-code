import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { SKY_PART, skyLine } from "../../../../src-tauri/resources/video-template/nyxs/kit3d/skyLine";
import {
  colorSize,
  facesByFrame,
  frameLight,
  lightAndVoice,
  lightFindings,
  sentencesOf,
  skyByFrame,
  voiceFindings,
} from "../../../../src-tauri/resources/video-template/nyxs/lib/auditPicture.mjs";

type Finding = { code: string; severity: string; from: number; to: number; what: string };
type Light = ReturnType<typeof frameLight>;

const W = 20;
const H = 20;
/** A picture of one colour, with `paint` choosing other colours by pixel. */
const picture = (base: [number, number, number], paint: (x: number, y: number) => [number, number, number] | null = () => null) => {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.set(paint(x, y) ?? base, (y * W + x) * 3);
  return rgb;
};
const NAVY: [number, number, number] = [40, 48, 90];
const SKIN: [number, number, number] = [205, 160, 130];
const many = (n: number, light: Light) => Array.from({ length: n }, () => light);
const codes = (found: Finding[]) => found.map((x) => `${x.code} ${x.from}-${x.to}`);

describe("the light of a picture", () => {
  it("sizes the colour copies to the picture's shape", () => {
    expect(colorSize(1080, 1920)).toEqual([90, 160]);
    expect(colorSize(1440, 2560)).toEqual([90, 160]);
    expect(colorSize(1920, 1080)).toEqual([160, 90]);
  });

  it("counts what is brighter than #c8c4bc and where, but not the caption or a glow", () => {
    const lamp = picture(NAVY, (x, y) => (x < 4 && y < 4 ? [235, 232, 225] : null));
    const light = frameLight(lamp, W, H);
    expect(light.white).toBeCloseTo(16 / 400);
    expect(light.whiteAt?.[0]).toBeCloseTo(1.5 / W);
    // #c8c4bc itself is allowed.
    expect(frameLight(picture([0xc8, 0xc4, 0xbc]), W, H).white).toBe(0);
    expect(frameLight(lamp, W, H, { skip: [[0, 0, 0.25, 0.25]] }).white).toBe(0);
    expect(frameLight(lamp, W, H, { glow: [[0, 0, 0.25, 0.25]] }).white).toBe(0);
  });

  it("counts pure black apart from navy", () => {
    expect(frameLight(picture(NAVY), W, H).black).toBe(0);
    expect(frameLight(picture(NAVY, (x) => (x < 2 ? [3, 3, 5] : null)), W, H).black).toBeCloseTo(0.1);
  });

  it("measures a face and what is around its head", () => {
    const head = [0.3, 0.3, 0.7, 0.7];
    const inPixels = (x: number, y: number) => x >= 6 && x < 14 && y >= 6 && y < 14;
    const lit = frameLight(picture(NAVY, (x, y) => (inPixels(x, y) ? SKIN : null)), W, H, { faces: [{ id: "a", head }] });
    expect(lit.people).toHaveLength(1);
    expect(lit.people[0].y).toBeGreaterThan(0.3);
    expect(lit.people[0].contrast).toBeGreaterThan(0.2);
    const lost = frameLight(picture(SKIN), W, H, { faces: [{ id: "a", head }] });
    expect(lost.people[0].contrast).toBeLessThan(0.01);
    // Turned away, or too small to measure.
    expect(frameLight(picture(SKIN), W, H, { faces: [{ id: "a", head, back: true }, { id: "b", head: [0.1, 0.1, 0.15, 0.15] }] }).people).toEqual([]);
  });
});

describe("the light's findings", () => {
  const plain = frameLight(picture(NAVY), W, H);
  const lamp = frameLight(picture(NAVY, (x, y) => (x < 4 && y < 4 ? [240, 240, 240] : null)), W, H);
  const holes = frameLight(picture(NAVY, (x) => (x < 3 ? [0, 0, 0] : null)), W, H);
  const face = (rgb: [number, number, number], around: [number, number, number] = NAVY) =>
    frameLight(picture(around, (x, y) => (x >= 6 && x < 14 && y >= 6 && y < 14 ? rgb : null)), W, H, { faces: [{ id: "a", n: "Hugo", head: [0.3, 0.3, 0.7, 0.7] }] });

  it("finds nothing in a navy picture with a lit face", () => {
    expect(lightFindings(many(10, plain))).toEqual([]);
    expect(lightFindings(many(10, face(SKIN)))).toEqual([]);
  });

  it("tells a bright stretch once a shot, with its worst frame", () => {
    const found = lightFindings([...many(5, plain), ...many(4, lamp), plain, ...many(3, lamp)], { first: 100, shots: [{ from: 100, to: 110 }, { from: 110, to: 120 }] });
    expect(codes(found)).toEqual(["near-white 105-108", "near-white 110-112"]);
    expect(found[0]).toMatchObject({ severity: "medium" });
    expect(found[0].what).toContain("brighter than #c8c4bc at frame 105");
    // Two frames are a flicker, not a lamp.
    expect(lightFindings([plain, lamp, lamp, plain])).toEqual([]);
  });

  it("finds pure black, but not in a fade", () => {
    expect(codes(lightFindings(many(8, holes)))).toEqual(["pure-black 0-7"]);
    const dim = frameLight(picture([8, 9, 14], (x) => (x < 3 ? [0, 0, 0] : null)), W, H);
    expect(lightFindings([...many(20, plain), ...many(8, dim)])).toEqual([]);
  });

  it("finds a dark face and one lost against its background", () => {
    expect(codes(lightFindings(many(8, face([30, 22, 20]))))).toEqual(["dark-face 0-7"]);
    expect(lightFindings(many(8, face([30, 22, 20])))[0].what).toContain("Hugo");
    // Darker than half a lit picture.
    expect(codes(lightFindings(many(8, face([80, 60, 50], [200, 200, 190]))))).toContain("dark-face 0-7");
    expect(codes(lightFindings(many(8, face(SKIN, [200, 158, 132]))))).toEqual(["low-contrast 0-7"]);
    // Too few frames to tell.
    expect(lightFindings(many(4, face([30, 22, 20])))).toEqual([]);
  });
});

describe("the picture follows the voice", () => {
  const word = (text: string, startMs: number, endMs: number, over = {}) => ({ text, startMs, endMs, ...over });
  const captions = (words: object[]) => ({ width: 1080, height: 1920, fps: 30, tracks: [{ kind: "text", clips: [{ id: "c", type: "captions", from: 30, durationInFrames: 600, captions: words }] }] });

  it("splits the words into sentences, from the captions or the voice's words", () => {
    const comp = captions([word("A", 0, 300), word("town.", 300, 900), word("You", 1000, 1200), word("see,", 1200, 1500), word("it", 1600, 1800, { phraseEnd: true }), word("Then", 2000, 2400)]);
    expect(sentencesOf(comp, 30)).toEqual([
      { text: "A town.", from: 30, to: 57 },
      { text: "You see, it", from: 60, to: 84 },
      { text: "Then", from: 90, to: 102 },
    ]);
    expect(sentencesOf({ tracks: [] }, 30, { words: [word("Hi.", 0, 500), word("Bye.", 1000, 1500)] })).toEqual([
      { text: "Hi.", from: 0, to: 15 },
      { text: "Bye.", from: 30, to: 45 },
    ]);
  });

  const G = 8;
  const scene = (k: number) => Uint8Array.from({ length: G * G }, (_, i) => 60 + ((i * 37 + k) % 120));
  const still = (n: number, k = 0) => Array.from({ length: n }, () => scene(k));
  const sentence = { text: "Then the bridge fell.", from: 30, to: 90 };

  it("warns when a sentence starts on the same picture", () => {
    const found = voiceFindings(still(90), { fps: 30, sentences: [sentence] }) as Finding[];
    expect(codes(found)).toEqual(["picture-lags-voice 30-59"]);
    expect(found[0].what).toContain('"Then the bridge fell." starts at 1.0 s');
  });

  it("is quiet when the picture changes, a cut comes or the sentence is short", () => {
    expect(voiceFindings([...still(40), ...still(50, 50)], { fps: 30, sentences: [sentence] })).toEqual([]);
    expect(voiceFindings(still(90), { fps: 30, sentences: [sentence], cuts: [0, 35] })).toEqual([]);
    expect(voiceFindings(still(90), { fps: 30, sentences: [{ ...sentence, to: 45 }] })).toEqual([]);
    // Nothing before it to compare with.
    expect(voiceFindings(still(90), { first: 28, fps: 30, sentences: [sentence] })).toEqual([]);
  });
});

describe("a check's light and voice", () => {
  it("reads the colour copies frame by frame and joins both kinds", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyxs-light-"));
    try {
      const lamp = picture(NAVY, (x, y) => (x < 4 && y < 4 ? [240, 240, 240] : null));
      const colorFile = path.join(dir, "color.raw");
      fs.writeFileSync(colorFile, Buffer.concat(Array.from({ length: 6 }, () => Buffer.from(lamp))));
      const grey = Array.from({ length: 6 }, () => new Uint8Array(64).fill(90));
      const found = lightAndVoice({ colorFile, size: [W, H], pictures: grey, first: 10, comp: { tracks: [] }, fps: 30, projectDir: dir }) as Finding[];
      expect(codes(found)).toEqual(["near-white 10-15"]);
      // Under the caption it isn't counted.
      const captions = [{ from: 10, to: 16, box: [0, 0, 0.2, 0.2] }];
      expect(lightAndVoice({ colorFile, size: [W, H], pictures: grey, first: 10, captions, comp: { tracks: [] }, fps: 30, projectDir: dir })).toEqual([]);
      // A resting prop's note (a parked car) has no head: only the characters' are faces.
      const notes = [{ k: "prop", f: 10, id: "suv car", n: "suv car" }, { f: 10, id: "a", n: "Hugo", head: [0.3, 0.3, 0.7, 0.7] }];
      expect(codes(lightAndVoice({ colorFile, size: [W, H], pictures: grey, first: 10, notes, comp: { tracks: [] }, fps: 30, projectDir: dir }) as Finding[])).toEqual(["near-white 10-15"]);
      expect([...(facesByFrame(notes).get(10)?.keys() ?? [])]).toEqual(["a"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the sky is not a surface", () => {
  const CLOUD: [number, number, number] = [245, 245, 248];
  const SKY = Array.from({ length: 4 }, () => 0.5);

  it("leaves white clouds out of near-white, but not a wall or a character in front of the sky", () => {
    const clouds = picture(NAVY, (_, y) => (y < 4 ? CLOUD : null));
    expect(frameLight(clouds, W, H).white).toBeCloseTo(0.2);
    const seen = frameLight(clouds, W, H, { sky: SKY });
    expect(seen.white).toBe(0);
    expect(seen.skyWhite).toBeCloseTo(0.2);
    // Under the sky line it is a surface again.
    expect(frameLight(picture(NAVY, (_, y) => (y >= 12 && y < 16 ? CLOUD : null)), W, H, { sky: SKY }).white).toBeCloseTo(0.2);
    // A white shirt over the sky belongs to whoever wears it.
    const shirt = picture(NAVY, (x, y) => (x >= 8 && x < 12 && y >= 2 && y < 8 ? CLOUD : null));
    const hugo = { id: "a", head: [0.4, 0.05, 0.6, 0.15], foot: [0.5, 0.9] };
    expect(frameLight(shirt, W, H, { sky: SKY, faces: [hugo] }).white).toBeCloseTo(24 / 400);
  });

  it("tells a very pale sky apart, and lower", () => {
    const cloudy = frameLight(picture(NAVY, (_, y) => (y < 2 ? CLOUD : null)), W, H, { sky: SKY });
    const pale = frameLight(picture(NAVY, (_, y) => (y < 8 ? CLOUD : null)), W, H, { sky: SKY });
    expect(lightFindings(many(10, cloudy))).toEqual([]);
    const found = lightFindings(many(10, pale));
    expect(codes(found)).toEqual(["bright-sky 0-9"]);
    expect(found[0].severity).toBe("low");
  });

  it("reads the kit's sky notes by frame", () => {
    const sky = skyByFrame([{ k: "sky", f: 4, top: SKY }, { f: 4, id: "a", head: [0, 0, 1, 1] }, { k: "prop", f: 6 }]);
    expect([...sky.keys()]).toEqual([4]);
  });

  it("finds the sky line over the solids the camera sees, clouds left out", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 9 / 16, 0.1, 1000);
    camera.position.set(0, 1.6, 10);
    camera.lookAt(0, 1.6, 0);
    // A wall in front, its top at the camera's height: the lower half of the picture.
    const wall = new THREE.Mesh(new THREE.BoxGeometry(400, 1.6, 0.2));
    wall.position.set(0, 0.8, 0);
    scene.add(wall);
    const cloud = new THREE.Group();
    cloud.userData = SKY_PART;
    const puff = new THREE.Mesh(new THREE.SphereGeometry(1));
    puff.position.set(0, 5, 0);
    cloud.add(puff);
    scene.add(cloud);
    const top = skyLine(scene, camera);
    expect(top).toHaveLength(24);
    for (const t of top) expect(t).toBeCloseTo(0.5, 1);
    // Untagged, the cloud hides the sky behind it.
    cloud.userData = {};
    const hidden = skyLine(scene, camera);
    expect(hidden[12]).toBeLessThan(0.4);
    expect(hidden[0]).toBeCloseTo(0.5, 1);
    // Inside a room there is no sky.
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(30, 10, 30)));
    expect(skyLine(scene, camera).every((t) => t === 0)).toBe(true);
  });
});
