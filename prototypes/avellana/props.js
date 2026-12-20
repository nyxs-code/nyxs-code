import * as T from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { board as boardAt, claps, commitDrop, flips, penLength, planLines, windowAt } from './gestures.mjs'

const { sin, cos, PI, abs, exp, max, min } = Math
const ease = T.MathUtils.smootherstep
const V = T.Vector3
// Whatever moves at the seam of a loop repeats a whole number of times in its 6 seconds.
const osc = (t, times, phase = 0) => sin((t * times * PI) / 3 + phase)
const colors = {
  gold: 0xffd477,
  orange: 0xffa24a,
  red: 0xf0525a,
  blue: 0x5aa9ff,
  green: 0x4cc98a,
  paper: 0xfdf4e2,
  ink: 0x2b3040,
  wood: 0xb87440,
}

/** Grows past its size and settles, for things that pop into view. */
const pop = (f) => f * (1 + 0.55 * f * (1 - f))

/** What the squirrel holds, wears or looks at. Everything is hidden until its mood asks for it. */
export function createProps(parent, model) {
  const mat = (color, more) => new T.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.06, ...more })
  const shared = Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, mat(v)]))
  const group = (to = parent) => {
    const g = new T.Group()
    to.add(g)
    return g
  }
  const mesh = (to, geo, material, x = 0, y = 0, z = 0) => {
    const m = new T.Mesh(geo, typeof material === 'string' ? shared[material] : material)
    m.position.set(x, y, z)
    to.add(m)
    return m
  }
  const box = (to, w, h, d, r, material, x, y, z) => mesh(to, new RoundedBoxGeometry(w, h, d, 3, r), material, x, y, z)
  const scale = (obj, f) => {
    obj.visible = f > 0.002
    obj.scale.setScalar(max(f, 0.001))
  }
  // Rounded strokes with volume, for the signs.
  const stroke = (to, points, r, material) => {
    const path = new T.CatmullRomCurve3(
      points.map(([x, y]) => new V(x, y, 0)),
      false,
      'catmullrom',
      0.5,
    )
    mesh(to, new T.TubeGeometry(path, 30, r, 12), material)
    for (const [x, y] of [points[0], points.at(-1)]) mesh(to, new T.SphereGeometry(r, 14, 10), material, x, y)
  }
  const check = (to, size, material = 'green') => {
    const g = group(to)
    const [a, b, c] = [
      [-0.5, 0],
      [-0.14, -0.36],
      [0.52, 0.44],
    ].map(([x, y]) => [x * size, y * size])
    stroke(g, [a, b], size * 0.13, material)
    stroke(g, [b, c], size * 0.13, material)
    return g
  }
  const burst = (to, n = 6, color = colors.gold) => {
    const g = group(to)
    const m = new T.MeshBasicMaterial({ color })
    const rays = Array.from({ length: n }, () => mesh(g, new T.CapsuleGeometry(5, 26, 4, 8), m))
    return (f, radius, x, y, z) => {
      g.visible = f > 0.01
      g.position.set(x, y, z)
      rays.forEach((ray, i) => {
        const a = (i / n) * 2 * PI + 0.3
        const r = radius * (1.5 - 0.5 * f)
        ray.position.set(cos(a) * r, sin(a) * r, 0)
        ray.rotation.z = a - PI / 2
        ray.scale.setScalar(max(f, 0.001))
      })
    }
  }
  // A canvas drawn onto a plane, redrawn only when what it shows changes.
  const panel = (to, w, h, px, draw) => {
    const cv = document.createElement('canvas')
    cv.width = px
    cv.height = Math.round((px * h) / w)
    const ctx = cv.getContext('2d')
    const map = new T.CanvasTexture(cv)
    map.colorSpace = T.SRGBColorSpace
    map.anisotropy = 8
    const m = mesh(to, new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map, transparent: true }))
    let last
    m.userData.update = (...args) => {
      const id = args.map((a) => a.toFixed(3)).join()
      if (id === last) return
      last = id
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, cv.width, cv.height)
      ctx.scale(cv.width / w, cv.height / h)
      draw(ctx, ...args)
      map.needsUpdate = true
    }
    return m
  }
  const bar = (ctx, x, y, w, h, color, r = h / 2) => {
    if (w <= 0) return
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.fill()
  }

  // A finished sheet swings off to the left, over the hand, and leaves the clean one below.
  const flick = (sheet, t) => {
    sheet.userData.home ??= sheet.position.clone()
    const u = t > 0 && t < 0.62 ? t / 0.62 : 0
    const away = u ** 1.7
    sheet.position.copy(sheet.userData.home)
    sheet.position.x -= 430 * away
    sheet.position.y += 70 * sin(u * PI) - 190 * away
    sheet.position.z += 90 * min(1, u * 4)
    sheet.rotation.set(0, -0.9 * away, 1.1 * away)
    sheet.scale.setScalar(max(0.001, 1 - ease(u, 0.55, 1)))
    sheet.visible = t < 0.62 || t > 1
  }

  const acts = {}

  // Error: a red mark and two tears.
  {
    const mark = group()
    mark.position.set(872, 470, 380)
    const body = mesh(mark, new T.CylinderGeometry(21, 12, 92, 20), 'red', 0, 38)
    mesh(body, new T.SphereGeometry(21, 20, 14), 'red', 0, 46)
    mesh(body, new T.SphereGeometry(12, 20, 14), 'red', 0, -46)
    mesh(mark, new T.SphereGeometry(19, 20, 14), 'red', 0, -48)
    const water = mat(0x8fd0ff, { roughness: 0.08, emissive: 0x2a6fb0, emissiveIntensity: 0.35 })
    const profile = [
      [0, -15],
      [9, -12],
      [13.5, -3],
      [10, 9],
      [4, 21],
      [0, 30],
    ]
    const drop = new T.LatheGeometry(
      profile.map(([x, y]) => new T.Vector2(x, y)),
      18,
    )
    const head = model.getObjectByName('Head')
    const tears = [0, 1].map(() => mesh(head, drop, water))
    acts.sad = (t, p) => {
      scale(mark, pop(p.show))
      mark.rotation.z = 0.16 * sin(t * 21) * p.show
      tears.forEach((tear, i) => {
        // It wells up under the eye, slides over the cheek and lets go.
        const u = (t - 1.75 - i * 1.05) / 1.25
        const swell = ease(u, 0, 0.25)
        const slide = ease(u, 0.2, 1)
        tear.position.set(
          (i ? 150 : -150) + (i ? 26 : -26) * slide,
          (i ? -38 : -104) - 165 * slide ** 1.6,
          262 - 30 * slide ** 2,
        )
        scale(tear, u < 0 || u > 1 ? 0 : 1.7 * swell * (1 - ease(u, 0.88, 1)))
      })
    }
    acts.sad.hide = () => tears.forEach((x) => (x.visible = false))
  }

  // Shy: two little hearts rise at the end.
  {
    const shape = new T.Shape()
    shape.moveTo(0, -26)
    shape.bezierCurveTo(-42, 6, -24, 38, 0, 16)
    shape.bezierCurveTo(24, 38, 42, 6, 0, -26)
    const geo = new T.ExtrudeGeometry(shape, {
      depth: 9,
      bevelSize: 5,
      bevelThickness: 6,
      bevelSegments: 4,
      curveSegments: 18,
    })
    const pink = mat(0xff8097)
    const hearts = [0, 1].map(() => mesh(parent, geo, pink))
    acts.shy = (t) => {
      hearts.forEach((heart, i) => {
        const u = (t - 1.85 - i * 0.16) / 1.05
        heart.position.set(850 + i * 85 + 13 * sin(u * 7 + i), 372 + i * 45 + 150 * u, 370)
        heart.rotation.z = 0.2 * sin(u * 6 + i)
        scale(heart, u < 0 || u > 1 ? 0 : (i ? 0.95 : 1.25) * pop(ease(u, 0, 0.25)) * (1 - ease(u, 0.75, 1)))
      })
    }
  }

  // Commit: the node of a history line.
  {
    const node = group()
    mesh(node, new T.TorusGeometry(45, 15, 16, 48), 'orange')
    const core = mat(0xfff6e6, { emissive: 0xffb36a, emissiveIntensity: 0.25 })
    mesh(node, new T.SphereGeometry(31, 28, 18), core).scale.z = 0.45
    for (const x of [-82, 82]) mesh(node, new T.CapsuleGeometry(11, 36, 6, 14), 'orange', x).rotation.z = PI / 2
    const spark = burst(parent, 8)
    const ok = check(parent, 112)
    ok.position.set(905, 450, 380)
    acts.commit = (t, p, hand) => {
      const left = hand.userData.left
      const palmY = (hand.position.y + left.position.y) / 2 + 62
      const palmX = (hand.position.x + left.position.x) / 2
      const palmZ = (hand.position.z + left.position.z) / 2 + 12
      const { start, land, from } = commitDrop
      const u = (t - start) / (land - start)
      const stored = ease(t, 4.85, 5.4)
      const y = u < 1 ? from + (palmY - from) * max(0, u) ** 2 : palmY + 8 * sin(t * 4) * p.done
      node.position.set(palmX, y, palmZ + 66 * (1 - ease(u, 0.6, 1)) - 40 * stored)
      const turn = u < 1 ? (1 - max(0, u)) * 5 : 0.1 * sin(t * 3) * p.done
      node.rotation.set(0, u < 1 ? 0 : 0.32 * sin((t - land) * 2.4), turn)
      scale(node, pop(ease(t, start - 0.26, start)) * (1.22 + 0.14 * p.hit) * (1 - stored))
      spark(p.hit, 108, palmX, palmY, palmZ + 20)
      scale(ok, pop(p.done))
    }
  }

  // Waiting: a question mark that bobs.
  {
    const q = group()
    const hook = [
      [-36, 42],
      [-22, 74],
      [14, 80],
      [38, 52],
      [22, 18],
      [1, -6],
      [0, -32],
    ]
    stroke(q, hook, 14, 'blue')
    mesh(q, new T.SphereGeometry(17, 20, 14), 'blue', 0, -74)
    acts.waiting = (t, p) => {
      q.position.set(880, 462 + 15 * abs(osc(t, 4)), 380)
      q.rotation.set(0, 0.45 * osc(t, 2), 0.1 * osc(t, 3))
      scale(q, pop(p.show))
    }
  }

  // Review: a page with a band that follows the line being read.
  {
    const page = group()
    const sheet = (to) => {
      const g = group(to)
      box(g, 268, 318, 8, 4, 'paper')
      return g
    }
    const under = sheet(page),
      top = sheet(page)
    under.position.z = -5
    const words = [[96, 60], [150], [44, 88, 40], [126, 36], [70, 96], [168]]
    const tint = ['#d64584', '#5b6270', '#2f7fe0', '#3fa66b', '#8d78d8', '#5b6270']
    const print = (ctx, read) => {
      bar(ctx, 24, 24, 118, 15, '#3a4152')
      const row = min(5, Math.floor(read * 6))
      if (read > 0 && read < 1) bar(ctx, 14, 58 + row * 40, 240, 32, '#ffdf86', 8)
      words.forEach((line, i) => {
        let x = 24
        line.forEach((w, k) => {
          bar(ctx, x, 68 + i * 40, w, 12, k % 2 ? '#a9b0bd' : tint[i])
          x += w + 11
        })
        if (read * 6 > i + 0.92) {
          ctx.strokeStyle = '#3fa66b'
          ctx.lineWidth = 6
          ctx.lineCap = ctx.lineJoin = 'round'
          ctx.beginPath()
          ctx.moveTo(230, 74 + i * 40)
          ctx.lineTo(236, 81 + i * 40)
          ctx.lineTo(248, 66 + i * 40)
          ctx.stroke()
        }
      })
    }
    const clean = panel(under, 268, 318, 512, print)
    const face = panel(top, 268, 318, 512, print)
    clean.position.z = face.position.z = 4.6
    clean.userData.update(0)
    const ok = check(parent, 126)
    ok.position.set(892, 448, 390)
    acts.review = (t, p, hand) => {
      const left = hand.userData.left
      const dx = hand.position.x - left.position.x
      page.position.set(
        (hand.position.x + left.position.x) / 2,
        (hand.position.y + left.position.y) / 2 + 8,
        326,
      )
      page.rotation.set(-0.12, 0, Math.atan2(hand.position.y - left.position.y, dx))
      scale(page, p.show)
      flick(top, t - flips.review)
      face.userData.update(t > flips.review + 1 ? 0 : p.work)
      scale(ok, pop(p.done))
      ok.rotation.z = 0.1 * sin(t * 5)
    }
  }

  // Browser: a floating window, a cursor and the page the link opens.
  {
    const win = group()
    const W = 384,
      H = 312
    box(win, W + 12, H + 12, 16, 8, mat(0x39405a, { roughness: 0.5 }))
    // Where the link ends up on the window once the page has scrolled.
    const link = { x: 40, y: 236, w: 132, h: 34 }
    const face = panel(win, W, H, 768, (ctx, scroll, done, hit) => {
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(0, 0, W, H, 10)
      ctx.clip()
      bar(ctx, 0, 0, W, H, '#ffffff', 0)
      ctx.save()
      ctx.translate(-done * W, 190 * (1 - scroll))
      bar(ctx, 24, -128, 190, 20, '#39405a')
      for (let i = 0; i < 12; i++)
        bar(ctx, 24, -90 + i * 26, 160 + ((i * 97) % 160), 11, i % 3 ? '#dfe3ea' : '#c5cbd6')
      bar(ctx, 14, link.y - 14, 330, 100, '#ffffff', 0)
      const grow = 3 * hit
      const color = hit > 0.3 ? '#1763c4' : '#2f7fe0'
      bar(ctx, link.x - grow, link.y - grow, link.w + 2 * grow, link.h + 2 * grow, color, 9)
      bar(ctx, link.x + 26, link.y + 12, link.w - 52, 10, '#ffffff')
      ctx.restore()
      ctx.save()
      ctx.translate((1 - done) * W, 40)
      const sky = ctx.createLinearGradient(0, 0, W, 130)
      sky.addColorStop(0, '#ffb36a')
      sky.addColorStop(1, '#ff7f8f')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, W, 138)
      ctx.fillStyle = '#fff1d0'
      ctx.beginPath()
      ctx.arc(286, 62, 27, 0, 7)
      ctx.fill()
      ctx.fillStyle = '#3f9f75'
      ctx.beginPath()
      ctx.moveTo(0, 138)
      ctx.quadraticCurveTo(90, 44, 200, 138)
      ctx.quadraticCurveTo(290, 84, 384, 138)
      ctx.fill()
      bar(ctx, 24, 160, 206, 19, '#39405a')
      bar(ctx, 24, 196, 320, 11, '#c5cbd6')
      bar(ctx, 24, 220, 268, 11, '#dfe3ea')
      ctx.restore()
      bar(ctx, 0, 0, W, 40, '#e8ebf1', 0)
      for (const [i, c] of ['#f0525a', '#ffc93c', '#4cc98a'].entries()) bar(ctx, 14 + i * 21, 13, 14, 14, c)
      bar(ctx, 88, 9, 250, 22, '#ffffff')
      bar(ctx, 100, 17, done > 0.5 ? 150 : 104, 7, '#a9b0bd')
      ctx.restore()
    })
    face.position.z = 8.8
    const arrow = [
      [0, 0],
      [0, -62],
      [15, -47],
      [25, -70],
      [37, -65],
      [27, -43],
      [47, -43],
    ]
    const cursorGeo = new T.ShapeGeometry(new T.Shape(arrow.map(([x, y]) => new T.Vector2(x, y))))
    const cursor = group(win)
    mesh(cursor, cursorGeo, new T.MeshBasicMaterial({ color: 0xffffff })).scale.set(1.32, 1.28, 1)
    mesh(cursor, cursorGeo, new T.MeshBasicMaterial({ color: colors.ink }), 4.5, -9, 1)
    const spark = burst(win, 7)
    acts.browser = (t, p) => {
      win.position.set(-22, 268 + 6 * osc(t, 2), 120)
      win.rotation.set(0.02 * osc(t, 2, 1), 0.2, 0.012 * osc(t, 1))
      scale(win, pop(p.show))
      face.userData.update(p.work, p.done, p.hit)
      // It travels to the link, sinks with the press and leaves the way to the new page.
      const go = ease(t, 2.4, 3.15)
      const tx = -W / 2 + link.x + 88,
        ty = H / 2 - link.y - 18
      cursor.position.set(130 + (tx - 130) * go, 30 + (ty - 30) * go + 34 * sin(PI * go), 16)
      scale(cursor, windowAt(t, 2, 2.25, 4.5, 4.8) * (1 - 0.16 * p.hit))
      spark(windowAt(t, 3.4, 3.5, 3.54, 3.9), 46, tx, ty, 14)
    }
  }

  // Plan: a clipboard, and a pencil that goes where the hand takes it.
  {
    const board = group()
    box(board, 264, 322, 14, 7, 'wood')
    const under = group(board),
      top = group(board)
    for (const [s, z] of [
      [under, 5],
      [top, 8],
    ]) {
      s.position.set(0, -12, z)
      box(s, 232, 276, 5, 2, 'paper')
    }
    box(board, 92, 34, 16, 7, mat(0xc9d2de, { metalness: 0.55, roughness: 0.28 }), 0, 148, 10)
    const print = (ctx, ...ticks) => {
      bar(ctx, 22, 22, 112, 14, '#3a4152')
      ticks.forEach((f, i) => {
        const y = 64 + i * 62
        ctx.strokeStyle = f > 0 ? '#4cc98a' : '#a9b0bd'
        ctx.lineWidth = 4
        ctx.beginPath()
        ctx.roundRect(22, y, 30, 30, 7)
        ctx.stroke()
        bar(ctx, 68, y + 5, [134, 112, 124][i], 10, f > 0.95 ? '#d9d3c4' : '#7a8294')
        bar(ctx, 68, y + 21, [92, 120, 76][i], 8, '#dcd5c6')
        if (f <= 0) return
        // The tick is drawn at the speed of the pencil.
        const [x0, y0, x1, y1, x2, y2] = [27, y + 14, 36, y + 24, 56, y - 5]
        ctx.strokeStyle = '#2fa56c'
        ctx.lineWidth = 8
        ctx.lineCap = ctx.lineJoin = 'round'
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        const a = min(1, f / 0.35),
          b = max(0, (f - 0.35) / 0.65)
        ctx.lineTo(x0 + (x1 - x0) * a, y0 + (y1 - y0) * a)
        if (b) ctx.lineTo(x1 + (x2 - x1) * b, y1 + (y2 - y1) * b)
        ctx.stroke()
      })
    }
    const clean = panel(under, 232, 276, 464, print)
    const face = panel(top, 232, 276, 464, print)
    clean.position.z = face.position.z = 3
    clean.userData.update(0, 0, 0)
    const restingHand = { x: 364, y: -376, z: 358 }
    const pencil = group()
    pencil.name = 'Pencil'
    board.name = 'Clipboard'
    mesh(pencil, new T.CylinderGeometry(13, 13, 150, 6), mat(0xffc540), 0, -10)
    mesh(pencil, new T.CylinderGeometry(13.6, 13.6, 16, 16), mat(0xd5dde6, { metalness: 0.6, roughness: 0.3 }), 0, 72)
    mesh(pencil, new T.CapsuleGeometry(12.5, 14, 6, 14), mat(0xff8ea0), 0, 88)
    mesh(pencil, new T.CylinderGeometry(13, 5, 23, 14), mat(0xf3cf9e), 0, -96.5)
    mesh(pencil, new T.ConeGeometry(5, 12, 12), 'ink', 0, -penLength + 4).rotation.x = PI
    const spark = burst(parent, 7)
    acts.plan = (t, p, hand) => {
      const left = hand.userData.left
      // It moves with the hand that holds it, around the place the pencil aims at.
      const rest = restingHand
      board.position.set(
        boardAt.x + left.position.x - rest.x,
        boardAt.y + left.position.y - rest.y,
        boardAt.z + 0.5 * (left.position.z - rest.z),
      )
      board.rotation.set(0, boardAt.turn, boardAt.tilt, 'YZX')
      scale(board, p.show)
      flick(top, t - flips.plan)
      const gone = t > flips.plan + 1
      face.userData.update(...planLines.map((s) => (gone ? 0 : ease(t, s + 0.08, s + 0.36))))
      pencil.position.copy(hand.position)
      pencil.quaternion.copy(hand.quaternion)
      scale(pencil, p.show)
      const i = max(0, planLines.filter((s) => t > s + 0.3).length - 1)
      const s = planLines[i]
      const y = board.position.y + 47 - 62 * i
      spark(windowAt(t, s + 0.3, s + 0.4, s + 0.45, s + 0.8), 40, board.position.x - 70, y, 372)
    }
  }

  // Orchestrate: a baton and four small squirrels that hop on the beat.
  {
    const baton = group()
    mesh(baton, new T.CylinderGeometry(4.5, 9, 225, 14), mat(0xfff0d4), 0, 92)
    mesh(baton, new T.SphereGeometry(17, 20, 14), mat(0x8a4a2a), 0, -26)
    const fur = mat(0xd9692c, { roughness: 0.8 }),
      cream = mat(0xffdfb8, { roughness: 0.85 }),
      dark = mat(0x1d1210, { roughness: 0.15 }),
      shine = new T.MeshBasicMaterial({ color: 0xffffff })
    const ball = new T.SphereGeometry(1, 28, 20)
    const part = (to, m, x, y, z, a, b, c) => {
      const o = mesh(to, ball, m, x, y, z)
      o.scale.set(a, b, c)
      return o
    }
    const places = [
      [-158, colors.blue],
      [26, colors.green],
      [1196, 0xb98cf5],
      [1378, colors.red],
    ]
    const crew = places.map(([x, color], i) => {
      const g = group()
      g.position.set(x, -600, 250)
      const tail = group(g)
      tail.position.set(34, 22, -34)
      part(tail, fur, 22, 34, 0, 30, 46, 26)
      part(tail, cream, 36, 80, 0, 27, 32, 23)
      part(g, fur, 0, 44, 0, 44, 48, 38)
      part(g, cream, 0, 42, 17, 27, 37, 27)
      for (const s of [-1, 1]) part(g, fur, s * 24, 4, 20, 19, 11, 26)
      const head = group(g)
      head.position.set(0, 118, 6)
      part(head, fur, 0, 0, 0, 58, 50, 47)
      part(head, cream, 0, -17, 17, 47, 29, 36)
      part(head, dark, 0, -5, 53, 7, 5, 5)
      for (const s of [-1, 1]) {
        part(head, fur, s * 33, 50, -4, 17, 27, 11).rotation.z = -s * 0.25
        part(head, dark, s * 23, 8, 38, 12, 14, 10)
        mesh(head, new T.SphereGeometry(4, 10, 8), shine, s * 23 - 4, 14, 48)
      }
      const scarf = mesh(g, new T.TorusGeometry(34, 11, 12, 30), mat(color, { roughness: 0.7 }), 0, 78, 4)
      scarf.rotation.x = PI / 2
      const arms = [-1, 1].map((s) => {
        const a = group(g)
        a.position.set(s * 36, 62, 12)
        part(a, fur, s * 13, 0, 4, 21, 10, 11)
        return a
      })
      return { g, head, tail, arms, i }
    })
    acts.orchestrate = (t, p, hand) => {
      baton.position.copy(hand.position)
      baton.quaternion.copy(hand.quaternion)
      scale(baton, p.show)
      for (const { g, head, tail, arms, i } of crew) {
        const enter = ease(t, 0.12 + i * 0.1, 0.48 + i * 0.1)
        // Two take the beat and two the off-beat.
        const u = (t + (i % 2) * 0.5) % 1
        const air = max(0, sin(u * 2 * PI))
        const land = exp(-(((u - 0.56) / 0.07) ** 2))
        g.visible = enter > 0.002
        g.position.y = -604 + 58 * air * enter
        g.scale
          .set(1 + 0.1 * land, 1 - 0.13 * land + 0.05 * air, 1 + 0.1 * land)
          .multiplyScalar(1.12 * max(0.001, pop(enter)))
        g.rotation.y = i < 2 ? 0.35 : -0.35
        head.rotation.set(-0.1 * air, 0, 0.13 * osc(t, 3, i))
        tail.rotation.z = -0.1 - 0.22 * air + 0.16 * land
        arms.forEach((a, k) => (a.rotation.z = (k ? 1 : -1) * (-0.5 + 1.5 * air)))
      }
    }
  }

  // Voice: headphones with a microphone, worn by the head, and the sound going out or in.
  {
    const curve = (points) => new T.CatmullRomCurve3(points.map((p) => new V(...p)))
    const set = group(model.getObjectByName('Head'))
    set.rotation.z = 0.227
    const shell = mat(0x2f3a4a, { roughness: 0.35 }),
      soft = mat(0x1f6f67, { roughness: 0.75 })
    const band = curve([
      [-262, 18, 12],
      [-266, 110, 12],
      [-205, 196, 12],
      [-104, 240, 12],
      [0, 252, 12],
      [104, 240, 12],
      [205, 196, 12],
      [266, 110, 12],
      [262, 18, 12],
    ])
    mesh(set, new T.TubeGeometry(band, 70, 13, 12), shell)
    const cushion = curve([
      [-120, 241, 12],
      [-60, 254, 12],
      [0, 258, 12],
      [60, 254, 12],
      [120, 241, 12],
    ])
    mesh(set, new T.TubeGeometry(cushion, 30, 19, 14), soft)
    for (const s of [-1, 1]) {
      const cup = group(set)
      cup.position.set(s * 268, -10, 16)
      cup.rotation.z = s * -0.1
      mesh(cup, new T.CylinderGeometry(64, 64, 40, 36), soft, s * -8).rotation.z = PI / 2
      mesh(cup, new T.CylinderGeometry(54, 60, 26, 36), shell, s * 22).rotation.z = (-s * PI) / 2
      mesh(cup, new T.TorusGeometry(31, 6, 10, 36), 'gold', s * 35).rotation.y = PI / 2
    }
    const boom = curve([
      [-292, -40, 40],
      [-336, -104, 110],
      [-300, -158, 218],
      [-200, -178, 292],
      [-92, -160, 312],
    ])
    mesh(set, new T.TubeGeometry(boom, 36, 7, 10), shell)
    const tip = mesh(set, new T.CapsuleGeometry(17, 22, 8, 16), shell, -76, -157, 314)
    tip.rotation.z = PI / 2 - 0.1
    const teal = new T.MeshBasicMaterial({ color: 0x3fd0bb }),
      blue = new T.MeshBasicMaterial({ color: colors.blue })
    const barGeo = new RoundedBoxGeometry(20, 100, 10, 3, 5)
    const bars = [teal, blue].map((m) => Array.from({ length: 4 }, () => mesh(parent, barGeo, m)))
    acts.voice = (t, p) => {
      set.visible = p.show > 0.002
      set.scale.setScalar(0.9 + 0.1 * p.show)
      set.position.y = 190 * (1 - p.show)
      // Speech leaves by the microphone's side; what it hears arrives at the other ear.
      bars[0].forEach((b, i) => {
        const loud = (0.35 + 0.95 * max(0, p.jaw)) * (1.25 - i * 0.22) * (0.75 + 0.25 * osc(t, 16, -i * 1.3))
        b.position.set(118 - i * 46, 40, 300)
        b.visible = p.work > 0.01
        b.scale.set(p.work, max(0.05, p.work * loud), 1)
      })
      bars[1].forEach((b, i) => {
        const beat = 0.5 + 0.5 * sin(t * 8.4 + i * 1.1) * cos(t * 3.1 + i)
        b.position.set(1010 + i * 46, 238, 330)
        b.visible = p.done > 0.01
        b.scale.set(p.done, max(0.05, p.done * (0.3 + 0.95 * beat) * (0.7 + i * 0.16)), 1)
      })
    }
    acts.voice.hide = () => (set.visible = false)
  }

  // Compact: a long page folded like an accordion, pressed between the palms into one block.
  {
    const stack = group()
    const folds = 8,
      leaf = 66
    const tint = ['#d64584', '#5b6270', '#2f7fe0', '#3fa66b', '#8d78d8', '#5b6270', '#2f7fe0', '#d64584']
    const sheets = Array.from({ length: folds }, (_, i) => {
      const s = group(stack)
      box(s, leaf + 2, 232, 5, 1.5, 'paper')
      const face = panel(s, leaf, 228, 132, (ctx) => {
        for (let k = 0; k < 9; k++) bar(ctx, 9, 18 + k * 23, 20 + ((i * 17 + k * 29) % 29), 8, k % 3 ? '#c3c8d1' : tint[(i + k) % 8])
      })
      face.position.z = 2.8
      face.userData.update(0)
      // Lit like the sheet, so the folds read.
      face.material = new T.MeshStandardMaterial({ map: face.material.map, transparent: true, roughness: 0.7 })
      return s
    })
    const glass = mat(0x3f8ff0, { emissive: 0x1c57b8, emissiveIntensity: 0.55, roughness: 0.24 })
    const block = box(stack, 104, 128, 120, 16, glass)
    const ring = mesh(block, new T.TorusGeometry(26, 6, 10, 32), new T.MeshBasicMaterial({ color: 0xe6f2ff }), 0, 0, 61)
    const spark = burst(parent, 10)
    acts.compact = (t, p, hand) => {
      const left = hand.userData.left
      const x = (hand.position.x + left.position.x) / 2,
        y = (hand.position.y + left.position.y) / 2
      const width = max(84, hand.position.x - left.position.x - 46)
      stack.position.set(x, y + 4, 334)
      stack.rotation.set(0.06, 0, Math.atan2(hand.position.y - left.position.y, hand.position.x - left.position.x))
      scale(stack, p.show)
      const solid = p.done >= 0.5
      // Each leaf turns as much as the width between the palms asks for.
      const turn = Math.acos(min(0.97, width / (folds * leaf)))
      sheets.forEach((s, i) => {
        s.position.set((i + 0.5 - folds / 2) * leaf * cos(turn), 0, 0)
        s.rotation.y = i % 2 ? turn : -turn
        s.scale.y = 1 - 0.28 * p.work
        s.visible = !solid
      })
      block.visible = solid
      block.scale.setScalar((0.9 + 0.2 * p.hit) * (1 + 0.045 * sin(t * 6)))
      ring.rotation.z = t
      spark(p.hit, 135, x, y, 400)
    }
  }

  // Video: a clapperboard with a hinged stick, and the recording light.
  {
    const slate = group()
    const black = mat(0x242936, { roughness: 0.55 })
    box(slate, 292, 196, 18, 9, black, 146, -118, 0)
    const face = panel(slate, 292, 196, 584, (ctx, take) => {
      ctx.fillStyle = '#f4f1ea'
      ctx.font = '700 23px Segoe UI, system-ui, sans-serif'
      ctx.textAlign = 'left'
      ctx.fillText('NYXS', 20, 42)
      ctx.strokeStyle = '#7d8494'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      for (const y of [58, 122]) {
        ctx.moveTo(16, y)
        ctx.lineTo(276, y)
      }
      for (const x of [104, 190]) {
        ctx.moveTo(x, 58)
        ctx.lineTo(x, 122)
      }
      ctx.stroke()
      ctx.font = '700 40px Segoe UI, system-ui, sans-serif'
      ctx.textAlign = 'center'
      for (const [i, n] of ['3', '7', String(take)].entries()) ctx.fillText(n, [58, 147, 234][i], 105)
      bar(ctx, 20, 140, 150, 10, '#8d94a5')
      bar(ctx, 20, 162, 104, 10, '#5f6678')
    })
    face.position.set(146, -118, 9.4)
    const stripe = new T.Shape(
      [
        [0, -15],
        [28, -15],
        [46, 15],
        [18, 15],
      ].map(([x, y]) => new T.Vector2(x, y)),
    )
    const stripes = (to) => {
      box(to, 292, 34, 18, 5, black, 146, 0, 0)
      const white = new T.MeshBasicMaterial({ color: 0xf6f3ec })
      for (let i = 0; i < 5; i++) mesh(to, new T.ShapeGeometry(stripe), white, 10 + i * 55, 0, 9.6)
    }
    const lower = group(slate)
    lower.position.y = -2
    stripes(lower)
    const stick = group(slate)
    stick.position.set(0, 33, 0)
    stripes(stick)
    mesh(slate, new T.CylinderGeometry(9, 9, 22, 18), 'gold', 13, 16, 3).rotation.x = PI / 2
    const spark = burst(parent, 9)
    const light = mesh(
      parent,
      new T.SphereGeometry(31, 28, 20),
      new T.MeshBasicMaterial({ color: 0xff4653 }),
      884,
      468,
      380,
    )
    const halo = mesh(light, new T.TorusGeometry(48, 5, 10, 44), new T.MeshBasicMaterial({ color: 0xff8d94 }))
    acts.video = (t, p, hand) => {
      const left = hand.userData.left
      slate.position.set(left.position.x - 6, left.position.y + 138, 326)
      slate.rotation.z = 0.02 + 0.2 * (p.roll + 0.134)
      scale(slate, p.show)
      stick.rotation.z = 0.36 * p.work
      face.userData.update(t > claps[1] - 0.6 && t < 6.3 ? 2 : 1)
      spark(p.hit, 92, slate.position.x + 262, slate.position.y + 18, 390)
      const pulse = 0.5 + 0.5 * cos((t - claps[0]) * 2 * PI * 0.9)
      scale(light, pop(p.done) * (0.86 + 0.16 * pulse))
      halo.scale.setScalar(1 + 0.3 * (1 - pulse))
    }
  }

  return (mood, t, p, hand) => {
    for (const act of Object.values(acts)) act.hide?.()
    acts[mood]?.(t, p, hand)
  }
}
