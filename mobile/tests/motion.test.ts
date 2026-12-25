import { expect, it } from 'vitest'
import { Parallax } from '@openwaifu/companion/motion'
import { HiyoriPose } from '@openwaifu/companion/hiyori'

const flat = { x: 0, y: 0, z: 0, w: 1 }
function rotate(axis: 'x' | 'y' | 'z', degrees: number) {
  const half = degrees * Math.PI / 360
  return { ...flat, [axis]: Math.sin(half), w: Math.cos(half) }
}

it('calibrates upright and interprets tilt in device axes even across a quaternion sign change', () => {
  const tilt = new Parallax()
  const upright = rotate('x', 90)
  tilt.sample(upright, 0, 0)
  tilt.update(0.1, 0)
  expect([tilt.x, tilt.y]).toEqual([0, 0])
  // upright * rotation about the phone's own Y axis
  const turn = rotate('y', 12)
  const x = upright.x * turn.w, y = upright.w * turn.y
  tilt.sample({ x: -x, y: -y, z: -y, w: -x }, 0, 33)
  tilt.update(0.1, 100)
  expect(tilt.x).toBeGreaterThan(0.25)
  expect(tilt.y).toBeCloseTo(0)
  tilt.sample({ ...upright, initial: true }, 0, 110)
  tilt.update(1, 120)
  expect(tilt.x).toBeCloseTo(0)
})

it.each([
  [0, 1, 0], [90, 0, -1], [180, -1, 0], [270, 0, 1], [-90, 0, 1],
])('keeps roll in screen coordinates at %i degrees', (angle, x, y) => {
  const tilt = new Parallax()
  tilt.sample(flat, angle, 0)
  tilt.sample(rotate('y', 20), angle, 33)
  tilt.update(1, 100)
  expect(tilt.x).toBeCloseTo(x * 0.935, 2)
  expect(tilt.y).toBeCloseTo(y * 0.935, 2)
  tilt.sample(rotate('y', 20), angle + 90, 110)
  tilt.update(1, 150)
  expect(tilt.x).toBeCloseTo(0)
  expect(tilt.y).toBeCloseTo(0)
})

it('filters tremor, rejects invalid input and eases back if readings stop', () => {
  const tilt = new Parallax()
  tilt.sample(flat, 0, 0)
  tilt.sample(rotate('x', 0.35), 0, 33)
  tilt.sample({ ...flat, y: NaN }, 0, 50)
  tilt.update(0.1, 100)
  expect([tilt.x, tilt.y]).toEqual([0, 0])
  tilt.sample(rotate('x', -40), 0, 120)
  tilt.update(0.016, 136)
  expect(tilt.y).toBeLessThan(0)
  expect(tilt.y).toBeGreaterThan(-0.15)
  tilt.update(0.3, 436)
  expect(tilt.y).toBeLessThan(-0.8)
  expect(tilt.y).toBeGreaterThan(-1)
  tilt.update(1, 1450)
  expect(tilt.y).toBeCloseTo(0)
  tilt.sample(rotate('x', -40), 0, 1500)
  tilt.update(0.1, 1600)
  expect(tilt.y).toBeCloseTo(0)
  tilt.sample(rotate('x', -20), 0, 1633)
  tilt.reset()
  tilt.update(0.1, 1700)
  expect(tilt.y).toBe(0)
})

it('damps independently of frame rate and gradually follows a changed grip', () => {
  const step = (fps: number) => {
    const tilt = new Parallax()
    tilt.sample(flat, 0, 0)
    for (let i = 1; i <= 30; i++) {
      tilt.sample(rotate('z', -22), 0, i * 1000 / 30)
      for (let j = 0; j < fps / 30; j++) tilt.update(1 / fps, i * 1000 / 30)
    }
    const start = tilt.x
    for (let i = 31; i <= 900; i++) {
      tilt.sample(rotate('z', -22), 0, i * 1000 / 30)
      tilt.update(1 / 30, i * 1000 / 30)
    }
    expect(start).toBeGreaterThan(0.4)
    expect(tilt.x).toBeLessThan(0.05)
    return start
  }
  expect(step(30)).toBeCloseTo(step(120), 5)
})

