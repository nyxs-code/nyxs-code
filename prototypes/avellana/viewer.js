import { sample, durations, stills } from './motion.mjs'
import { rig } from './rig.js'
import { addCoat } from './coat.js'
import { createActions } from './actions.js'
import { animateFace } from './eyes.js'
import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
const data = Uint8Array.from(atob('MODEL_BASE64'), (x) => x.charCodeAt(0))
const { scene } = await new GLTFLoader().parseAsync(data.buffer, '')
const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
const canvas = renderer.domElement
document.body.append(canvas)
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
camera.position.z = 4
const model = scene.children[0],
  pet = new T.Group(),
  head = scene.getObjectByName('Head')
const key = new T.DirectionalLight(0xfff0e0, 1.42),
  rim = new T.DirectionalLight(0xffd4aa, 2.1)
key.position.set(-3, 4, 5)
rim.position.set(3, 3, -4)
scene.add(key, rim, new T.HemisphereLight(0xfffaff, 0xffdfdf, 2.13))
model.position.set(-0.64, 0, 0.1)
pet.add(model)
scene.add(pet)
pet.position.x = 0.115
const gripPreview = location.hash === '#lupa'
let small = false,
  play = !!location.hash && !gripPreview && !matchMedia('(prefers-reduced-motion: reduce)').matches,
  then = 0,
  time = 0
let mood = gripPreview ? 'search' : 'wave'
const compact = location.hash === '#export'
const setFurDetail = addCoat(model, compact)
const face = animateFace(head)
const poseRig = rig(model)
const applyAction = createActions(model)
const shadowTex = document.createElement('canvas')
shadowTex.width = shadowTex.height = 160
const brush = shadowTex.getContext('2d')
const fade = brush.createRadialGradient(80, 80, 0, 80, 80, 80)
fade.addColorStop(0, 'rgba(10,4,4,0.92)')
fade.addColorStop(0.44, 'rgba(10,4,4,0.5)')
fade.addColorStop(1, 'rgba(10,4,4,0)')
brush.fillStyle = fade
brush.fillRect(0, 0, 160, 160)
const shadow = new T.Mesh(
  new T.PlaneGeometry(),
  new T.MeshBasicMaterial({ map: new T.CanvasTexture(shadowTex), transparent: true, depthWrite: false }),
)
shadow.material.map.colorSpace = T.SRGBColorSpace
shadow.position.set(0.02, -0.61, -1.2)
shadow.renderOrder = -1
scene.add(shadow)
let rotation = 0,
  transition,
  lastPose,
  spin = 0,
  dragging = false,
  lastMove = 0
function draw() {
  const p = sample(mood, time)
  if (transition) {
    const alpha = T.MathUtils.smootherstep(time, 0, 0.31)
    for (const k in p) if (k !== 'clock') p[k] = T.MathUtils.lerp(transition[k], p[k], alpha)
    if (alpha >= 1) transition = null
  }
  lastPose = p
  p.side += spin * 0.017
  p.earR -= spin * 0.015
  p.earL -= spin * 0.015
  pet.rotation.y = rotation - 0.66 * p.typing
  const hand = poseRig(p, mood)
  face(p)
  shadow.position.x = 0.115 - 0.105 * Math.cos(pet.rotation.y) + 0.1 * Math.sin(pet.rotation.y)
  shadow.scale.set(1.29 + 0.0012 * p.jump, 0.103 + 0.00033 * p.jump, 1)
  shadow.material.opacity = 0.88 - p.jump * 0.0042
  applyAction(mood, p.clock, p, hand)
  renderer.render(scene, camera)
}
const names = {
  wave: 'Saludo', intro: 'Intro', rest: 'Reposo', think: 'Pensando', search: 'Búsqueda', code: 'Programando',
  review: 'Revisando', browser: 'Navegador', plan: 'Plan', orchestrate: 'Orquestando', commit: 'Commit',
  compact: 'Compactando', voice: 'Voz', video: 'Vídeo', waiting: 'Esperando', celebrate: 'Celebración',
  surprised: 'Sorpresa', sad: 'Error', shy: 'Vergüenza', sleep: 'Sueño',
}
const choices = Object.keys(names)
const labels = Object.values(names)
const nav = document.querySelector('nav')
function selectMood(name) {
  transition = play && !compact && mood !== name ? lastPose : null
  mood = name
  time = play
    ? 0
    : stills[name]
  for (const button of nav.children) button.setAttribute('aria-pressed', String(button.id === name))
  draw()
}
choices.forEach((name, i) => {
  const button = document.createElement('button')
  button.textContent = labels[i]
  button.id = name
  button.onclick = () => selectMood(name)
  nav.append(button)
})
function resize() {
  setFurDetail(small && !compact)
  const w = innerWidth,
    h = innerHeight,
    s =
      (small
        ? 96
        : Math.min(w * 0.71, Math.max(90, (h - document.querySelector('footer').offsetHeight - 50) * 0.8))) / 1.24
  renderer.setPixelRatio(Math.min(2, Math.max(1.35, devicePixelRatio), 1650 / Math.max(w, h)))
  renderer.setSize(w, h)
  const offset = 0.055 - (document.querySelector('footer').offsetHeight - 48) / 2 / s
  Object.assign(camera, {
    left: -w / 2 / s + 0.115,
    right: w / 2 / s + 0.115,
    top: (h * 0.5) / s + offset,
    bottom: (-h * 0.5) / s + offset,
  })
  camera.updateProjectionMatrix()
  draw()
}
onresize = resize
resize()
selectMood(mood)

