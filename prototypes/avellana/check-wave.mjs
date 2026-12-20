import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'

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

  await page.setViewportSize({ width: 720, height: 790 })
  await page.goto(pathToFileURL('index.html').href)
  await page.waitForFunction(() => window.result)
  assert.equal(await page.locator('#motion').textContent(), 'Animar')
  assert.equal(await page.locator('#wave').getAttribute('aria-pressed'), 'true')
  await page.goto('about:blank')
  await page.goto(pathToFileURL('index.html').href + '#jaw')
  await page.waitForFunction(() => window.jawTest)
  const png = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const panel = document.createElement('canvas')
    const ctx = panel.getContext('2d')
    panel.width = 1120
    panel.height = 960
    ctx.fillStyle = '#292734'
    ctx.fillRect(0, 0, 1120, 960)
    for (const [i, t] of [0.1, 0.36, 0.46, 0.58, 0.72, 0.84, 0.98, 1.12, 1.24, 2.25, 2.42, 2.6].entries()) {
      window.pose(t, 'wave')
      const scale = canvas.height / 790
      ctx.drawImage(
        canvas,
        canvas.width / 2 - 258 * scale,
        271 * scale,
        280 * scale,
        240 * scale,
        (i % 4) * 280,
        Math.floor(i / 4) * 240,
        280,
        240,
      )
    }
    const { T, camera, renderer, scene } = window.jawTest
    renderer.setPixelRatio(1)
    renderer.setSize(280, 240)
    Object.assign(camera, { left: -0.163, right: 0.163, top: 0.14, bottom: -0.14 })
    camera.updateProjectionMatrix()
    const pads = scene.getObjectByName('PawPads')
    // Check the palm's actual outward normal throughout the rendered clip.
    const previous = new T.Vector3(0, 0, -1)
    const path = []
    for (let frame = 0; frame < 72; frame++) {
      window.pose(frame / 24, 'wave')
      const normal = new T.Vector3(0, 0, -1).transformDirection(pads.matrixWorld)
      if (!(normal.dot(previous) > 0.6)) throw Error('Discontinuous wrist at ' + frame)
      if (frame >= 17 && frame <= 50) {
        if (normal.z < 0.85) throw Error('Palm facing away at ' + frame)
        path.push(new T.Vector3(82, -104, 146).applyMatrix4(pads.matrixWorld).x)
      }
      if ((frame === 0 || frame === 71) && normal.z > -0.95) throw Error('Incomplete return')
      previous.copy(normal)
    }
    const turns = path.filter((x, i) => i && i < path.length - 1 && (x - path[i - 1]) * (path[i + 1] - x) < 0)
    const span = Math.max(...path) - Math.min(...path)
    if (turns.length < 5 || span < 0.1) throw Error('It does not wave: ' + turns.length + ' / ' + span)
    for (const [i, a] of [-1.58, -0.76, 0, 1.02].entries()) {
      window.pose(1.26, 'wave')
      const center = new T.Vector3(82, -104, 146).applyMatrix4(pads.matrixWorld)
      camera.position.copy(center).add(new T.Vector3(Math.sin(a), 0.05, Math.cos(a)).multiplyScalar(3))
      camera.lookAt(center)
      renderer.render(scene, camera)
      ctx.drawImage(canvas, i * 280, 720)
    }
    return panel.toDataURL().split(',')[1]
  })
  assert.deepEqual(errors, [])
  fs.writeFileSync('saludo.png', Buffer.from(png, 'base64'))
} finally {
  await browser.close()
}
