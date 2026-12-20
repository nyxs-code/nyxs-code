import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--mute-audio', '--allow-file-access-from-files'],
})
try {
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  await page.goto(pathToFileURL('index.html').href + '#jaw')
  await page.waitForFunction(() => window.jawTest !== undefined)
  const result = await page.evaluate(() => {
    const { T, head, scene, camera, renderer, face } = window.jawTest
    window.pose(0, 'rest')
    head.rotation.set(0, 0, -0.227)
    scene.updateMatrixWorld(true)
    renderer.setPixelRatio(1)
    renderer.setSize(384, 288)
    camera.left = -0.111
    camera.right = 0.111
    camera.top = 0.08325
    camera.bottom = -0.08325
    camera.updateProjectionMatrix()
    const skin = head.getObjectByName('Muzzle')
    const cavity = head.getObjectByName('MouthCavity')
    const tongue = head.getObjectByName('Tongue')
    const cast = new T.Raycaster()
    function pose(open, round) {
      face({
        glance: 0,
        reach: 0,
        tap: 0,
        surprise: round,
        rub: 0,
        typing: 0,
        pause: 0,
        found: 0,
        high: 0,
        blinkAmount: 0,
        jaw: open,
        breath: 0,
        flick: 0,
        lookY: 0,
        wide: 0,
        happy: 0,
        sad: 0,
        blush: 0,
        shutL: 0,
        shutR: 0,
        round: 0,
      })
    }
    function depth(y) {
      const center = head.getWorldPosition(new T.Vector3())
      cast.set(center.add(new T.Vector3(0.034, -y * 0.001, 0.6)), new T.Vector3(0, 0, -1))
      return cast
        .intersectObjects([skin, cavity, tongue], false)
        .map((h) => [h.object.name, Math.round(h.distance * 1000)])
    }
    const checks = []
    for (const [open, round] of [
      [0, 0],
      [0.55, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ]) {
      pose(open, round)
      const center = depth(128)[0],
        low = depth(155)[0]
      const chin = new T.Box3().setFromObject(skin, true).min.y
      checks.push({ open, round, center, low, chin })
    }
    // Probe the real deformed geometry along the centerline at multiple poses.
    const hits = []
    for (const round of [0, 1])
      for (let step = 0; step <= 10; step++) {
        pose(step / 10, round)
        const sequence = []
        for (let y = 91; y <= 195; y += 2) {
          const part = depth(y)[0]?.[0] ?? 'gap'
          if (part !== sequence.at(-1)) sequence.push(part)
        }
        hits.push([round, step, sequence.join(' ')])
      }
    const c = document.createElement('canvas'),
      ctx = c.getContext('2d')
    c.width = 1152
    c.height = 576
    function paint(x, y, angle) {
      const target = head.getWorldPosition(new T.Vector3()).add(new T.Vector3(0.034, -0.111, 0.269))
      camera.position.copy(target).add(new T.Vector3(Math.sin(angle), 0, Math.cos(angle)).multiplyScalar(3))
      camera.lookAt(target)
      renderer.render(scene, camera)
      ctx.drawImage(renderer.domElement, x, y)
    }
    ctx.fillStyle = '#292734'
    ctx.fillRect(0, 0, c.width, c.height)
    for (let i = 0; i < 3; i++) {
      pose(Number(i > 0), Number(i === 2))
      paint(i * 384, 0, 0)
      paint(i * 384, 288, 1.07)
    }
    const sheet = c.toDataURL().split(',')[1]
    c.width = 768
    c.height = 288
    window.pair = (open, round) => {
      ctx.fillStyle = '#292734'
      ctx.fillRect(0, 0, c.width, c.height)
      pose(open, round)
      paint(0, 0, 0)
      paint(384, 0, 1.2)
      return c.toDataURL().split(',')[1]
    }
    return { checks, sheet, hits }
  })
  fs.writeFileSync('mouth.png', Buffer.from(result.sheet, 'base64'))
  for (const [, step, hits] of result.hits) {
    if (!step) assert.equal(hits, 'Muzzle')
    else assert.match(hits, /^Muzzle MouthCavity( Tongue)? Muzzle$/)
  }
  console.log('Mouth poses verified:', result.hits.length)
  const checks = result.checks
  assert.equal(checks[0].center[0], 'Muzzle')
  assert.equal(checks[1].center[0], 'MouthCavity')
  for (const check of checks.slice(2, 4)) {
    assert.equal(check.center[0], 'MouthCavity')
    assert.ok(check.center[1] > checks[0].center[1] + 30)
    assert.equal(check.low[0], 'Tongue')
    assert.ok(check.chin < checks[0].chin - 0.008)
  }
  assert.deepEqual(checks[0], checks.at(-1))
  if (!process.argv.includes('--still')) {
    const encoder = spawn(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        '24',
        '-i',
        'pipe:0',
        '-threads',
        '2',
        '-c:v',
        'libwebp_anim',
        '-quality',
        '90',
        '-loop',
        '0',
        'mouth.webp',
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    )
    const done = once(encoder, 'close')
    try {
      const cache = new Map()
      for (let i = 0; i < 120; i++) {
        const t = i % 60,
          round = Number(i >= 60)
        const index = Math.min(20, Math.max(0, 24 - Math.abs(t - 30)))
        const key = index + 21 * round
        if (!cache.has(key)) {
          const open = 0.5 - 0.5 * Math.cos((Math.PI * index) / 20)
          const data = await page.evaluate(([f, r]) => window.pair(f, r), [open, round])
          cache.set(key, Buffer.from(data, 'base64'))
        }
        if (!encoder.stdin.write(cache.get(key))) await once(encoder.stdin, 'drain')
      }
    } finally {
      encoder.stdin.end()
    }
    assert.equal((await done)[0], 0)
  }
} finally {
  await browser.close()
}
