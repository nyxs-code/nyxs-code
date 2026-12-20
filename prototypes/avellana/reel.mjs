import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--mute-audio', '--allow-file-access-from-files'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(pathToFileURL('index.html').href + '#reel')
  await page.waitForFunction(() => window.capturePose !== undefined)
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
      '-vcodec',
      'mjpeg',
      '-i',
      'pipe:0',
      '-an',
      '-vcodec',
      'libx264',
      '-threads',
      '2',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      'Avellana.mp4',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  )
  const done = once(encoder, 'close')
  try {
    for (const [name, duration] of Object.entries({
      wave: 3,
      intro: 6,
      rest: 2.75,
      think: 6,
      plan: 6.9,
      search: 6.3,
      browser: 6.9,
      code: 5.5,
      review: 6.9,
      commit: 6.9,
      orchestrate: 6.9,
      compact: 6.9,
      voice: 6.9,
      video: 6.9,
      waiting: 6.9,
      surprised: 4,
      sad: 6,
      shy: 3,
      celebrate: 3,
      sleep: 5,
    })) {
      for (let frame = 0; frame < duration * 24; frame++) {
        const data = await page.evaluate(([name, t]) => window.capturePose(name, t), [name, frame / 24])
        if (errors.length) throw Error(String(errors[0]))
        if (!encoder.stdin.write(Buffer.from(data, 'base64'))) await once(encoder.stdin, 'drain')
      }
      console.log(name)
    }
  } finally {
    encoder.stdin.end()
  }
  if ((await done)[0]) throw Error('ffmpeg')
} finally {
  await browser.close()
}
