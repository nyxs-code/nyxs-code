import { addGripShape } from './grip.js'
import { buildFace, coatSample } from './muzzle.js'
import * as T from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
const { sin, cos, PI, exp, abs, min, max } = Math
const clamp = (x) => min(1, max(0, x)),
  mix = (a, b, t) => a + (b - a) * t
const img = new Image()
img.src = 'design.png'
await img.decode()
const canvas = document.createElement('canvas')
canvas.width = canvas.height = 1536
const ctx = canvas.getContext('2d')
ctx.drawImage(img, 0, 0)
const src = ctx.getImageData(0, 0, 1254, 1254).data
ctx.fillStyle = '#b65521'
ctx.fillRect(0, 0, 1536, 1536)
const tex = new T.CanvasTexture(canvas)
tex.colorSpace = T.SRGBColorSpace
tex.userData.mimeType = 'image/jpeg'
const mat = new T.MeshStandardMaterial({ map: tex, roughness: 0.86 })
const root = new T.Group()
root.name = 'Avellana'
const copper = [197, 84, 29],
  milk = [255, 221, 182]
let seed = 41
function random() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
function group(name, x, y, z) {
  const g = new T.Group()
  g.name = name
  g.position.set(x, 625 - y, z)
  root.add(g)
  return g
}
const head = group('Head', 500, 424, 0),
  body = group('Body', 520, 1150, 0),
  tail = group('Tail', 630, 1100, -240)
