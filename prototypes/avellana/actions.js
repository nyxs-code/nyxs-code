import { gripRadius, lensHeight } from './grip.js'
import { laptop } from './laptop.js'
import { createProps } from './props.js'
import * as T from 'three'

export function createActions(model) {
  const { sin, cos } = Math
  const props = new T.Group()
  model.parent.add(props)
  props.scale.setScalar(0.001)
  props.position.set(-0.64, 0, 0.1)
  function add(geo, color, x, y, z, parent = props) {
    const obj = new T.Mesh(
      geo,
      new T.MeshStandardMaterial({ color, roughness: 0.36, metalness: 0.09, side: T.DoubleSide }),
    )
    obj.position.set(x, y, z)
    parent.add(obj)
    return obj
  }
  function icon(points, color, x, y) {
    const shape = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)))
    return add(new T.ShapeGeometry(shape), color, x, y, 380)
  }
  const gold = 0xffd477
  const sparkle = (x, y) =>
    icon(
      [
        [0, 49],
        [11, 12],
        [38, 0],
        [11, -10],
        [0, -49],
        [-11, -10],
        [-38, 0],
        [-11, 12],
      ],
      gold,
      x,
      y,
    )
  const stars = [sparkle(906, 436)]
  const tool = new T.Group()
  const lens = new T.Group()
  props.add(tool)
  tool.add(lens)
  add(new T.TorusGeometry(103, 13, 10, 48), 0x195f5a, 0, 0, 0, lens)
  add(new T.TorusGeometry(92, 4, 8, 48), gold, 0, 0, 2, lens)
  tool.name = 'Magnifier'
  const glass = add(new T.CircleGeometry(90, 48), 0x92e7f5, 0, 0, 0, lens)
  Object.assign(glass.material, { transparent: true, opacity: 0.22, depthWrite: false })
  add(new T.TorusGeometry(73, 5, 6, 24, 1.02), 0xe6ffff, 0, 0, 6, lens).rotation.z = 1.8
  const top = lensHeight - 106
  const base = -66
  const shaft = new T.CylinderGeometry(gripRadius, gripRadius, top - base, 24, 12)
  const handle = add(shaft, 0x184c47, 0, 0, 0, tool)
  // Soft contact shadow where the fingers wrap around the shaft.
  const colors = []
  for (let i = 0; i < shaft.attributes.position.count; i++) {
    const y = shaft.attributes.position.getY(i) + (top + base) / 2
    const light = 0.46 + 0.54 * T.MathUtils.smoothstep(Math.abs(y), 23, 55)
    colors.push(light, light, light)
  }
  shaft.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  handle.material.vertexColors = true
  handle.name = 'Handle'
  const cap = add(new T.CylinderGeometry(15, 14, 8, 24), gold, 0, base, 0, tool)
  const ferrule = add(new T.CylinderGeometry(17, 17, 22, 24), gold, 0, top - 28, 0, tool)
  const bang = icon(
    [
      [-18, 72],
      [18, 72],
      [10, -18],
      [-10, -18],
    ],
    0xff9655,
    881,
    473,
  )
  const point = add(new T.SphereGeometry(16, 12, 8), 0xff9655, 881, 409, 380)
  const beads = Array.from({ length: 3 }, () => add(new T.SphereGeometry(29, 18, 12), 0xffdfa9, 0, 0, 380))
  const moonShape = new T.Shape()
  moonShape.absarc(0, 0, 66, Math.PI * 0.5, Math.PI * 2, false)
  moonShape.bezierCurveTo(6, -20, -20, 12, 0, 66)
  const moon = add(new T.ShapeGeometry(moonShape), gold, 922, 483, 370)
  const letters = [0, 1, 2].map(() =>
    icon(
      [
        [-23, 23],
        [23, 23],
        [23, 14],
        [-8, -12],
        [23, -12],
        [23, -23],
        [-23, -23],
        [-23, -14],
        [8, 12],
        [-23, 12],
      ],
      0xd5ebff,
      0,
      0,
    ),
  )
  const confetti = new T.InstancedMesh(
    new T.BoxGeometry(19, 37, 4),
    new T.MeshStandardMaterial({ roughness: 0.5 }),
    30,
  )
  confetti.frustumCulled = false
  props.add(confetti)
  const particle = new T.Object3D()
  for (let i = 0; i < 30; i++) confetti.setColorAt(i, new T.Color([gold, 0x64eed8, 0xff8294, 0xf6eaff][i % 4]))
  const type = laptop(props)
  const act = createProps(props, model)
  const ease = T.MathUtils.smootherstep
  const scale = (obj, f) => {
    obj.visible = f > 0.001
    obj.scale.setScalar(f)
  }
  return (mood, t, p, hand) => {
    for (const obj of props.children) obj.visible = false
    type(p)
    act(mood, t, p, hand)
    if (mood === 'think') {
      beads.forEach((dot, i) => {
        const pulse = (0.5 + 0.5 * cos(p.cycle * 2.5 - i * 1.4)) ** 3
        scale(dot, (0.83 + 0.34 * pulse) * ease(t, 0.15 + i * 0.13, 0.5 + i * 0.13))
        dot.position.set(866 + i * 96, 505 + 54 * pulse, 360)
        dot.material.emissive.setRGB(pulse * 0.31, pulse * 0.23, pulse * 0.13)
      })
    } else if (mood === 'search') {
      // Pivot the whole tool inside the closed hand. Only the length and optical end grow.
      const size = ease(p.inspect, 0.18, 0.63)
      tool.visible = size > 0.001
      tool.quaternion.copy(hand.quaternion)
      tool.position.copy(hand.position)
      const upper = 44 + (top - 44) * size
      const lower = -39 + (base + 39) * size
      handle.scale.y = (upper - lower) / (top - base)
      handle.position.y = (upper + lower) / 2
      cap.position.y = lower
      ferrule.position.y = upper - 28 * size
      ferrule.scale.y = size
      scale(lens, size)
      lens.position.y = upper + (lensHeight - top) * size
      scale(stars[0], p.found * (0.93 + 0.19 * sin(t * 14)))
    } else if (mood === 'celebrate') {
      confetti.visible = t > 0.36 && t < 2.95
      if (!confetti.visible) return
      for (let i = 0; i < 30; i++) {
        const age = t - 0.39 - (i % 7) * 0.078
        const side = i % 2 ? 1 : -1
        const vx = side * (80 + ((i * 53) % 395)),
          vy = 610 + ((i * 147) % 340)
        const fall = 1.42,
          drift = (1 - Math.exp(-fall * age)) / fall
        particle.position.set(
          536 + side * 215 + vx * drift + 31 * sin(age * 5 + i),
          218 + (vy + 610) * drift - 610 * age,
          311 + 77 * sin(i * 1.56 + age),
        )
        particle.rotation.set(age * 9 + i, age * 7, age * 5 + i)
        particle.scale.setScalar(ease(age, 0, 0.12) * (1 - ease(age, 1.49, 1.94)))
        particle.updateMatrix()
        confetti.setMatrixAt(i, particle.matrix)
      }
      confetti.instanceMatrix.needsUpdate = true
    } else if (mood === 'surprised') {
      const f = p.show * (1 + 0.22 * p.recoil)
      scale(bang, f)
      scale(point, f)
      bang.rotation.z = 0.12 * sin(t * 12) * p.recoil
    } else if (mood === 'sleep') {
      scale(moon, (0.93 + 0.075 * sin(p.cycle)) * ease(p.asleep, 0.5, 1))
      letters.forEach((obj, i) => {
        const u = (t / 3 + i / 3) % 1
        obj.position.set(702 + 85 * u + 19 * sin(6 * u), 289 + 261 * u, 370)
        obj.rotation.z = 0.24 * sin(u * 5)
        scale(obj, (0.45 + 0.76 * u) * sin(Math.PI * u) * ease(p.asleep, 0.8, 1))
      })
    }
  }
}
