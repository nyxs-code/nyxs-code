import { gripCenter } from './grip.js'
import * as T from 'three'
import { sat } from './motion.mjs'

const { sin, cos, PI } = Math
const V = T.Vector3
const origin = new V()
const FOREARM_ROLL = -1.46
// Feed the same joint transform to both the skin and the strand roots.
function deform(part, uniforms, source, skin, coat) {
  const [mesh, hair] = part.children
  mesh.material = mesh.material.clone()
  mesh.material.customProgramCacheKey = () => source
  mesh.material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    if (part.name.endsWith('Arm')) {
      shader.uniforms.palmLight = uniforms.greeting
      shader.fragmentShader =
        'uniform float palmLight;\n' +
        shader.fragmentShader.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
       float pads=step(1310./1536.,1.-vMapUv.y)*(1.-step(1398./1536.,1.-vMapUv.y));
       diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.86,.34,.11),.51*pads*palmLight);`,
        )
    }
    shader.vertexShader =
      source +
      shader.vertexShader
        .replace('#include <morphnormal_vertex>', '#include <morphnormal_vertex>\n' + skin.normal)
        .replace('#include <morphtarget_vertex>', '#include <morphtarget_vertex>\n' + skin.position)
  }
  Object.assign(hair.material.uniforms, uniforms)
  hair.material.vertexShader =
    source +
    hair.material.vertexShader
      .replace('void main(){', 'void main(){\n' + coat)
      .replace('normalMatrix*surface', 'normalMatrix*furNormal')
      .replace('mat3(modelViewMatrix)*growth', 'mat3(modelViewMatrix)*furDirection')
      .replace('modelViewMatrix*vec4(base,1.)', 'modelViewMatrix*vec4(furRoot,1.)')
}

function plume(tail) {
  const curl = { value: new V() }
  deform(
    tail,
    { curl },
    `
  uniform vec3 curl;
  mat3 sway(vec3 p){
    float f=smoothstep(120.,960.,p.y);
    float a=curl.x*f,b=curl.y*f;
    return mat3(cos(a),sin(a),0.,-sin(a),cos(a),0.,0.,0.,1.)*
      mat3(1.,0.,0.,0.,cos(b),sin(b),0.,-sin(b),cos(b));
  }
  vec3 plumePos(vec3 p){
    vec3 spine=vec3(232.,356.,-80.);
    return mix(p,sway(p)*(p-spine)+spine,smoothstep(40.,528.,p.y));
  }
 `,
    { normal: 'objectNormal=sway(position)*objectNormal;', position: 'transformed=plumePos(position);' },
    `vec3 furRoot=plumePos(base);
   vec3 furNormal=sway(base)*surface;
   vec3 furDirection=sway(base)*growth;`,
  )
  return (p) => {
    tail.rotation.z = p.base * 0.68
    tail.rotation.y = p.side * 0.55
    tail.position.y = -475 + Math.max(-10, p.chest * 0.13)
    curl.value.set(p.tip * 1.24 - p.base * 0.55, p.side, 0)
  }
}

// Rest lengths and joint pivots come from the shoulder, elbow and wrist rings.
function pawPads(arm, side) {
  // In the relaxed hand's local coordinates, the palm faces -Z.
  const pads = new T.InstancedMesh(
    new T.SphereGeometry(1, 16, 10),
    new T.MeshStandardMaterial({ color: 0xc26a57, roughness: 0.87 }),
    5,
  )
  pads.name = 'PawPads'
  pads.frustumCulled = false
  arm.add(pads)
  pads.matrixAutoUpdate = false
  const t = new T.Object3D()
  const points = [
    [82, -104, 150, 16, 21, 7],
    [106, -73.5, 175, 7, 5.9, 5.8],
    [117, -89.9, 179, 8, 6.6, 6.2],
    [114, -106.2, 179, 8, 6.6, 6.2],
    [103, -122.5, 175, 7, 5.8, 5.8],
  ]
  return (matrix, open, curl, drag, hidden) => {
    pads.visible = !hidden
    pads.matrix.copy(matrix)
    pads.matrixWorldNeedsUpdate = true
    for (let i = 0; i < points.length; i++) {
      const [x, y, z, a, b, c] = points[i]
      const s = i ? T.MathUtils.smoothstep(x, 77, 125) : 0
      t.position.set(
        -side * (x + 16 * open * s),
        y + ((y + 98) * (0.39 * open + 0.13 * curl) + drag) * s,
        z - (10 * open + 18 * curl) * s,
      )
      t.scale.set(a, b, c)
      t.rotation.y = side * (i ? 0.12 : 0.45)
      t.updateMatrix()
      pads.setMatrixAt(i, t.matrix)
    }
    pads.instanceMatrix.needsUpdate = true
  }
}
function armRig(arm, side) {
  const updatePads = pawPads(arm, side)
  const elbow = new V(19 * side, -95, 78)
  const wrist = new V(-54 * side, -114, 154)
  const fore = wrist.clone().sub(elbow)
  const l1 = elbow.length(),
    l2 = fore.length()
  const matrices = [new T.Matrix4(), new T.Matrix4(), new T.Matrix4()]
  // Blend through joint-centred half rotations to keep volume in a bent elbow.
  const mids = [new T.Matrix4(), new T.Matrix4()]
  const midQ = new T.Quaternion()
  const greeting = { value: 0 },
    mend = { value: 0 },
    drag = { value: 0 }
  const flex = { value: 0 },
    grasp = { value: 0 }
  const source = `
  uniform mat4 joints[3];
  uniform float curl;
  uniform float greeting;
  uniform float mend;
  uniform float drag;
  uniform mat4 mids[2];
  mat4 limb(float u){
   float v=smoothstep(.20,.44,u);
   float w=smoothstep(.49,.71,u);
   mat4 pose=(joints[0]*(1.-v)+joints[1]*v)*(1.-w)+joints[2]*w;
   if(mend>0.){
     pose+=mend*(4.*v*(1.-v)*(mids[0]-.5*(joints[0]+joints[1]))
          +4.*w*(1.-w)*(mids[1]-.5*(joints[1]+joints[2])));
   }
   return pose;
  }
  vec3 finger(vec3 p,float u){
    float f=smoothstep(.746,.88,u);
    float d=smoothstep(77.,125.,abs(p.x));
    if(u>1.)p+=greeting*vec3(${(-16 * side).toFixed(1)},(p.y+98.)*.39,-10.)*d+vec3(0.,drag*d,0.);
    return p+vec3(0.,(p.y+98.)*.13,-18.)*curl*f*d;
  }
 `
  const mesh = arm.children[0],
    geo = mesh.geometry
  const uv = geo.attributes.uv
  const y0 = uv.getY(0),
    dy = uv.getY(40 * 33) - y0
  const shader =
    (side > 0 ? 'attribute vec3 gripOffset,gripNormal; uniform float grasp;\n' : '') +
    source +
    `float along(float y){return (y-${y0.toFixed(8)})/(${dy.toFixed(8)});}\n`
  deform(
    arm,
    { joints: { value: matrices }, curl: flex, grasp, greeting, mend, drag, mids: { value: mids } },
    shader,
    {
      normal: 'float uArm=along(uv.y); mat4 skinArm=limb(uArm); objectNormal=mat3(skinArm)*objectNormal;',
      position: 'transformed=(skinArm*vec4(finger(transformed,uArm),1.)).xyz;',
    },
    `float alongArm=along(tone.y);
     mat4 limbM=limb(alongArm);
     vec3 root=base,normalFur=surface,hairDir=growth;
     ${
       side > 0
         ? `root+=gripOffset*grasp;
     normalFur+=gripNormal*grasp;
     hairDir+=gripNormal*(grasp*.57*length(hairDir));`
         : ''
     }
     vec3 furRoot=(limbM*vec4(finger(root,alongArm),1.)).xyz;
     vec3 furDirection=mat3(limbM)*hairDir;
     vec3 furNormal=mat3(limbM)*normalFur;`,
  )
  const joint = new V(),
    dir = new V(),
    pole = new V(),
    goal = new V(),
    palm = new T.Object3D()
  const q = new T.Quaternion(),
    foreQ = q.clone(),
    handQ = q.clone(),
    rot = new T.Euler()
  const up0 = elbow.clone().normalize(),
    down0 = fore.clone().normalize()
  const offset = new V(),
    point = new V()
  function bind(mat, quat, from, to, size) {
    mat.makeRotationFromQuaternion(quat)
    if (size) mat.multiply(size)
    offset.copy(from).applyMatrix4(mat).negate().add(to)
    mat.setPosition(offset)
  }
  // The cheek is wider than the resting arm is long. For the greeting the
  // bones grow a little so the hand clears the face, as a drawn arm would.
  const upSize = new T.Matrix4(),
    foreSize = new T.Matrix4(),
    handSize = new T.Matrix4(),
    midSize = new T.Matrix4()
  function stretch(mat, { x, y, z }, length, width) {
    const k = length - width
    return mat.set(
      width + k * x * x, k * x * y, k * x * z, 0,
      k * x * y, width + k * y * y, k * y * z, 0,
      k * x * z, k * y * z, width + k * z * z, 0,
      0, 0, 0, 1,
    )
  }
  function between(a, b) {
    for (let i = 0; i < 16; i++) midSize.elements[i] = (a.elements[i] + b.elements[i]) / 2
    return midSize
  }
  const aim = new T.Quaternion(),
    still = new T.Quaternion()
  function swingTo(from, to, amount) {
    aim.setFromUnitVectors(from, to)
    from.applyQuaternion(still.identity().slerp(aim, amount))
  }
  const upper = new V(),
    lower = new V(),
    rel = new T.Quaternion(),
    key = side < 0 ? 'L' : 'R',
    center = gripCenter.clone().multiply(new V(side, 1, 1))
  return (p, mood) => {
    const {
      swing,
      wave,
      jump,
      chest,
      breath,
      cycle,
      high,
      recoil,
      rub,
      surprise,
      reach,
      tap,
      inspect,
      scan,
      found,
    } = p
    arm.position.set(535 + side * 136 + p.lean * 0.57, -124 + chest * 0.78, 85)
    const idle = sin(cycle + side * 0.41)
    const lift = side < 0 ? p.shoulder : 0
    const on = p[key + 'on']
    const grown = p[key + 'big'] * on
    const onHead = p[key + 'head'] * on
    arm.position.x -= 30 * lift
    arm.position.y += 20 * lift + 5 * lift * swing
    const asleep = p.asleep
    goal.set(
      side * (82 + 5 * idle + 20 * asleep),
      -233 + breath * 5 + side * 4 * idle - 61 * asleep,
      239 - 20 * asleep,
    )
    let bend = 0.03 * idle,
      turn = side * 0.02,
      twist = -side * 0.07
    function to(amount, x, y, z, rx, ry, rz) {
      goal.lerp(point.set(x, y, z), amount)
      bend += (rx - bend) * amount
      turn += (ry - turn) * amount
      twist += (rz - twist) * amount
    }
    to(
      rub,
      side * (70 + 9 * sin(cycle * 3)),
      -178 + side * 12 * sin(3 * cycle),
      232 + side * 9,
      0.25 * side,
      -side * 0.19,
      side * 0.38,
    )
    if (side > 0) to(p.shoulder, 88, -222 - 5 * swing, 240, 0.04, -0.06, -0.12)
    to(surprise, side * (120 + 24 * recoil), -39 + 8 * recoil, 231, -0.22, side * 0.1, -side * 1.31)
    if (side > 0) {
      to(reach, 67 + 16 * tap, -77 - 16 * tap, 204 + 14 * tap, -0.23, -0.25, -1.14 + 0.24 * tap + 0.08 * p.wrist)
      to(
        inspect,
        118 + 62 * scan,
        -63 + 33 * found + 12 * scan,
        288,
        0.39 + 0.05 * found,
        -0.11 * scan,
        -0.17 - 0.16 * scan,
      )
    } else {
      to(reach, 65 * side, -218 + 8 * tap, 243, 0.09, -0.05, -0.17)
      to(inspect, -117 + 26 * scan, -239 + 25 * found, 206, -0.12, 0.06, 0.27)
    }
    const press = side > 0 ? p.pressR : p.pressL
    to(
      p.typing,
      side * (127 + 8 * sin(2 * cycle)) - 6,
      -193 - 39 * press + 4 * idle,
      240 - side * 12,
      0.11,
      side * 0.56,
      side * (0.85 + 0.34 * press),
    )
    if (on > 0) {
      to(on, side * p[key + 'x'], p[key + 'y'], p[key + 'z'], p[key + 'rx'], -side * p[key + 'ry'], -side * p[key + 'rz'])
      // A raised arm starts from a raised shoulder.
      const raise = on * T.MathUtils.smoothstep(p[key + 'y'], -160, 110)
      arm.position.x += side * 16 * raise
      arm.position.y += 24 * raise
    }
    goal.x += 535 + p.lean * (0.57 + 0.43 * onHead)
    goal.y += chest * 0.78 * (1 - onHead) + p.neck * onHead
    goal.sub(arm.position)
    dir.copy(goal).normalize()
    const grow = on > 0 ? T.MathUtils.clamp(goal.length() / (0.94 * (l1 + l2)), 1, 1.8) : 1
    const a1 = l1 * grow,
      a2 = l2 * grow
    const d = T.MathUtils.clamp(goal.length(), Math.abs(a1 - a2) + 1, a1 + a2 - 0.5)
    goal.copy(dir).multiplyScalar(d)
    const along = (a1 * a1 - a2 * a2 + d * d) / (2 * d)
    pole
      .set(side * (0.69 + 1.3 * on * p[key + 'el']), -1, 0.2 + on * p[key + 'fw'])
      .addScaledVector(dir, -dir.dot(pole))
      .normalize()
    joint
      .copy(dir)
      .multiplyScalar(along)
      .addScaledVector(pole, Math.sqrt(Math.max(0, a1 * a1 - along * along)))
    upper.copy(joint).normalize()
    lower.copy(goal).sub(joint).normalize()
    if (lift || wave * (side < 0)) {
      // Elbow out to the side, forearm upright. The forearm swings about the elbow.
      swingTo(upper, point.set(-0.86, -0.36 + 0.05 * swing, 0.36).normalize(), lift)
      const sway = 0.47 + 0.31 * swing
      swingTo(lower, point.set(-sin(sway), cos(sway), 0.4 - 0.16 * swing).normalize(), wave)
      const reach1 = 1 + 0.3 * lift,
        reach2 = 1 + 0.5 * wave
      joint.copy(upper).multiplyScalar(l1 * reach1)
      goal.copy(lower).multiplyScalar(l2 * reach2).add(joint)
      stretch(upSize, up0, reach1, 1 + 0.04 * lift)
      stretch(foreSize, down0, reach2, 1 + 0.22 * wave)
      const palmSize = 1 + 0.6 * wave
      handSize.makeScale(palmSize, palmSize, palmSize)
      // Fingers point up the forearm. Rolling about them turns the palm outwards.
      twist += (PI / 2 + 0.36 + 0.46 * p.hand - twist) * wave
      turn += (-0.24 - turn) * wave
      bend += (-PI - bend) * p.openPaw
    }
    const greets = side < 0 && (lift > 0 || wave > 0)
    const sized = greets || on > 0
    if (on > 0) {
      stretch(upSize, up0, grow, 1 + 0.1 * (grow - 1))
      stretch(foreSize, down0, grow, 1 + 0.2 * (grow - 1) + 0.35 * grown)
      const palmSize = 1 + grown
      handSize.makeScale(palmSize, palmSize, palmSize)
    }
    q.setFromUnitVectors(up0, upper)
    foreQ.setFromUnitVectors(down0, lower)
    // Roll about the bone itself so the elbow and wrist stay on their targets.
    if (greets) foreQ.multiply(midQ.setFromAxisAngle(down0, FOREARM_ROLL * p.openPaw))
    handQ.setFromEuler(rot.set(bend, turn, twist, 'ZYX'))
    if (on > 0) {
      // Share the hand's roll between the elbow and the wrist. The expected sign keeps
      // the angle continuous when the palm turns all the way round.
      rel.copy(foreQ).invert().multiply(handQ)
      let angle = 2 * Math.atan2(rel.x * down0.x + rel.y * down0.y + rel.z * down0.z, rel.w)
      angle += 2 * PI * Math.round((-side * 0.9 * bend - angle) / (2 * PI))
      foreQ.multiply(midQ.setFromAxisAngle(down0, 0.52 * on * angle))
    }
    bind(matrices[0], q, origin, origin, sized && upSize)
    bind(matrices[1], foreQ, elbow, joint, sized && foreSize)
    bind(matrices[2], handQ, wrist, goal, sized && handSize)
    greeting.value = Math.max(side < 0 ? p.openPaw : 0, on * p[key + 'spread'])
    mend.value = Math.max(side < 0 ? p.openPaw : 0, on)
    drag.value = side < 0 ? 26 * (p.hand - p.digits) : 0
    if (mend.value) {
      bind(mids[0], midQ.copy(q).slerp(foreQ, 0.5), elbow, joint, between(upSize, foreSize))
      bind(mids[1], midQ.copy(foreQ).slerp(handQ, 0.5), wrist, goal, between(foreSize, handSize))
    }
    const hold =
      side > 0 ? Math.max(T.MathUtils.smoothstep(Math.sqrt(inspect), 0, Math.sqrt(0.18)), on * p.Rgrip) : 0
    grasp.value = hold
    if (side > 0) mesh.morphTargetInfluences[0] = hold
    flex.value =
      (0.4 * press +
        0.18 * idle +
        0.37 * rub +
        0.34 * reach -
        0.3 * high +
        on * p[key + 'curl']) *
      (1 - hold)
    if (side < 0) flex.value *= 1 - p.openPaw
    updatePads(matrices[2], greeting.value, flex.value, drag.value, hold > 0.01)
    palm.position.copy(center).applyMatrix4(matrices[2]).add(arm.position)
    palm.quaternion.copy(handQ)
    return palm
  }
}

export function rig(model) {
  const get = (name) => model.getObjectByName(name)
  const head = get('Head'),
    body = get('Body')
  const l = armRig(get('LeftArm'), -1),
    r = armRig(get('RightArm'), 1)
  const tail = plume(get('Tail'))
  const earL = get('EarL'),
    earR = get('EarR'),
    crest = get('Crest')
  const feet = [get('FootL'), get('FootR')]
  return (p, mood) => {
    const { chest, lean, jump, neck, pitch, roll, yaw, breath, cycle, recoil } = p
    model.position.y = jump * 0.001
    body.scale.set(1 - chest * 0.00078, 1 + chest / 560, 1 - chest * 0.00054 + 0.012 * breath)
    body.rotation.z = -lean / 860
    body.rotation.y = yaw * 0.22
    head.rotation.set(pitch, yaw, roll)
    head.position.set(504 + lean, 171 + neck + recoil * 16 - 2 * p.blinkAmount, 6 + 7 * p.inspect - 13 * recoil)
    earL.rotation.set(p.earL * 0.6, -p.yaw * 0.25, p.earL - 0.042 * sin(2 * cycle) + 0.5 * p.droop)
    earR.rotation.set(-p.earR * 0.74, -p.yaw * 0.22, p.earR + 0.039 * cos(2 * cycle) - 0.5 * p.droop)
    crest.rotation.set(p.crest, -p.crest * 0.37, p.crest * 0.74)
    for (let i = 0; i < 2; i++) {
      const foot = feet[i]
      const rise = sat(jump / 74)
      foot.rotation.x = rise * (0.22 + 0.09 * i) - 0.2 * i * p.foot
      foot.rotation.y = (i ? 1 : -1) * (0.078 + 0.075 * rise)
      foot.position.y = -558 + rise * (6 + 9 * i) + 9 * i * p.foot
    }
    tail(p)
    const left = l(p, mood)
    const right = r(p, mood)
    right.userData.left = left
    return right
  }
}
