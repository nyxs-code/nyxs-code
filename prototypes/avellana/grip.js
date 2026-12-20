import * as T from 'three'

// In the right arm's bind space, +Y is the axis of the lens handle.
// The grip origin is the centre of its shaft between the two middle fingers.
export const gripCenter = new T.Vector3(-104, -100, 165)
export const gripRadius = 14
export const lensHeight = 236
const { sin, cos, PI } = Math
const smooth = T.MathUtils.smoothstep
const palm = new T.CatmullRomCurve3(
  [
    new T.Vector3(52, -13, -11),
    new T.Vector3(40, -8, -5),
    new T.Vector3(29, -3, -5),
    new T.Vector3(22, 0, -16),
    new T.Vector3(10, 0, -25),
    new T.Vector3(-3, 0, -24),
    new T.Vector3(-15, 0, -21),
  ],
  false,
  'catmullrom',
  0.38,
)

function holdPalm(p, t, theta) {
  if (t <= 0.54) return
  const u = (t - 0.54) / 0.46
  const center = palm.getPoint(u)
  const tangent = palm.getTangent(u)
  const depth = (21 - 10 * smooth(u, 0.25, 0.79)) * (1 - smooth(u, 0.81, 1))
  const width = (29 + 6 * sin(PI * u)) * Math.sqrt(1 - smooth(u, 0.54, 1))
  const dx = depth * cos(theta) * tangent.z
  const dz = -depth * cos(theta) * tangent.x
  const x = center.x + dx,
    z = center.z + dz
  const scale = Math.max(1, (gripRadius + 0.25) / Math.hypot(x, z))
  const target = new T.Vector3(x * scale, center.y - width * sin(theta), z * scale).add(gripCenter)
  p.lerp(target, smooth(t, 0.54, 0.72))
}

function holdFinger(p, digit, nail, t, theta) {
  const offset = (1.5 - digit) * 16.6
  const thickness = [8.25, 9.2, 9, 7.9][digit]
  const start = [-0.38, -0.4, -0.41, -0.35][digit]
  const end = [3, 3.45, 3.31, 2.8][digit]
  const angle = nail ? end - 0.23 + t * 0.64 : start + (end - start) * t
  const taper = nail ? 1 - 0.97 * smooth(t, 0.12, 1) : Math.sqrt(1 - smooth(t, 0.79, 1))
  const radius = nail ? 2.9 : thickness * (1.16 - 0.23 * smooth(t, 0.1, 0.62) + 0.08 * smooth(t, 0.65, 0.84))
  const pad = radius * taper
  // Keep the pad tangent to the shaft as the finger narrows. The short
  // curved claw approaches the handle from the far side of the fingertip.
  const axis = gripRadius + (nail ? 7.8 - 7.5 * smooth(t, 0, 1) : radius + 5.6 * (1 - smooth(t, 0, 0.32)))
  const radial = axis + pad * cos(theta)
  const y =
    offset * (1 - 0.12 * smooth(angle, 1.56, 3.31)) + 2.4 * sin(angle * 1.6 + digit * 0.47) - pad * sin(theta)
  p.set(radial * cos(angle), y, radial * sin(angle)).add(gripCenter)
}

// Build an alternate pose on exactly the same rings as the relaxed paw.
// Skinning follows the blend so the entire closed grasp can turn as one.
export function addGripShape(geometry, strip, digit, steps, sides) {
  const target = geometry.clone()
  const pos = target.attributes.position
  const p = new T.Vector3()
  for (let j = 0; j <= steps; j++) {
    for (let k = 0; k <= sides; k++) {
      const index = j * (sides + 1) + k
      const angle = 2 * PI * (k / sides - 0.5)
      p.fromBufferAttribute(pos, index)
      if (strip === 5) holdPalm(p, j / steps, angle)
      else holdFinger(p, digit, strip === 241, j / steps, angle)
      pos.setXYZ(index, p.x, p.y, p.z)
    }
  }
  target.computeVertexNormals()
  for (const key of ['position', 'normal']) {
    const delta = target.attributes[key]
    const original = geometry.attributes[key]
    for (let i = 0; i < delta.array.length; i++) delta.array[i] -= original.array[i]
    delta.name = 'Grip'
    geometry.morphAttributes[key] = [delta]
  }
  geometry.morphTargetsRelative = true
}
