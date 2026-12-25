export declare const avatarNames: readonly ['Strivd', 'Jarvis', 'Prism', 'Stack', 'Tide', 'Ink']
export declare const avatarVariants: readonly ['Original', 'Reduced', 'Outline']
export type AvatarName = (typeof avatarNames)[number]
export type AvatarVariant = (typeof avatarVariants)[number]
export interface AvatarOptions {
  name: AvatarName
  variant?: AvatarVariant
  state?: 'idle' | 'listening' | 'thinking' | 'speaking'
  seconds?: number
  level?: number
  thumbnail?: boolean
  cssSize?: number
  light?: boolean
  reducedMotion?: boolean
  /** Device-relative camera angles in radians, ignored on stills and thumbnails. */
  yaw?: number
  pitch?: number
  slowTime?: number
  prismAngle?: number
  /** Optional accelerator for the additive pass in full-size Jarvis. */
  beginParticles?: (sprites: HTMLCanvasElement[], pixels: number, extent: number) => {
    add(x: number, y: number, radius: number, alpha: number, kind: number): void
    draw(ctx: CanvasRenderingContext2D): void
  } | null
}
export declare function drawAvatar(canvas: HTMLCanvasElement, options: AvatarOptions): void
