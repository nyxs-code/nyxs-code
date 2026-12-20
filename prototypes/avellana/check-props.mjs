import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { planLines } from './gestures.mjs'
import assert from 'node:assert/strict'

// What each prop has to touch, measured in the rendered scene.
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
  await page.goto(pathToFileURL('index.html').href + '#jaw')
  await page.waitForFunction(() => window.jawTest)
  const found = await page.evaluate((planLines) => {
    const { T, scene } = window.jawTest
    const get = (name) => scene.getObjectByName(name)
    const at = (t, mood) => {
      window.pose(t, mood)
      scene.updateMatrixWorld(true)
    }
    const tips = []
    for (const [row, start] of planLines.entries())
      for (const dt of [0.12, 0.2, 0.28]) {
        at(start + dt, 'plan')
        const board = get('Clipboard')
        const tip = new T.Vector3(0, -118, 0).applyMatrix4(get('Pencil').matrixWorld)
        tip.applyMatrix4(board.matrixWorld.clone().invert())
        tips.push({ x: tip.x + 116 - 37, y: 126 - tip.y - (79 + 62 * row), lift: tip.z - 11 })
      }
    // Nothing a gesture uses may stay on screen in another.
    const left = []
    for (const mood of ['rest', 'think', 'sleep']) {
      at(0.6, mood)
      for (const name of ['Clipboard', 'Pencil', 'Magnifier']) if (get(name).visible) left.push(mood + ' ' + name)
    }
    return { tips, left }
  }, planLines)
  assert.deepEqual(errors, [])
  assert.deepEqual(found.left, [])
  for (const { x, y, lift } of found.tips)
    assert.ok(Math.abs(x) < 26 && Math.abs(y) < 28 && lift > -1 && lift < 9, JSON.stringify({ x, y, lift }))
  console.log('The pencil writes on its box in', found.tips.length, 'samples')
} finally {
  await browser.close()
}
