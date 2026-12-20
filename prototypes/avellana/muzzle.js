import * as T from 'three'

const { sin, cos, abs, pow, max, min, PI, asin, exp } = Math
const smooth = T.MathUtils.smoothstep
const center = 34,
  half = 52
const tilt = 0.227
function point(x, y, z) {
  return new T.Vector3(x * cos(tilt) + y * sin(tilt), x * sin(tilt) - y * cos(tilt), z)
}

// Replace the baked grin with unmarked fur from either side of the muzzle.
// Keep the original nose and the short groove directly below it.
export function coatSample(x, y, X, Y) {
  if (y < 92 || y > 155 || abs(x - center) > 86) return [X, Y]
  const a = abs(x - center)
  const amount = smooth(y, 92, 108) * (1 - smooth(y, 137, 155)) * (1 - smooth(a, 63, 86))
  if (y < 108 && a < 5) return [X, Y]
  const sample = center + Math.sign(x - center || 1) * (72 + a * 0.31)
  return [X + amount * (sample - x) * cos(tilt), Y - amount * (sample - x) * sin(tilt)]
}

function fixNormals(geo) {
  const norms = geo.attributes.normal
  const v = new T.Vector3()
  for (let i = 0; i < norms.count; i++) {
    v.fromBufferAttribute(norms, i)
    if (v.lengthSq() < 1e-9) norms.setXYZ(i, 0, 0, 1)
  }
}
function geometry(name, poses, indices, colors, uv) {
  const geo = new T.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new T.Float32BufferAttribute(poses[0], 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  if (uv) geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.computeVertexNormals()
  fixNormals(geo)
  geo.morphTargetsRelative = true
  geo.morphAttributes.position = []
  geo.morphAttributes.normal = []
  for (const [idx, key] of ['JawOpen', 'JawRound'].entries()) {
    const target = new T.BufferGeometry()
    target.setIndex(geo.index)
    target.setAttribute('position', new T.Float32BufferAttribute(poses[idx + 1], 3))
    target.computeVertexNormals()
    fixNormals(target)
    for (const attr of ['position', 'normal']) {
      const relative = target.attributes[attr]
      const base = geo.attributes[attr]
      for (let i = 0; i < relative.array.length; i++) relative.array[i] -= base.array[i]
      relative.name = key
      geo.morphAttributes[attr].push(relative)
    }
  }
  geo.name = name
  return geo
}

export function buildFace(head, line, material, curve) {
  // Densify only the facial area around the lips. Two separate edges run
  // between the corners. There are no triangles spanning the opening.
  const cols = [],
    rows = []
  const span = 32
  const radius = line(0.6)(0.75).p
  for (let i = 0; i <= 56; i++) {
    const angle = 2 * PI * (i / 56 - 0.5)
    if (angle < asin((center - half - 3) / radius) || angle > asin((center + half + 3) / radius)) cols.push(angle)
  }
  for (let i = 0; i <= span; i++) cols.push(asin((center + half * ((2 * i) / span - 1)) / radius))
  cols.sort((a, b) => a - b)
  const start = cols.indexOf(asin((center - half) / radius))
  const end = start + span
  for (let j = 0; j <= 46; j++) {
    const y = curve.getPoint(j / 46).y
    if (y < 79 || y > 189) rows.push({ y, t: j / 46 })
  }
  for (const delta of [-31, -24, -17, -11, -6, -3.2, -1.6, 0, 0, 1.6, 3.2, 6, 11, 17, 24, 33, 43, 54, 66, 75]) {
    rows.push({ y: 112 + delta })
  }
  rows.sort((a, b) => a.y - b.y)
  const split = rows.findIndex((row) => row.y === 112)
  const vCount = cols.length
  function latitude(y) {
    let a = 0.4,
      b = 0.84
    for (let i = 0; i < 19; i++) {
      const t = (a + b) * 0.5
      if (curve.getPoint(t).y < y) a = t
      else b = t
    }
    return (a + b) * 0.5
  }
  const poses = [[], [], []],
    indices = [],
    colors = [],
    uv = [],
    grid = []
  for (let j = 0; j < rows.length; j++) {
    const baseY = rows[j].y
    const delta = baseY - 112
    const lower = j > split
    const row = []
    grid.push(row)
    for (let i = 0; i < cols.length; i++) {
      const u = cols[i] / (2 * PI) + 0.5
      const fraction = (radius * sin(cols[i]) - center) / half
      const a = abs(fraction)
      const front = cos(cols[i]) > 0.5
      if (j === split + 1 && (i <= start || i >= end)) {
        row.push(grid[split][i])
        continue
      }
      const seam = front ? (11 * sin(min(1, a) * PI) - 6 * a * a) * (1 - smooth(a, 1, 1.45)) : 0
      const contour = baseY + seam * (1 - smooth(abs(delta), 2, 42))
      const v = rows[j].t ?? latitude(contour)
      const { p: x, y, Z } = line(v)(u)
      const edge = front ? 1 - smooth(a, 1, 1.3) : 0
      const crease = edge * (1 - smooth(abs(delta), 0, 5))
      const lipTint = (front ? 1 - smooth(a, 0.89, 1.06) : 0) * (1 - smooth(abs(delta), 0.5, 5.5))
      const fullness = edge * exp(-(((abs(delta) - 7) / 7) ** 2))
      const z = Z - crease * 3.5 + fullness * 3.2
      row.push(poses[0].length / 3)
      uv.push((4 + u * 1016) / 1536, 1 - (4 + v * 532) / 1536)
      colors.push(1 - 0.9 * lipTint, 1 - 0.966 * lipTint, 1 - 0.97 * lipTint)
      for (let k = 0; k < 3; k++) {
        const round = k === 2
        let px = x,
          py = y,
          pz = z
        if (k !== 0 && front) {
          const contact = pow(max(0, 1 - a * a), round ? 0.53 : 0.76)
          const roll = 1 - smooth(abs(delta), 1, lower ? 85 : 39)
          const gather = round ? 0.46 : 0.035
          px -= half * fraction * gather * (1 - smooth(a, 1, 2.3)) * (1 - smooth(abs(delta), 2, 69))
          // Relax the smile as the corners draw together. The lower lip shares
          // the chin hinge; the upper lip remains attached to the maxilla.
          py += (round ? 20 * edge - 22 * contact - seam : -0.63 * seam) * roll
          pz += gather * (9 + 24 * smooth(a, 0, 1)) * roll * (1 - smooth(a, 1, 1.9))
          if (lower) {
            const cheek = (1 - smooth(abs(x - center), 24, 164)) * smooth(Z, 48, 151)
            const weight = T.MathUtils.lerp(contact, cheek, smooth(delta, 0, 64))
            const angle = weight * (round ? 0.268 : 0.265)
            const dy = py - 79,
              dz = pz - 76
            py = 79 + dy * cos(angle) + dz * sin(angle)
            pz = 76 + dz * cos(angle) - dy * sin(angle) + weight * 12
          } else {
            py -= contact * roll * (round ? 1 : 3)
          }
        }
        if (k !== 0 && lower) {
          // Carry the underside of the chin down as the jaw pivots.
          const chin = smooth(delta, 1, 73) * (1 - smooth(abs(x - 26), 12, 158)) * smooth(Z, -130, 80)
          py += chin * 18
          pz += chin * 9
        }
        poses[k].push(...point(px, py, pz).toArray())
      }
    }
    if (j && j !== split + 1) {
      const prev = grid[j - 1]
      for (let i = 1; i < cols.length; i++) {
        indices.push(prev[i - 1], row[i - 1], row[i], prev[i - 1], row[i], prev[i])
      }
    }
  }
  const skin = material.clone()
  skin.vertexColors = true
  const face = new T.Mesh(geometry('Face', poses, indices, colors, uv), skin)
  face.name = 'Muzzle'
  head.add(face)

  // Loft a continuous recessed pouch from the upper edge to the lower edge.
  // Both rims copy the exact boundary coordinates in every blend shape.
  const lining = [[], [], []],
    liningIndex = [],
    liningColors = []
  const stages = [0, 0.025, 0.085, 0.22, 0.4, 0.6, 0.78, 0.915, 0.975, 1]
  for (let j = 0; j < stages.length; j++) {
    const f = stages[j],
      inside = sin(PI * f)
    for (let i = 0; i <= span; i++) {
      const w = Math.sqrt(max(0, 1 - ((i * 2) / span - 1) ** 2))
      for (let k = 0; k < 3; k++) {
        const top = new T.Vector3().fromArray(poses[k], 3 * grid[split][start + i])
        const bottom = new T.Vector3().fromArray(poses[k], 3 * grid[split + 1][start + i])
        const v = top.lerp(bottom, f)
        v.z -= inside * w * 82
        v.addScaledVector(point(0, 1, 0), -sin(2 * PI * f) * 12 * w)
        lining[k].push(...v.toArray())
      }
      const light = (1 - inside) ** 3
      liningColors.push(0.031 + 0.072 * light, 0.003 + 0.009 * light, 0.006 + 0.009 * light)
      if (i * j) {
        const b = j * (span + 1) + i
        liningIndex.push(b - span - 2, b - 1, b, b - span - 2, b, b - span - 1)
      }
    }
  }
  const inner = new T.Mesh(
    geometry('MouthCavity', lining, liningIndex, liningColors),
    new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.98 }),
  )
  inner.name = 'MouthCavity'
  head.add(inner)
  // The tongue has volume and stays behind the front of the lower lip.
  const tongueGeo = new T.SphereGeometry(1, 24, 14)
  const tonguePos = tongueGeo.attributes.position
  const tongue = [[], [], []],
    tongueColors = []
  for (let i = 0; i < tonguePos.count; i++) {
    const x = tonguePos.getX(i),
      y = tonguePos.getY(i),
      z = tonguePos.getZ(i)
    const light = 0.34 + 0.43 * max(0, y) + 0.28 * max(0, z)
    tongueColors.push(0.81 * light, 0.112 * light, 0.138 * light)
    for (let k = 0; k < 3; k++) {
      const open = k > 0,
        round = k === 2
      const v = point(
        center + x * (round ? 17 : 31),
        (open ? (round ? 159 : 155) : 125) - y * (open ? 10 : 5) + z * 3,
        (open ? 215 : 220) + z * 20,
      )
      tongue[k].push(...v.toArray())
    }
  }
  const tip = new T.Mesh(
    geometry('Tongue', tongue, Array.from(tongueGeo.index.array), tongueColors),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 }),
  )
  tip.name = 'Tongue'
  head.add(tip)
}