it('softens the idle nod, follows a touch and leaves blinks, lips and physics to Cubism', () => {
  const pose = new HiyoriPose()
  const authored: Record<string, number> = { ParamAngleY: -30 }
  const frame: Record<string, number> = {}
  const rig = {
    getParameterValueById: (id: string) => authored[id] ?? 0,
    setParameterValueById: (id: string, value: number) => { frame[id] = value },
  }
  const run = (count: number, tap = false, speaking = false, reduced = false) => {
    for (let i = 0; i < count; i++) pose.apply(rig, 1 / 60, tap, speaking, false, reduced)
  }
  run(60)
  expect(frame.ParamAngleY).toBeGreaterThan(-12)
  expect(frame.ParamAngleY).toBeLessThan(-4)
  pose.touch(1, 0)
  run(5, true)
  expect(frame.ParamEyeBallX).toBeGreaterThan(0.3)
  run(30, true)
  expect(frame.ParamAngleY).toBeLessThan(-24)
  run(120, false, true)
  expect(frame.ParamEyeBallX).toBeCloseTo(0)
  expect(frame.ParamCheek).toBeGreaterThan(0.1)
  run(120, false, false, true)
  expect(frame.ParamAngleY).toBeCloseTo(0)
  expect(frame.ParamBreath).toBe(0)
  for (const id of ['ParamMouthOpenY', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamHairFront'])
    expect(frame).not.toHaveProperty(id)
})

function playBody(studio: boolean, authored: Record<string, number>) {
  const pose = new HiyoriPose()
  const frame: Record<string, number> = {}
  const rig = {
    getParameterValueById: (id: string) => authored[id] ?? 0,
    setParameterValueById: (id: string, value: number) => { frame[id] = value },
  }
  return (frames: number, tapping = false, reduced = false) => {
    for (let i = 0; i < frames; i++) pose.apply(rig, 1 / 60, tapping, false, false, reduced, studio)
    return { ...frame }
  }
}

it('keeps breathing out of Studio pitch and retains Hiyori’s original breath and arm rest', () => {
  const studio = playBody(true, {})
  const hiyori = playBody(false, { ParamArmLA: -10 })
  for (let i = 1; i <= 300; i++) {
    const breath = Math.sin(i / 60 * 1.54)
    const quiet = studio(1)
    const original = hiyori(1)
    expect(quiet.ParamBodyAngleY).toBe(0)
    expect(quiet.ParamBreath).toBeCloseTo(0.42 + 0.224 * breath, 5)
    expect(Math.abs(quiet.ParamShoulder)).toBeLessThanOrEqual(0.04)
    expect(original.ParamBreath).toBeCloseTo(0.42 + 0.32 * breath, 5)
    expect(original.ParamArmLA).toBe(-10)
    expect(original.ParamAngleY).toBe(quiet.ParamAngleY)
    if (i === 60) expect(original.ParamBodyAngleY).toBeGreaterThan(0.65)
  }
})

it('scales Studio limbs together, eases into full tap reactions and respects Reduce Motion', () => {
  const limbs = {
    ParamHip: 0.4, ParamArmLA: -0.3, ParamArmLB: 0.5, ParamArmRA: 0.7,
    ParamArmRB: -0.6, ParamHandL: 0.1, ParamHandR: -0.15,
  }
  const play = playBody(true, { ParamBodyAngleY: -0.5, ...limbs })
  const idle = play(120)
  const firstTap = play(1, true)
  const reaction = play(120, true)
  const settled = play(180)
  const reduced = play(120, false, true)
  expect(idle.ParamBodyAngleY).toBeCloseTo(-0.105, 4)
  expect(reaction.ParamBodyAngleY).toBeCloseTo(-0.5, 3)
  expect(firstTap.ParamHip).toBeGreaterThan(idle.ParamHip)
  expect(firstTap.ParamHip).toBeLessThan(reaction.ParamHip)
  for (const [id, value] of Object.entries(limbs)) {
    expect(idle[id]).toBeCloseTo(0.45 * value, 5)
    expect(reaction[id]).toBeCloseTo(value, 4)
    expect(settled[id]).toBeCloseTo(idle[id], 3)
    expect(reduced[id]).toBeCloseTo(0, 5)
  }
  expect(reduced.ParamBodyAngleY).toBeCloseTo(0, 3)
  expect(reduced.ParamBreath).toBe(0)
})