canvas.onpointerdown = (e) => {
  dragging = true
  spin = 0
  lastMove = e.timeStamp
  canvas.setPointerCapture(e.pointerId)
}
canvas.onlostpointercapture = () => {
  dragging = false
  if (performance.now() - lastMove > 85) spin = 0
}
canvas.onpointermove = (e) => {
  if (canvas.hasPointerCapture(e.pointerId)) {
    const dx = e.movementX * 0.009
    rotation += dx
    if (play) spin = T.MathUtils.clamp((dx * 1000) / Math.max(8, e.timeStamp - lastMove), -4, 4)
    lastMove = e.timeStamp
    draw()
  }
}
size.onclick = () => {
  small = !small
  size.textContent = small ? 'Ampliar' : '96 px'
  resize()
}
reset.onclick = () => {
  spin = 0
  rotation = 0
  if (play) time = 0
  draw()
}
function tick(t) {
  if (!play) return
  if (t - then >= 15) {
    const dt = Math.min(0.08, (t - then) / 1000)
    if (!dragging) {
      rotation += spin * dt
      spin *= Math.exp(-7.8 * dt)
    }
    time += dt
    then = t
    draw()
  }
  requestAnimationFrame(tick)
}
motion.textContent = play ? 'Pausar' : 'Animar'
motion.onclick = () => {
  play = !play
  motion.textContent = play ? 'Pausar' : 'Animar'
  if (play) requestAnimationFrame(tick)
}
if (compact) {
  play = false
  renderer.setPixelRatio(1)
  renderer.setSize(384, 288)
  Object.assign(camera, { left: -0.831, right: 1.061, top: 0.777, bottom: -0.6425 })
  camera.updateProjectionMatrix()
  window.exportClip = (name) => {
    mood = name
    const sheet = document.createElement('canvas')
    const count = durations[mood] * 24
    sheet.width = 192 * 12
    sheet.height = 144 * (count / 12)
    const ctx = sheet.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    for (let i = 0; i < count; i++) {
      time = i / 24
      draw()
      ctx.drawImage(canvas, (i % 12) * 192, Math.floor(i / 12) * 144, 192, 144)
    }
    return sheet.toDataURL('image/webp', 1)
  }
} else {
  requestAnimationFrame(tick)
  window.pose = (t, s) => {
    play = false
    selectMood(typeof s === 'string' ? s : s ? 'think' : 'rest')
    time = t
    draw()
  }
  if (location.hash === '#jaw') {
    play = false
    window.jawTest = { head, scene, camera, renderer, face, T }
  }
  if (location.hash === '#reel') {
    play = false
    renderer.setPixelRatio(1)
    renderer.setSize(768, 768)
    Object.assign(camera, { left: -0.756, right: 0.986, top: 0.93, bottom: -0.812 })
    camera.updateProjectionMatrix()
    const reel = document.createElement('canvas')
    reel.width = reel.height = 768
    const ctx = reel.getContext('2d')
    const background = ctx.createRadialGradient(383, 338, 3, 384, 380, 540)
    background.addColorStop(0, '#48465a')
    background.addColorStop(1, '#191720')
    window.capturePose = (name, t) => {
      if (name !== mood) transition = lastPose
      mood = name
      time = t
      draw()
      ctx.fillStyle = background
      ctx.fillRect(0, 0, 768, 768)
      ctx.drawImage(canvas, 0, 0)
      ctx.fillStyle = '#dad2c6'
      ctx.font = '500 15px Segoe UI'
      ctx.textAlign = 'center'
      ctx.fillText('N Y X S    /    A V E L L A N A', 384, 46)
      ctx.fillStyle = '#fff4df'
      ctx.font = '600 25px Segoe UI'
      ctx.fillText(labels[choices.indexOf(name)], 384, 730)
      return reel.toDataURL('image/jpeg', 0.95).split(',')[1]
    }
  }
}
window.result = true
