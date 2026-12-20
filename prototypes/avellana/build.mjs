import { durations, stills } from './motion.mjs'
import { rolldown } from 'rolldown'
import { chromium } from 'playwright'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
// The app serves the sheets from here.
const sheets = '../../public/mascot/avellana/'
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--mute-audio', '--allow-file-access-from-files'],
})
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 790 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' || m.text().includes('INVALID_OPERATION')) errors.push(m.text())
    else console.log(m.text().slice(0, 150))
  })
  for (const name of process.argv.includes('--viewer') ? ['viewer'] : ['model', 'viewer']) {
    const bundle = await rolldown({ input: name + '.js' })
    const { output } = await bundle.generate({ format: 'es', minify: true })
    const html = name === 'model' ? 'build.html' : 'index.html'
    fs.writeFileSync(
      html,
      (name === 'model' ? '' : fs.readFileSync('template.html', 'utf8')) +
        '<script type=module>' +
        output[0].code.replace('MODEL_BASE64', () => fs.readFileSync('Avellana.glb').toString('base64')) +
        '</script>',
    )
    await page.goto(pathToFileURL(html).href)
    await page
      .waitForFunction(() => window.result, null, { timeout: 30000 })
      .catch((e) => {
        throw Error(errors[0] || e.message)
      })
    if (errors.length) throw Error(errors[0])
    if (name === 'model') {
      const data = Buffer.from((await page.evaluate(() => window.result)).split(',')[1], 'base64')
      fs.writeFileSync('Avellana.glb', data)
      fs.unlinkSync(html)
      console.log(data.length)
    } else {
      for (const [name, t, s] of [
        ['wave', 1.26, 'wave'],
        ['search', 4.11, 'search'],
        ['celebrate', 0.77, 'celebrate'],
        ['surprised', 0.87, 'surprised'],
        ['sleep', 0.61, 'sleep'],
        ['code', 1.45, 'code'],
        ['closing', 1.51, 1],
        ['blink', 1.57, 1],
        ['opening', 1.68, 1],
        ['rest', 0, 0],
        ['preview', 1.95, 1],
        ...['intro', 'sad', 'shy', 'commit', 'waiting', 'review', 'browser', 'plan', 'orchestrate', 'voice', 'compact', 'video'].map(
          (name) => [name, stills[name], name],
        ),
      ]) {
        await page.evaluate(([t, s]) => window.pose(t, s), [t, s])
        await page.screenshot({ path: name + '.png' })
        if (name === 'rest') {
          await page.setViewportSize({ width: 1800, height: 1975 })
          await page.screenshot({ path: 'paws.png', clip: { x: 520, y: 1154, width: 550, height: 219 } })
          await page.setViewportSize({ width: 720, height: 790 })
        }
      }
      await page.locator('#size').click()
      await page.screenshot({ path: 'small.png' })
      await page.locator('#size').click()
      await page.mouse.move(350, 350)
      await page.mouse.down()
      await page.mouse.move(490, 350, { steps: 6 })
      await page.mouse.up()
      await page.screenshot({ path: 'side.png' })
      await page.locator('#wave').click()
      await page.waitForSelector('#wave[aria-pressed=true]')
      const labels = await page.locator('nav button').allTextContents()
      if (labels.length !== Object.keys(durations).length || labels.some((x) => !x || x.includes('?')))
        throw Error('Invalid labels')
      if (process.argv.includes('--preview')) continue
      await page.goto('about:blank')
      await page.goto(pathToFileURL(html).href + '#export')
      await page.waitForFunction(() => window.result)
      fs.mkdirSync(sheets, { recursive: true })
      for (const name of Object.keys(durations)) {
        const clip = await page.evaluate((name) => window.exportClip(name), name)
        if (errors.length) throw Error(errors[0])
        const data = Buffer.from(clip.split(',')[1], 'base64')
        fs.writeFileSync(sheets + name + '.webp', data)
        console.log(name, data.length)
      }
    }
  }
  if (errors.length) throw Error(errors[0])
} finally {
  await browser.close()
}
