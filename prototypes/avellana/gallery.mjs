import { chromium } from 'playwright'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { durations, stills } from './motion.mjs'

const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--mute-audio', '--allow-file-access-from-files'],
})
try {
  const page = await browser.newPage()
  await page.goto(pathToFileURL('index.html').href)
  await page.waitForFunction(() => window.result)
  const { gallery, checks, contact } = await page.evaluate(async ([durations, stills]) => {
    const buttons = Array.from(document.querySelectorAll('nav button'))
    const images = await Promise.all(
      buttons.map(async (button) => {
        const img = new Image()
        img.src = '../../public/mascot/avellana/' + button.id + '.webp'
        await img.decode()
        return img
      }),
    )
    const cv = document.createElement('canvas')
    cv.width = 1200
    cv.height = 848
    const ctx = cv.getContext('2d')
    const sheet = document.createElement('canvas')
    sheet.width = 1152
    sheet.height = 108 * buttons.length
    const sc = sheet.getContext('2d')
    sc.fillStyle = '#24232f'
    sc.fillRect(0, 0, 1152, sheet.height)
    const checks = []
    const read = document.createElement('canvas')
    const rc = read.getContext('2d', { willReadFrequently: true })
    images.forEach((img, i) => {
      const count = durations[buttons[i].id] * 24
      if (img.width !== 2304 || img.height !== 12 * count) throw Error(buttons[i].id)
      read.width = img.width
      read.height = img.height
      rc.drawImage(img, 0, 0)
      const pixels = rc.getImageData(0, 0, read.width, read.height).data
      let clipped = 0,
        empty = 0
      for (let frame = 0; frame < count; frame++) {
        const start = (frame % 12) * 192 + Math.floor(frame / 12) * 144 * img.width
        let alpha = 0
        for (let y = 0; y < 144; y++)
          for (let x = 0; x < 192; x++) {
            if (pixels[4 * (start + y * img.width + x) + 3] < 130) continue
            alpha++
            if (!x || !y || x === 191 || y === 143) clipped++
          }
        if (alpha < 3200) empty++
      }
      checks.push([buttons[i].id, count, clipped, empty])
      for (let k = 0; k < 8; k++) {
        const n = Math.floor(((k + 0.5) * count) / 8)
        sc.drawImage(img, (n % 12) * 192, Math.floor(n / 12) * 144, 192, 144, k * 144, i * 108, 144, 108)
      }
    })
    images.forEach((img, i) => {
      const id = buttons[i].id
      const n = Math.round(stills[id] * 24)
      const x = (i % 5) * 240,
        y = Math.floor(i / 5) * 212
      ctx.fillStyle = i % 2 ? '#2a2836' : '#24232f'
      ctx.fillRect(x, y, 240, 212)
      ctx.drawImage(img, (n % 12) * 192, Math.floor(n / 12) * 144, 192, 144, x + 2, y + 8, 236, 177)
      ctx.font = '500 15px Segoe UI'
      ctx.textAlign = 'center'
      ctx.fillStyle = '#ffefd6'
      ctx.fillText(buttons[i].textContent, x + 120, y + 201)
    })
    return { gallery: cv.toDataURL().split(',')[1], checks, contact: sheet.toDataURL().split(',')[1] }
  }, [durations, stills])
  console.log('clip / frames / clipped pixels / blank frames', checks)
  if (checks.some(([, , cut, blank]) => cut || blank)) throw Error('Review the frame bounds')
  fs.writeFileSync('poses.png', Buffer.from(contact, 'base64'))
  fs.writeFileSync('gallery.png', Buffer.from(gallery, 'base64'))
} finally {
  await browser.close()
}
