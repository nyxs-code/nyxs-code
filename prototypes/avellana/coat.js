import * as T from 'three'

// Sample by triangle area, once per mesh. Each GPU instance is a tapered strand
// rooted on the surface. The same color atlas is used by the underlying skin.
export function addCoat(model, compact) {
  const layers = []
  let state = 368
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647
  const profiles = {
    Head: [42000, 17],
    Body: [39000, 23],
    Tail: [56000, 41],
    EarL: [4800, 16],
    EarR: [4800, 16],
    Crest: [3400, 21],
    FootL: [2800, 9],
    FootR: [2800, 9],
    LeftArm: [5100, 11],
    RightArm: [5100, 11],
  }
  const a = new T.Vector3(),
    b = a.clone(),
    c = a.clone(),
    p = a.clone(),
    n = a.clone(),
    dir = a.clone()
  for (const [name, [budget, length]] of Object.entries(profiles)) {
    const obj = model.getObjectByName(name)
    const mesh = name === 'Head' ? obj.getObjectByName('Muzzle') : obj.children[0]
    const geo = mesh.geometry
    const { position, uv, normal } = geo.attributes
    const index = geo.index.array
    const areas = new Float32Array(index.length / 3)
    let area = 0
    for (let i = 0; i < index.length; i += 3) {
      a.fromBufferAttribute(position, index[i])
      b.fromBufferAttribute(position, index[i + 1]).sub(a)
      c.fromBufferAttribute(position, index[i + 2]).sub(a)
      areas[i / 3] = area += b.cross(c).length()
    }
    const limit = compact ? Math.ceil(budget * 0.4) : budget
    const roots = new Float32Array(limit * 3),
      directions = new Float32Array(limit * 3)
    const normals = new Float32Array(limit * 3),
      paint = new Float32Array(limit * 4)
    const jaw = name === 'Head' ? geo.morphAttributes.position.map(() => new Float32Array(limit * 3)) : null
    const grip = name === 'RightArm' ? [new Float32Array(limit * 3), new Float32Array(limit * 3)] : null
    let count = 0
    for (let j = 0; j < limit; j++) {
      let lo = 0,
        hi = areas.length - 1
      const choice = rand() * area
      while (lo < hi) {
        const m = (lo + hi) >> 1
        if (areas[m] < choice) lo = m + 1
        else hi = m
      }
      const i = lo * 3,
        i0 = index[i],
        i1 = index[i + 1],
        i2 = index[i + 2]
      const u = Math.sqrt(rand()),
        w0 = 1 - u,
        w1 = rand() * u,
        w2 = u - w1
      p.fromBufferAttribute(position, i0)
        .multiplyScalar(w0)
        .addScaledVector(a.fromBufferAttribute(position, i1), w1)
        .addScaledVector(a.fromBufferAttribute(position, i2), w2)
      n.fromBufferAttribute(normal, i0)
        .multiplyScalar(w0)
        .addScaledVector(a.fromBufferAttribute(normal, i1), w1)
        .addScaledVector(a.fromBufferAttribute(normal, i2), w2)
        .normalize()
      let len = length,
        lift = 0.49
      dir.set(0.36 * n.x, -1, -0.04)
      if (name === 'Head') {
        const x = 0.974 * p.x + 0.225 * p.y,
          y = 0.225 * p.x - 0.974 * p.y
        if (p.z > 65) {
          const r = Math.hypot(x - (x < 0 ? -123 : 154), y)
          if (r < 94 || Math.hypot(x - 33, y - 105) < 69) continue
          if (r < 115 || Math.hypot(x - 26, y - 86) < 92) len *= 0.43
        }
        dir.set(Math.tanh((x - 19) * 0.012), p.y * 0.004 + 0.14, -0.48)
        if (y > 40) len *= 1.24
      } else if (name === 'Tail') {
        dir.set(0.67 * Math.sin(p.y * 0.008 - 0.9), 1, 0.22)
        lift = 0.65
      } else if (name === 'Crest' || name.startsWith('Ear')) {
        dir.set(name === 'EarL' ? -0.46 : 0.2, 1, -0.16)
        if (p.z > 8 && n.z > 0.75) len *= 0.45
      } else if (name.endsWith('Arm')) {
        if (grip) {
          // Shorter hairs on the knuckles, bare claws.
          const v = 1 - uv.getY(i0)
          if (v > 1400 / 1536) continue
          len *= 1 - 0.7 * T.MathUtils.smoothstep(p.z, 125, 170)
        } else if (p.z > 146) continue
        dir.set((name === 'LeftArm' ? 1 : -1) * p.z * 0.007, -0.83, 0.3)
      } else if (name.startsWith('Foot')) {
        if (p.y < -46) continue
        dir.set(0, -0.41, 1)
      }
      const noise = rand()
      dir
        .addScaledVector(n, -n.dot(dir))
        .normalize()
        .addScaledVector(n, lift + 0.38 * rand())
      dir.x += 0.32 * (rand() - 0.5)
      dir.y += 0.25 * (rand() - 0.5)
      dir.z += 0.26 * (rand() - 0.5)
      dir.normalize().multiplyScalar(len * (0.54 + rand() * 0.94))
      p.addScaledVector(n, -0.9)
      const offsets = jaw ?? grip
      if (offsets)
        for (let k = 0; k < offsets.length; k++) {
          const displacement = grip && k === 1 ? geo.morphAttributes.normal[0] : geo.morphAttributes.position[k]
          a.fromBufferAttribute(displacement, i0)
            .multiplyScalar(w0)
            .addScaledVector(b.fromBufferAttribute(displacement, i1), w1)
            .addScaledVector(c.fromBufferAttribute(displacement, i2), w2)
            .toArray(offsets[k], count * 3)
        }
      p.toArray(roots, count * 3)
      n.toArray(normals, count * 3)
      dir.toArray(directions, count * 3)
      paint[count * 4] = w0 * uv.getX(i0) + w1 * uv.getX(i1) + w2 * uv.getX(i2)
      paint[count * 4 + 1] = w0 * uv.getY(i0) + w1 * uv.getY(i1) + w2 * uv.getY(i2)
      paint[count * 4 + 2] = 0.72 + noise * 0.53
      paint[count * 4 + 3] = (0.68 + rand() * 0.9) * (name === 'Tail' ? 1.6 : 1.19)
      count++
    }
    const g = new T.InstancedBufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    for (const [id, array, size] of [
      ['base', roots, 3],
      ['growth', directions, 3],
      ['surface', normals, 3],
      ['tone', paint, 4],
    ]) {
      g.setAttribute(id, new T.InstancedBufferAttribute(array, size))
    }
    g.instanceCount = count
    const mat = new T.ShaderMaterial({
      uniforms: { atlas: { value: mesh.material.map } },
      side: T.DoubleSide,
      vertexShader: `
        attribute vec3 base,growth,surface;
        attribute vec4 tone;
        varying vec3 color;
        uniform sampler2D atlas;
        void main(){
          vec3 norm=normalize(normalMatrix*surface);
          vec3 delta=mat3(modelViewMatrix)*growth;
          vec3 pos=(modelViewMatrix*vec4(base,1.)).xyz+delta*position.y;
          pos.xy+=vec2(delta.y,-delta.x)*inversesqrt(.00000001+dot(delta.xy,delta.xy))*position.x*tone.w*.00084;
          gl_Position=projectionMatrix*vec4(pos,1.);
          vec3 texel=texture2D(atlas,tone.xy).rgb;
          float key=max(dot(norm,normalize(vec3(-3.,4.,5.))),0.);
          float edge=pow(1.-abs(norm.z),3.);
          float rim=max(dot(norm,normalize(vec3(3.,4.,-3.))),0.);
          color=texel*tone.z*(.5+.49*key+position.y*.13+rim*.59)
            +vec3(1.,.71,.45)*edge*(.022+.11*position.y+.126*rim);
        }`,
      fragmentShader: `
        varying vec3 color;
        void main(){
          gl_FragColor=vec4(color,1.);
          #include <colorspace_fragment>
        }`,
    })
    if (jaw) {
      g.setAttribute('wide', new T.InstancedBufferAttribute(jaw[0], 3))
      g.setAttribute('roundJaw', new T.InstancedBufferAttribute(jaw[1], 3))
      mat.uniforms.opening = { value: mesh.morphTargetInfluences }
      mat.vertexShader =
        'attribute vec3 wide,roundJaw; uniform float opening[2];\n' +
        mat.vertexShader.replace('vec4(base,1.)', 'vec4(base+wide*opening[0]+roundJaw*opening[1],1.)')
    }
    if (grip) {
      g.setAttribute('gripOffset', new T.InstancedBufferAttribute(grip[0], 3))
      g.setAttribute('gripNormal', new T.InstancedBufferAttribute(grip[1], 3))
    }
    const strands = new T.Mesh(g, mat)
    strands.frustumCulled = false
    obj.add(strands)
    layers.push([g, count])
  }
  return (small) => {
    for (const [g, n] of layers) g.instanceCount = small ? Math.ceil(n * 0.21) : n
  }
}
