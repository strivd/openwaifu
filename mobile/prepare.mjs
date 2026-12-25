import { copyFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

const root = await realpath(resolve(import.meta.dirname, process.env.OPENWAIFU_LIVE2D_DIR || '../Assets/Avatars/Live2D'))
const output = join(import.meta.dirname, 'public')
if (root === output || root.startsWith(output + sep))
  throw Error('Keep OPENWAIFU_LIVE2D_DIR outside the generated public directory')

async function runtimeFile(name, file) {
  const path = join(root, name, file)
  if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(moc3|png|[a-z]+3\.json)$/.test(file) || await realpath(path) !== path)
    throw Error('Invalid Live2D file reference for ' + name)
  return path
}

// Vite ships the entire generated directory, including leftovers from earlier builds.
await rm(output, { recursive: true, force: true })
for (const name of ['Hiyori', 'Ren']) {
  const model = name + '.model3.json'
  const { FileReferences: refs } = JSON.parse(await readFile(await runtimeFile(name, model), 'utf8'))
  // Include only runtime files listed by the two models. Ignore unused artwork
  // and authoring files even when they share an extension with a texture.
  const files = [model, refs.Moc, ...refs.Textures, refs.Physics, refs.DisplayInfo, refs.Pose, refs.UserData,
    ...Object.values(refs.Motions ?? {}).flat().map(motion => motion.File),
    ...(refs.Expressions ?? []).map(expression => expression.File)]
  for (const file of new Set(files)) {
    if (file === undefined) continue
    const source = await runtimeFile(name, file)
    const dest = join(output, name, file)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(source, dest)
  }
}

// Keep one continuous image across the operating system, WebView and Vue.
// The launcher keeps its tile. On the launch screen only its folded W is used.
const sky = await readFile(new URL('launch-background.svg', import.meta.url), 'utf8')
const mark = await readFile(new URL('mark.svg', import.meta.url), 'utf8')
const symbol = mark.replace('<rect width="1024" height="1024" fill="url(#twilight)"/>', '')
if (symbol === mark) throw Error('Missing OpenWaifu launcher background')
const centered = symbol.replace('<svg ', '<svg x="384" y="386" ')
  .replace('width="1024" height="1024"', 'width="256" height="256"')
await writeFile(join(output, 'launch.svg'), sky.replace('</svg>', centered + '</svg>'))
