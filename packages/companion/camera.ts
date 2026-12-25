import { imageLimit } from './chat'

export const cameraError = 'Allow camera access in your phone’s settings, then try again.'

// A permission sheet can outlive the page or gesture that opened it.
export async function openCamera(video: HTMLVideoElement, signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 } },
  })
  const stop = () => {
    signal.removeEventListener('abort', stop)
    stream.getTracks().forEach(track => track.stop())
    if (video.srcObject === stream) video.srcObject = null
  }
  if (signal.aborted) { stop(); return }
  signal.addEventListener('abort', stop, { once: true })
  try {
    video.srcObject = stream
    await video.play()
  } catch (error) {
    // Detaching the stream on release can also reject the pending play().
    if (!signal.aborted) stop()
    throw error
  }
}

export function takePhoto(video: HTMLVideoElement): string {
  const { videoWidth: width, videoHeight: height } = video
  if (!width || !height || video.readyState < 2) throw Error('No frame')
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1600 / Math.max(width, height))
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
  for (const quality of [.85, .7, .5]) {
    const image = canvas.toDataURL('image/jpeg', quality)
    if (image.startsWith('data:image/jpeg;base64,') && (image.length - 23) * .75 <= imageLimit)
      return image
  }
  throw Error('Could not encode JPEG')
}
