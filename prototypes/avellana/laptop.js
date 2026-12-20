import * as T from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

export function laptop(parent) {
  const computer = new T.Group(),
    lid = new T.Group()
  parent.add(computer)
  computer.add(lid)
  const graphite = new T.MeshStandardMaterial({ color: 0x283040, roughness: 0.46, metalness: 0.28 })
  const shell = new T.MeshStandardMaterial({ color: 0x476074, roughness: 0.34, metalness: 0.24 })
  const gold = new T.MeshStandardMaterial({ color: 0xffcc84, roughness: 0.39, metalness: 0.28 })
  function block(parent, w, h, d, x, y, z, mat, r = 4) {
    const mesh = new T.Mesh(new RoundedBoxGeometry(w, h, d, 2, r), mat)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  block(computer, 352, 16, 195, 0, 0, 0, shell, 7)
  block(computer, 336, 5, 138, 0, 7, 15, graphite)
  // Short folding desk. Its front feet meet the same floor as the hind paws.
  const desk = new T.Group()
  parent.add(desk)
  const timber = new T.MeshStandardMaterial({ color: 0xa6562e, roughness: 0.78 })
  block(desk, 451, 28, 226, 0, -14, 0, timber, 12)
  block(desk, 455, 12, 230, 0, 0, 0, gold, 6)
  for (const x of [-192, 192]) {
    block(desk, 21, 274, 25, x, -155, 58, graphite, 7).rotation.z = Math.sign(x) * 0.09
    block(desk, 34, 14, 40, x * 1.063, -291, 58, timber, 5)
  }
  const keys = new T.InstancedMesh(new RoundedBoxGeometry(21, 6, 21, 1, 3), shell, 60)
  computer.add(keys)
  const transform = new T.Matrix4()
  lid.position.set(0, 10, 88)
  block(lid, 350, 181, 17, 0, 89, 0, shell, 8)
  block(lid, 335, 168, 4, 0, 89, -8, graphite)
  const screen = new T.MeshBasicMaterial({ color: 0x182534 })
  block(lid, 320, 153, 2, 0, 89, -10, screen)
  const line = new T.MeshBasicMaterial({ color: 0x7ed9c4 })
  const lines = new T.InstancedMesh(new T.BoxGeometry(1, 6, 1), line, 11)
  lid.add(lines)
  for (let i = 0; i < 11; i++) {
    const w = 42 + ((73 * i) % 145)
    lines.setMatrixAt(i, transform.makeScale(w, 1, 1).setPosition(137 - (i % 3) * 18 - w / 2, 151 - i * 12, -12))
    lines.setColorAt(i, new T.Color([0xf6fff6, 0xff9e6d, 0x83ccfa][i % 3]))
  }
  const badge = block(lid, 62, 62, 4, 0, 89, 9, graphite, 2)
  badge.rotation.z = Math.PI / 4
  for (const x of [-13, 13]) block(lid, 6, 33, 4, x, 89, 13, gold, 2)
  block(lid, 6, 41, 4, 0, 89, 13, gold, 2).rotation.z = 0.69
  return (p) => {
    desk.visible = computer.visible = p.open > 0.001
    // It grows from the floor, with a little stretch on the way.
    const rise = p.open * (1 + 0.5 * p.open * (1 - p.open))
    desk.position.set(543, -613 + 298 * rise, 316)
    desk.scale.set(p.open, rise, p.open)
    desk.rotation.y = 0.095
    if (!desk.visible) return
    computer.visible = p.carry > 0.001
    computer.position.set(543, -294 + p.fall, 312)
    computer.scale.setScalar(Math.max(0.001, p.carry))
    computer.rotation.set(0.08, 0.095, 0)
    lid.rotation.x = -Math.PI / 2 + 1.98 * p.hinge
    for (let i = 0; i < 60; i++) {
      const key = i === 17 ? p.pressR : i === 26 ? p.pressL : 0
      keys.setMatrixAt(
        i,
        transform.makeTranslation(((i % 12) - 5.5) * 27, 12 - key * 3, Math.floor(i / 12) * 26 - 35),
      )
    }
    keys.instanceMatrix.needsUpdate = true
  }
}
