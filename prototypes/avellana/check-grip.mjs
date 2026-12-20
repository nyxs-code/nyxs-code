import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { durations } from './motion.mjs'
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--mute-audio', '--allow-file-access-from-files'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(pathToFileURL('index.html').href + '#lupa')
  await page.waitForFunction(() => window.result)
  assert.equal(await page.locator('#motion').textContent(), 'Animar')
  assert.equal(await page.locator('#search').getAttribute('aria-pressed'), 'true')
  await page.locator('#reset').click()
  await page.locator('#motion').click()
  assert.equal(await page.locator('#motion').textContent(), 'Pausar')
  await page.goto('about:blank')
  await page.goto(pathToFileURL('index.html').href + '#jaw')
  await page.waitForFunction(() => window.jawTest !== undefined)
  const result = await page.evaluate((duration) => {
    const { T, scene, camera, renderer } = window.jawTest
    const mesh = scene.getObjectByName('RightArm').children[0]
    const tool = scene.getObjectByName('Magnifier')
    const shaft = tool.getObjectByName('Handle')
    const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' }
    mesh.material.onBeforeCompile(shader)
    // Read the same live wrist transform and curl used by the vertex shader.
    const { joints, curl } = shader.uniforms
    const radius = shaft.geometry.parameters.radiusTop
    const half = shaft.geometry.parameters.height / 2
    const p = new T.Vector3()
    const invalid = [],
      frames = []
    renderer.setPixelRatio(1)
    renderer.setSize(96, 96)
    for (let i = 0; i <= duration * 24; i++) {
      window.pose(i / 24, 'search')
      scene.updateMatrixWorld(true)
      const hold = mesh.morphTargetInfluences[0]
      if (i === 0) {
        if (hold !== 0 || tool.visible) invalid.push([i, 'release'])
      }
      if (!tool.visible) continue
      if (hold !== 1 || curl.value !== 0 || shaft.scale.x !== 1 || shaft.scale.z !== 1) invalid.push([i, 'pose'])
      const handToHandle = shaft.matrixWorld.clone().invert().multiply(mesh.matrixWorld).multiply(joints.value[2])
      // The palm uses 41 rings of 33 vertices. Each finger has 11 rings
      // of 13 followed by 7 rings of 9 for its claw.
      for (let digit = 0; digit < 4; digit++) {
        const first = 41 * 33 + digit * (11 * 13 + 7 * 9)
        for (let j = 0; j < 11; j++) {
          mesh.getVertexPosition(first + j * 13, p).applyMatrix4(handToHandle)
          const delta = Math.hypot(p.x, p.z) - radius
          if (delta < -0.001 || Math.abs(p.y) > half || (j >= 4 && j <= 7 && delta > 0.001))
            invalid.push([i, digit, j, delta, p.y])
        }
      }
      frames.push(i)
    }
    for (const mode of ['think', 'wave', 'code', 'sleep', 'celebrate', 'surprised', 'rest']) {
      window.pose(0.96, mode)
      if (tool.visible || mesh.morphTargetInfluences[0] !== 0) invalid.push([mode, 'release'])
    }
    const panel = document.createElement('canvas'),
      ctx = panel.getContext('2d')
    const w = 356,
      h = 322
    panel.width = 3 * w + 6
    panel.height = h
    ctx.fillStyle = '#292734'
    ctx.fillRect(0, 0, panel.width, h)
    renderer.setSize(w, h)
    Object.assign(camera, { left: -0.094, right: 0.094, top: (0.094 * h) / w, bottom: (-0.094 * h) / w })
    camera.updateProjectionMatrix()
    for (const [i, [t, a]] of [
      [1.75, -1.03],
      [4.6, 0],
      [3, 0.91],
    ].entries()) {
      window.pose(t, 'search')
      const at = tool.getWorldPosition(new T.Vector3())
      camera.position.copy(at).add(new T.Vector3(Math.sin(a), 0.08, Math.cos(a)).multiplyScalar(3))
      camera.lookAt(at)
      renderer.render(scene, camera)
      ctx.drawImage(renderer.domElement, i * (w + 3), 0)
    }
    return { frames: frames.length, invalid: invalid.slice(0, 5), png: panel.toDataURL().split(',')[1] }
  }, durations.search)
  fs.writeFileSync('grip.png', Buffer.from(result.png, 'base64'))
  assert.deepEqual(errors, [])
  assert.ok(result.frames > 120)
  assert.deepEqual(result.invalid, [])
  console.log('Grip verified across', result.frames, 'visible frames')
} finally {
  await browser.close()
}
