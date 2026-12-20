import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clips, durations, sample } from './motion.mjs'

test('the same poses loop at chat and preview rates, including spring state', () => {
  for (const [name, { lead, loop }] of Object.entries(clips)) {
    assert.deepEqual(sample(name, lead), sample(name, lead + loop))
    // The last frame of a round leads into the first of the next as any other does.
    const end = sample(name, lead + loop - 1 / 24)
    const next = sample(name, lead)
    for (const key of ['Lx', 'Ly', 'Rx', 'Ry', 'chest', 'neck', 'lean'])
      assert.ok(Math.abs(end[key] - next[key]) < 20, [name, key, end[key], next[key]].join(' '))
    for (let frame = 0; frame < (lead + loop) * 24; frame++) {
      const pose = sample(name, frame / 24)
      assert.ok(Object.values(pose).every(Number.isFinite))
      assert.ok(pose.jump >= 0)
      assert.ok(Math.abs(pose.earL) < 0.6 && Math.abs(pose.earR) < 0.6)
      assert.ok(pose.blinkAmount >= 0 && pose.blinkAmount <= 1.000001)
    }
  }
})
test('every gesture starts with nothing in hand, and those that play whole end that way', () => {
  for (const name of Object.keys(durations)) {
    for (const t of clips[name].lead ? [0] : [0, durations[name] - 0.001]) {
      const pose = sample(name, t)
      for (const key of ['Lon', 'Ron', 'show', 'done', 'happy', 'sad', 'shutL', 'shutR', 'open'])
        assert.ok(Math.abs(pose[key]) < 0.02, [name, t, key, pose[key]].join(' '))
    }
  }
})
test('a pose never jumps between two frames of the chat', () => {
  for (const name of Object.keys(durations)) {
    for (let i = 24; i < (durations[name] - 1) * 24; i++) {
      const a = sample(name, i / 24),
        b = sample(name, (i + 1) / 24)
      for (const side of ['L', 'R']) {
        const step = Math.hypot(b[side + 'x'] - a[side + 'x'], b[side + 'y'] - a[side + 'y'], b[side + 'z'] - a[side + 'z'])
        assert.ok(step < 75, [name, i, side, step].join(' '))
      }
    }
  }
})
test('the first leap is ballistic, lands on the floor and compresses the body', () => {
  const y = (t) => sample('celebrate', t).jump
  const acceleration = (y(0.8) - 2 * y(0.7) + y(0.6)) / 0.01
  assert.ok(Math.abs(acceleration + 3680) < 0.01)
  assert.ok(y(0.7) > y(1.45))
  assert.equal(y(1), 0)
  assert.ok(sample('celebrate', 1.083).chest < -15)
  assert.ok(sample('celebrate', 1.083).tip !== sample('celebrate', 1.083).base)
})
test('the laptop opens once, typing alternates and pauses to read', () => {
  assert.equal(sample('code', 0).hinge, 0)
  assert.equal(sample('code', 8).hinge, 1)
  assert.ok(sample('code', 1).pressL > sample('code', 1).pressR)
  assert.ok(sample('code', 1.1).pressR > sample('code', 1.1).pressL)
  assert.equal(sample('code', 1.9).pressL, 0)
  assert.equal(sample('code', 1.9).pressR, 0)
})

test('the greeting raises the arm, waves three times and settles', () => {
  const at = (t) => sample('wave', t)
  assert.ok(at(0.34).wave > at(0.34).openPaw)
  assert.ok(at(1.2).shoulder > 0.999 && at(1.2).wave > 0.999 && at(1.2).openPaw > 0.999)
  const turns = (key) => {
    const peaks = []
    for (let i = 73; i < 220; i++) {
      const [a, b, c] = [-1, 0, 1].map((d) => at((i + d) / 100)[key])
      if (b > 0.5 && b > a && b >= c) peaks.push(i / 100)
    }
    return peaks
  }
  const arm = turns('swing'), hand = turns('hand'), fingers = turns('digits')
  assert.equal(arm.length, 3)
  // Each joint arrives after the one that carries it.
  arm.forEach((t, i) => assert.ok(t < hand[i] && hand[i] < fingers[i]))
  for (const key of ['wave', 'openPaw', 'shoulder', 'swing', 'hand', 'digits']) assert.ok(Math.abs(at(2.99)[key]) < 0.01, key)
})
