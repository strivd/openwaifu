import type { AvatarOptions } from './avatars.mjs'

type Begin = NonNullable<AvatarOptions['beginParticles']>
type Renderer = (pixels: number, extent: number) => ReturnType<Begin>

// Share a single offscreen surface across page changes. The caller still owns
// its visible 2D canvas, including the swipe snapshot and camera transform.
let begin: Renderer | null | undefined
export const beginFluxParticles: Begin = (sprites, pixels, extent) => {
  if (begin === undefined) begin = createRenderer(sprites)
  return begin?.(pixels, extent) ?? null
}

function createRenderer(sprites: HTMLCanvasElement[]): Renderer | null {
  const surface = document.createElement('canvas')
  const gl = surface.getContext('webgl', { antialias: false, depth: false })
  if (!gl) return null
  // Keep the surface alive for restoration. The frame callback falls back
  // to Canvas 2D while the context is lost.
  surface.addEventListener('webglcontextlost', event => event.preventDefault())
  surface.addEventListener('webglcontextrestored', () => { begin = undefined })

  const program = gl.createProgram()
  if (!program) return null
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader) return
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, `
    attribute vec3 point;
    attribute vec2 light;
    varying mediump vec2 sprite;
    void main() {
      gl_Position = vec4(point.xy, 0., 1.);
      gl_PointSize = point.z;
      sprite = light;
    }`)
  attach(gl.FRAGMENT_SHADER, `
    precision mediump float;
    varying vec2 sprite;
    uniform sampler2D atlas;
    void main() {
      vec2 uv = vec2((gl_PointCoord.x + sprite.x) / 3., gl_PointCoord.y);
      gl_FragColor = texture2D(atlas, uv) * sprite.y;
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)

  // Upload the same three radial gradients as the Canvas 2D path, once.
  const atlas = document.createElement('canvas')
  atlas.width = sprites[0].width * sprites.length
  atlas.height = sprites[0].height
  const ctx = atlas.getContext('2d')
  const texture = gl.createTexture(), buffer = gl.createBuffer()
  if (!ctx || !texture || !buffer) return null
  sprites.forEach((sprite, i) => ctx.drawImage(sprite, i * sprite.width, 0))
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE)

  const stride = 5
  let data = new Float32Array(2048 * stride)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  for (const [name, size, offset] of [['point', 3, 0], ['light', 2, 3]] as const) {
    const index = gl.getAttribLocation(program, name)
    gl.enableVertexAttribArray(index)
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4)
  }
  if (gl.getError() !== gl.NO_ERROR) return null

  return (pixels, extent) => {
    if (gl.isContextLost()) return null
    if (surface.width !== pixels || surface.height !== pixels) {
      surface.width = surface.height = pixels
      gl.viewport(0, 0, pixels, pixels)
    }
    const half = extent / 2
    let n = 0
    return {
      add(x, y, radius, alpha, kind) {
        if (n === data.length) {
          const larger = new Float32Array(n * 2)
          larger.set(data)
          data = larger
        }
        data[n++] = x / half
        data[n++] = -y / half
        data[n++] = radius * pixels / half
        data[n++] = kind
        data[n++] = alpha
      },
      draw(target) {
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n), gl.STREAM_DRAW)
        gl.drawArrays(gl.POINTS, 0, n / stride)
        target.drawImage(surface, -half, -half, extent, extent)
      },
    }
  }
}
