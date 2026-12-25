import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

export type Rig = Pick<Cubism4InternalModel['coreModel'], 'getParameterValueById' | 'setParameterValueById'>

const studioTracks = ['ParamHip', 'ParamArmLA', 'ParamArmRA', 'ParamArmLB', 'ParamArmRB', 'ParamHandL', 'ParamHandR']

// All time constants are in seconds. Eyes lead the head, then the shoulders follow.
export function damp(value: number, target: number, dt: number, seconds: number) {
  return target + (value - target) * Math.exp(-dt / seconds)
}

export class HiyoriPose {
  private time = 0
  private talk = 0
  private listen = 0
  private reaction = 0
  private look = { x: 0, y: 0, left: 0 }
  private values = new Map<string, number>()

  touch(x: number, y: number) {
    this.look = { x, y, left: 0.85 }
  }

  // Run in Cubism's natural movement pass, after saving the authored motion
  // and before physics. The blended pose never feeds back into the next clip.
  apply(rig: Rig, dt: number, tapping: boolean, speaking: boolean, listening: boolean, reduced: boolean, studio = false) {
    this.time += dt
    this.talk = damp(this.talk, Number(speaking), dt, speaking ? 0.12 : 0.32)
    this.listen = damp(this.listen, Number(listening), dt, 0.18)
    this.reaction = damp(this.reaction, Number(tapping), dt, tapping ? 0.1 : 0.32)
    this.look.left = Math.max(0, this.look.left - dt)

    const attention = Math.max(this.talk, this.listen)
    const look = Math.min(1, this.look.left / 0.45)
    const x = look * this.look.x
    const y = look * this.look.y
    const breath = Math.sin(this.time * 1.54)
    const sway = Math.sin(this.time * 0.81)
    const amplitude = reduced ? 0 : 1 - attention * 0.42
    const weight = (idle: number) => idle + (1 - idle) * this.reaction
    const blend = (id: string, scale: number, offset: number, lag: number, rest = 0) => {
      const authored = rig.getParameterValueById(id) - rest
      const target = rest + amplitude * (authored * weight(scale) + offset)
      const value = damp(this.values.get(id) ?? rest, target, dt, lag)
      this.values.set(id, value)
      rig.setParameterValueById(id, value)
    }

    // Hiyori_m01 has several 30° nods and a hard look away at the seam.
    // Keep the original blinks and hand poses, and let TapBody play at full range.
    blend('ParamEyeBallX', 0.42, x * 0.53, 0.055)
    blend('ParamEyeBallY', 0.32, y * 0.4, 0.055)
    blend('ParamAngleX', 0.62, sway * 2 + x * 7, 0.14)
    blend('ParamAngleY', 0.32, breath * 1.6 + y * 5 + this.talk * 3, 0.12)
    blend('ParamAngleZ', 0.48, this.listen * 7 - x * 2, 0.17)
    blend('ParamBodyAngleX', 0.55, sway + x * 2, 0.24)
    blend('ParamBodyAngleZ', 0.5, this.listen * 2, 0.24)
    if (studio) {
      // Studio pitch spans ±1 (Hiyori ±10). Let ParamBreath lift the chest on its own.
      blend('ParamBodyAngleY', 0.21, 0, 0.22)
      blend('ParamShoulder', 0.21, breath * 0.04, 0.18)
      // Keep hips, elbows and cuffs in sync by scaling their zero-centered tracks together.
      const scale = reduced ? 0 : weight(0.45)
      for (const id of studioTracks) {
        const value = rig.getParameterValueById(id)
        if (value) rig.setParameterValueById(id, value * scale)
      }
    } else {
      blend('ParamBodyAngleY', 0.42, breath * 0.8, 0.22)
      blend('ParamShoulder', 0.42, breath * 0.08, 0.18)
      blend('ParamArmLA', 0.72, 0, 0.12, -10)
      blend('ParamArmRA', 0.72, 0, 0.12, -10)
    }
    rig.setParameterValueById('ParamBreath', reduced ? 0 : 0.42 + (studio ? 0.224 : 0.32) * breath)

    const warmth = (1 - this.reaction) * attention
    rig.setParameterValueById('ParamCheek', rig.getParameterValueById('ParamCheek') + warmth * 0.18)
    for (const side of ['L', 'R']) {
      const brow = 'ParamBrow' + side + 'Y'
      rig.setParameterValueById(brow, rig.getParameterValueById(brow) + warmth * 0.19)
      const smile = 'ParamEye' + side + 'Smile'
      rig.setParameterValueById(smile, (studio ? rig.getParameterValueById(smile) : 0) + warmth * .24)
    }
  }
}