// Each profile row gives height, center, half-width, depth and longitudinal offset.
function shape(parent, rect, rows, base, options = {}) {
  let { angle = 0, n = 32, m = 24, paint = () => 1, relief = () => 0 } = options
  const [left, top, w, h] = rect
  const curve = new T.CatmullRomCurve3(
    rows.map(([y, x, r]) => new T.Vector3(x, y, r)),
    false,
    'catmullrom',
    0.42,
  )
  const depth = new T.CatmullRomCurve3(
    rows.map(([y, x, r, d, z = 0]) => new T.Vector3(d, z, y)),
    false,
    'catmullrom',
    0.42,
  )
  function line(t) {
    const { x, y, z: r } = curve.getPoint(t),
      { x: d, y: offset } = depth.getPoint(t)
    return (u) => {
      const a = 2 * PI * (u - 0.5),
        c = cos(a),
        p = x + r * sin(a)
      const X = angle ? 500 + p * cos(angle) - y * sin(angle) : p,
        Y = angle ? 424 + p * sin(angle) + y * cos(angle) : y
      const Z = offset + d * c + relief(p, y) * max(0, c)
      return { X, Y, Z, c, p, y }
    }
  }
  n = Math.ceil((n * 0.72) / 2) * 2
  m = Math.ceil(m * 0.71)
  const positions = [],
    uv = [],
    indices = []
  for (let j = 0; j <= m; j++) {
    const row = line(j / m)
    for (let i = 0; i <= n; i++) {
      const { X, Y, Z } = row(i / n)
      positions.push(X - parent.position.x, 625 - Y - parent.position.y, Z - parent.position.z)
      uv.push((left + 4 + (i / n) * (w - 8)) / 1536, 1 - (top + 4 + (j / m) * (h - 8)) / 1536)
      const v = j * (n + 1) + i
      if (i * j) indices.push(v - n - 2, v - 1, v, v - n - 2, v, v - n - 1)
    }
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.computeVertexNormals()
  const norm = geo.attributes.normal
  for (let j = 0; j <= m; j++) {
    const i = j * (n + 1),
      v = new T.Vector3()
        .fromBufferAttribute(norm, i)
        .add(new T.Vector3().fromBufferAttribute(norm, i + n))
        .normalize()
    for (const k of [i, i + n]) norm.setXYZ(k, v.x, v.y, v.z)
  }
  if (parent === head) buildFace(head, line, mat, curve)
  else parent.add(new T.Mesh(geo, mat))
  const pixels = ctx.createImageData(w, h)
  for (let j = 0; j < h; j++) {
    const row = line(clamp((j - 3.5) / (h - 8)))
    for (let i = 0; i < w; i++) {
      const { X, Y, Z, c, p, y } = row(clamp((i - 3.5) / (w - 8)))
      const [tx, ty] = parent === head && c > 0 ? coatSample(p, y, X, Y) : [X, Y]
      const off = 4 * (Math.round(ty) * 1254 + Math.round(tx))
      const color = typeof base === 'function' ? base(p, y, c) : base
      const weight = (clamp((c - 0.13) * 2.6) * clamp(paint(p, y, X, Y, c)) * (src[off + 3] || 0)) / 255
      // Keep the strand direction continuous around the back of the mesh.
      const noise =
        0.998 + 0.094 * (random() - 0.5) + 0.013 * sin(i * 0.94 + sin(j * 0.075) + 0.17 * sin(i * 0.24 + j * 0.14))
      for (let k = 0; k < 3; k++)
        pixels.data[(j * w + i) * 4 + k] = mix(color[k] * noise, src[off + k] || 0, weight)
      pixels.data[(j * w + i) * 4 + 3] = 255
    }
  }
  ctx.putImageData(pixels, left, top)
}
const blend = (a, b, t) => a.map((v, k) => mix(v, b[k], clamp(t)))
shape(
  head,
  [0, 0, 1024, 540],
  [
    [-236, 0, 0, 0],
    [-215, 0, 110, 93],
    [-169, 0, 192, 166],
    [-90, 0, 237, 206],
    [0, 0, 258, 219],
    [60, 0, 300, 221],
    [112, 0, 318, 209],
    [161, 0, 291, 184],
    [202, 0, 205, 151],
    [227, 0, 118, 92],
    [235, 0, 0, 0],
  ],
  (x, y, c) =>
    blend(copper, milk, clamp((y - 34) / 45) * (0.75 + 0.25 * clamp((220 - y) / 69)) * clamp((c + 0.75) * 1.6)),
  {
    angle: -0.227,
    n: 72,
    m: 52,
    relief: (x, y) =>
      70 * exp(-((x - 28) ** 2 + (y - 70) ** 2) / 6550) +
      24 * exp(-((x - 25) ** 2 + (y - 98) ** 2) / 19000) +
      [154, -123].reduce((v, a) => v + 43 * exp(-((x - a) ** 2 + y * y) / 5200), 0),
    paint: (x, y, X, Y) => min((609 - Y) / 53, (y + 230) / 28, (810 - X) / 24),
  },
)
for (const s of [-1, 1]) {
  const ear = group(s < 0 ? 'EarL' : 'EarR', 500 + 165 * s - 34, 424 - 147 - 38 * s, -16)
  shape(
    ear,
    [1024 + (s + 1) * 128, 0, 256, 340],
    [
      [-385, 226 * s, 0, 0, -27],
      [-373, 224 * s, 25, 16, -28],
      [-335, 219 * s, 57, 32, -26],
      [-278, 206 * s, 80, 49, -22],
      [-210, 188 * s, 88, 58, -18],
      [-133, 171 * s, 63, 49, -16],
      [-101, 155 * s, 0, 0, -15],
    ],
    (x, y, c) =>
      blend(copper, [236, 122, 105], clamp((c - 0.58) * 5) * clamp((-y - 137) / 45) * clamp((y + 355) / 56)),
    {
      angle: -0.227,
      paint: (x, y, X) => min((-y - 135) / 30, (y + 351) / 38),
      relief: (x, y) => -35 * exp(-(((x - s * 203) / 46) ** 2 + ((y + 262) / 78) ** 2)),
    },
  )
}
shape(
  group('Crest', 460, 240, 81),
  [1024, 340, 300, 200],
  [
    [124, 464, 0, 0, 72],
    [136, 459, 31, 23, 76],
    [155, 464, 49, 31, 79],
    [206, 446, 71, 46, 87],
    [247, 460, 45, 39, 78],
    [286, 480, 0, 0, 86],
  ],
  copper,
  { n: 32, m: 18 },
)
shape(
  tail,
  [0, 540, 630, 996],
  [
    [198, 917, 0, 0, -314],
    [205, 908, 58, 55, -314],
    [230, 912, 118, 103, -312],
    [296, 948, 190, 170, -311],
    [402, 979, 224, 216, -325],
    [511, 979, 216, 217, -334],
    [599, 935, 185, 198, -337],
    [694, 876, 172, 181, -336],
    [824, 868, 207, 218, -326],
    [962, 814, 216, 204, -298],
    [1080, 739, 195, 159, -265],
    [1157, 645, 149, 101, -237],
    [1191, 571, 0, 0, -209],
  ],
  (x, y) => blend([171, 66, 21], [255, 216, 161], (613 - y + (x - 970) * 0.69) / 159),
  { n: 58, m: 59, paint: (x, y, X) => min((x - 824) / 56, (y - 211) / 43, (1184 - y) / 124, (1208 - x) / 47) },
)
// Continuous neck, chest and belly with a pale bib and contact shade under the chin.
shape(
  body,
  [630, 540, 600, 620],
  [
    [480, 510, 0, 0, -16],
    [531, 514, 122, 106, -12],
    [600, 518, 140, 127, -10],
    [655, 521, 139, 133, -7],
    [744, 523, 172, 157, -2],
    [837, 527, 182, 177, 4],
    [971, 530, 211, 211, 10],
    [1065, 534, 217, 209, 7],
    [1153, 535, 189, 164, 0],
    [1201, 535, 116, 104, -8],
    [1218, 535, 0, 0, -13],
  ],
  (x, y, c) => {
    const border =
      0.805 -
      0.055 * exp(-(((y - 714) / 76) ** 2)) +
      0.034 * sin(x * 0.047 + y * 0.034) * exp(-(((y - 780) / 140) ** 2)) +
      0.012 * sin(x * 0.53 + y * 0.29)
    const chest = clamp((c - border + 0.045) * 10) * clamp((y - 520) / 92)
    const shade = 0.49 + 0.5 * clamp((y - 623) / 157) - 0.27 * clamp((y - 1082) / 103)
    return blend([200, 87, 34], milk, chest).map((v) => shade * v)
  },
  { n: 54, m: 40, paint: () => 0 },
)
for (const s of [-1, 1]) {
  const i = (s + 1) / 2,
    x = 535 + s * 164
  shape(
    body,
    [1230 + i * 153, 540, 153, 330],
    [
      [883, x, 0, 0],
      [965, x + s * 14, 89, 119],
      [1075, x + s * 9, 107, 151],
      [1165, x, 93, 116],
      [1202, x, 41, 68],
      [1207, x, 0, 0],
    ],
    (x, y, c) => blend([173, 64, 16], [221, 110, 48], (1150 - y) / 211),
    { paint: () => 0 },
  )
  const foot = group(s < 0 ? 'FootL' : 'FootR', x - s * 28, 1183, 123)
  const footX = x - s * 28
  const paw = (x, y, c) => blend([152, 65, 28], [237, 141, 74], clamp((1234 - y) / 51) * (0.56 + 0.42 * c))
  shape(
    foot,
    [1230 + i * 153, 870, 153, 150],
    [
      [1137, footX, 0, 0, 140],
      [1155, footX, 54, 76, 153],
      [1189, footX, 77, 109, 159],
      [1226, footX, 77, 114, 162],
      [1237, footX, 60, 86, 165],
      [1238, footX, 0, 0, 165],
    ],
    paw,
    { n: 24, m: 16, paint: () => 0 },
  )
  for (let toe = -1; toe <= 1; toe++) {
    const tx = footX + toe * 46,
      depth = 235 - abs(toe) * 9
    shape(
      foot,
      [1070 + i * 228 + (toe + 1) * 76, 1160, 76, 118],
      [
        [1161, tx, 0, 0, depth - 12],
        [1175, tx, 22, 38, depth],
        [1209, tx, 29, 51, depth],
        [1232, tx, 24, 46, depth],
        [1238, tx, 0, 0, depth],
      ],
      paw,
      { n: 14, m: 12, paint: () => 0 },
    )
  }
  const arm = group(s < 0 ? 'LeftArm' : 'RightArm', 535 + s * 136, 749, 85)
  // Elliptical sections follow the bend. Each row is center, two radii and roll.
  function loft(rows, strip, height, sides = 18, digit = -1) {
    const positions = [],
      uv = [],
      indices = []
    const curves = [0, 3].map(
      (k) =>
        new T.CatmullRomCurve3(
          rows.map((r) => new T.Vector3(...r.slice(k, k + 3))),
          false,
          'catmullrom',
          0.36,
        ),
    )
    const steps = (strip === 5 ? 4 : 2) * (rows.length - 1)
    for (let j = 0; j <= steps; j++) {
      const t = j / steps
      const { x, y, z } = curves[0].getPoint(t)
      const { x: r, y: d, z: a } = curves[1].getPoint(t)
      for (let k = 0; k <= sides; k++) {
        const theta = 2 * PI * (k / sides - 0.5)
        const h =
          r *
          sin(theta) *
          (1 - 0.19 * clamp(-sin(theta)) * exp(-(((t - 0.39) / 0.17) ** 2)) * (strip === 5 ? 1 : 0))
        positions.push(s * (x - 136 + h * cos(a)), 749 - y - h * sin(a), z - 85 + d * cos(theta))
        uv.push((634 + i * 220 + (k / sides) * 212) / 1536, 1 - (1160 + strip + height * t) / 1536)
        const v = j * (sides + 1) + k
        if (k * j) {
          const a = v - sides - 2,
            b = v - 1,
            c = v - sides - 1
          if (s > 0) indices.push(a, b, v, a, v, c)
          else indices.push(a, v, b, a, c, v)
        }
      }
    }
    const geo = new T.BufferGeometry()
    geo.setIndex(indices)
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
    geo.computeVertexNormals()
    if (s > 0) addGripShape(geo, strip, digit, steps, sides)
    arm.add(new T.Mesh(geo, mat))
  }
  loft(
    [
      [103, 691, 43, 1, 1, 0],
      [136, 743, 80, 46, 51, 0],
      [159, 801, 123, 51, 51, 0.09],
      [155, 844, 163, 49, 52, 0.65],
      [132, 866, 196, 46, 45, 1.29],
      [105, 865, 222, 34, 34, 1.67],
      [82, 863, 239, 29, 26, 1.96],
      [66, 856, 251, 33, 23, 1.98],
      [48, 850, 258, 35, 19, 1.85],
      [34, 848, 259, 27, 12, 1.68],
      [30, 848, 260, 1, 1, 1.68],
    ],
    5,
    141,
    32,
  )
  // Four slim fingers curl back towards the palm. The middle pair reaches furthest.
  for (let digit = 0; digit < 4; digit++) {
    const offset = (digit - 1.5) * 16.3
    const tip = [21, 9, 12, 25][digit]
    const r = [7.8, 9.2, 9, 7.5][digit]
    const y = 847 + offset
    const z = 263 - Math.abs(offset) * 0.21
    loft(
      [
        [65 - offset * 0.23, y + 10, z - 6, 1, 1, 1.9],
        [52 - offset * 0.19, y + 4, z + 4, r, r + 2, 1.87],
        [37 - offset * 0.13, y, z + 9, r + 0.7, r + 2, 1.71],
        [tip + 9, y - 3 + offset * 0.11, z + 10, r, r, 1.51],
        [tip + 2, y + offset * 0.15, z + 3, r * 0.72, r * 0.8, 1.32],
        [tip, y + 3 + offset * 0.12, z - 3, 0.6, 0.6, 1.26],
      ],
      156,
      76,
      12,
      digit,
    )
    loft(
      [
        [tip + 6, y - 1 + offset * 0.12, z + 5, 3, 3, 1.36],
        [tip + 1, y + offset * 0.12, z + 4, 3.5, 3.6, 1.26],
        [tip - 2, y + 2 + offset * 0.12, z + 1, 2.1, 2.3, 1.12],
        [tip - 3, y + 5 + offset * 0.12, z - 3, 0.3, 0.3, 1.04],
      ],
      241,
      14,
      8,
      digit,
    )
  }
  const patch = ctx.createImageData(220, 260)
  for (let j = 0; j < 260; j++)
    for (let k = 0; k < 220; k++) {
      const finger = j >= 151
      const u = k / 220
      const t = finger ? (j - 156) / 76 : j / 146
      const fur = blend([205, 91, 38], [230, 151, 86], finger ? 0.92 : clamp((t - 0.42) * 2.3))
      const pigment = j >= 237 ? [102, 54, 33] : fur
      const value =
        (finger ? 0.54 + 0.46 * sin(PI * u) : 0.65 + 0.34 * clamp(t * 2.5)) * (1 + 0.09 * (random() - 0.5))
      const source = 4 * ((831 + Math.floor(j * 0.31)) * 1254 + 657 + Math.floor(k * 0.25))
      const fiber =
        (src[source] - 188) * 0.26 +
        13 * (random() - 0.5) +
        6 * sin(k * 0.73 + 0.06 * j + sin(j * 0.11) + sin(k * 0.27)) +
        8 * sin(k * 1.23 + sin(j * 0.19) + k * k * 0.007)
      for (let c = 0; c < 3; c++) patch.data[4 * (220 * j + k) + c] = (pigment[c] + fiber) * value
      patch.data[4 * (220 * j + k) + 3] = 255
    }
  ctx.putImageData(patch, 630 + i * 220, 1160)
}
for (const g of root.children) {
  if (g === head) continue
  const geo = mergeGeometries(g.children.map((o) => o.geometry))
  if (g.name === 'RightArm') {
    geo.morphTargetsRelative = true
    for (const attr of Object.values(geo.morphAttributes)) attr[0].name = 'Grip'
  }
  g.clear()
  g.add(new T.Mesh(geo, mat))
}
for (const g of [...root.children]) {
  if (['EarL', 'EarR', 'Crest'].includes(g.name)) {
    g.position.sub(head.position)
    head.add(g)
  }
}
root.scale.setScalar(0.001)
// Include both jaw movements in the portable file for viewers without the live rig.
const animations = ['Smile', 'Surprise'].map((name, target) => {
  const times = Array.from({ length: 49 }, (_, i) => i / 24)
  const weights = times.flatMap((t) => {
    const amount = T.MathUtils.smootherstep(t, 0.1, 0.84) - T.MathUtils.smootherstep(t, 1.16, 1.9)
    return target === 0 ? [amount, 0] : [0, amount]
  })
  return new T.AnimationClip(
    name,
    2,
    ['Muzzle', 'MouthCavity', 'Tongue'].map(
      (part) => new T.NumberKeyframeTrack(part + '.morphTargetInfluences', times, weights),
    ),
  )
})
const glb = await new GLTFExporter().parseAsync(root, { binary: true, maxTextureSize: 1024, animations })
window.result = await new Promise((resolve) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result)
  reader.readAsDataURL(new Blob([glb]))
})
