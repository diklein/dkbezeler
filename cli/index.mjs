#!/usr/bin/env node
/**
 * DKBezeler — bake screenshots and screen recordings into a drawn device bezel.
 *
 *   dkbezeler <input …> [options]                       bake
 *   dkbezeler devices                                   the phones the generator knows
 *   dkbezeler check <input>                             exit 0 if it looks like a phone capture
 *   dkbezeler theme --light <hex> --dark <hex>          store your page backgrounds for clips
 *   dkbezeler measure <frame.png> [--name "…"]          register your own frame PNG (escape hatch)
 *   dkbezeler frames                                    list registered custom frames
 *
 * Bake options:
 *   --device <id>      force a phone (see `devices`); default: the capture's own, by pixels
 *   --frame <name|png> use a registered or ad-hoc custom frame PNG instead of the generator
 *   --out <dir>        output dir (default alongside the input)
 *   --name <base>      output base name, used verbatim (default: slugified input name)
 *   --bg-light <hex>   video corner colour, light master (default #ffffff)
 *   --bg-dark <hex>    video corner colour, dark master (default #0f1317 — pre-compensated
 *                      one step brighter than #0e1215 for the YUV420 round trip)
 *   --dir <bezels>     where `theme` and `measure` keep their files (default ./bezels)
 *
 * Stills  → <base>-framed.png     (transparent outside the device)
 * Videos  → <base>-light.mp4 / <base>-dark.mp4 (+ -3x native-resolution variants) and
 *           matching .jpg posters (H.264 has no alpha, so each master gets page-matched corners)
 * Every bake also writes <base>-bezel.json: intrinsic pixels, the frame's corner, the phone.
 *
 * Requires ffmpeg on PATH for video input only. Stills are pure sharp.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, dirname, basename, extname, resolve } from 'node:path'
import sharp from 'sharp'
import { measureFrame, loadManifest, registerFrame, loadThemeBg, saveThemeBg } from './lib/frame.mjs'
import { pickFrame } from './lib/pick.mjs'
import { bakeStill, bakeVideo, bakeStillVector, bakeVideoVector, DEFAULT_THEME_BG } from './lib/bake.mjs'
import { DEVICES, pickDevice, matchDevices, byId } from './lib/vector.mjs'

const IMAGE_EXT = /\.(png|jpe?g|webp|tiff?)$/i
const VIDEO_EXT = /\.(mov|mp4|m4v|webm)$/i

// Loose portrait-capture band for `check`: phone screens are ~2.16 tall, regular
// photos (3:4 ≈ 1.33) never fall in it.
const ASPECT_MIN = 1.95
const ASPECT_MAX = 2.35
const MIN_WIDTH = 700

async function mediaSize(file) {
  if (IMAGE_EXT.test(file)) {
    const meta = await sharp(file).metadata()
    // EXIF orientations 5-8 are rotated 90°: the raster is landscape, the capture portrait.
    const swap = (meta.orientation ?? 1) >= 5
    return { w: swap ? meta.height : meta.width, h: swap ? meta.width : meta.height, kind: 'image' }
  }
  if (VIDEO_EXT.test(file)) {
    requireFfmpeg()
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
    ], { encoding: 'utf-8' }).trim()
    const [w, h] = out.split(',').map(Number)
    return { w, h, kind: 'video' }
  }
  return null
}

function fail(msg, code = 2) {
  console.error(`dkbezeler: ${msg}`)
  process.exit(code)
}

/* Stills are pure sharp (installed with this package). Video input shells out to
   ffmpeg/ffprobe, which npm cannot install — say so plainly instead of ENOENT. */
function requireFfmpeg() {
  for (const bin of ['ffmpeg', 'ffprobe']) {
    try {
      execFileSync(bin, ['-version'], { stdio: 'ignore' })
    } catch {
      fail(
        `video input needs ${bin}, which is not installed (or not on PATH).\n` +
        `  macOS:  brew install ffmpeg\n` +
        `  Linux:  apt install ffmpeg (or your distro's equivalent)\n` +
        `  Windows / other: https://ffmpeg.org/download.html\n` +
        `Stills need nothing extra.`
      )
    }
  }
}

function flag(args, name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}

function positionals(args) {
  const takesValue = new Set(['--dir', '--frame', '--device', '--out', '--name', '--bg-light', '--bg-dark'])
  return args.filter((a, i) => !a.startsWith('--') && !takesValue.has(args[i - 1]))
}

const args = process.argv.slice(2)
const command = args[0]
const bezelsDir = resolve(flag(args, '--dir') ?? 'bezels')

if (!command) {
  console.error('usage: dkbezeler <input …> | devices | check <input> | theme | measure <png> | frames — see --help')
  process.exit(2)
}

if (command === '--help' || command === '-h') {
  console.log(`dkbezeler <input …> [--device id] [--out dir] [--name base] [--bg-light hex] [--bg-dark hex]
dkbezeler devices
dkbezeler check <input>
dkbezeler theme --light <hex> --dark <hex> [--dir bezels]
dkbezeler measure <frame.png> [--name "…"] [--dir bezels]     custom frame PNGs (escape hatch)
dkbezeler frames [--dir bezels]
dkbezeler <input …> --frame <name|png>                           bake into a custom frame

The frame is drawn for the phone that took the capture, from Apple's dimensional
drawings: a capture's native pixel size names its phone, and where generations share a
screen size the newest wins (--device picks another). No frame art is downloaded.

Video corners must match YOUR page backgrounds (H.264 has no alpha). Set them once
with \`dkbezeler theme\`; --bg-light/--bg-dark override per bake.`)
  process.exit(0)
}

if (command === 'devices') {
  for (const d of DEVICES) console.log(`${d.id.padEnd(20)} ${d.name.padEnd(20)} ${d.screenshot.w}×${d.screenshot.h}`)
  process.exit(0)
}

if (command === 'theme') {
  const light = flag(args, '--light')
  const dark = flag(args, '--dark')
  if (!light || !dark) fail('theme needs --light <hex> and --dark <hex>, your page backgrounds in each mode')
  for (const v of [light, dark]) {
    if (!/^#[0-9a-f]{6}$/i.test(v)) fail(`not a hex colour: ${v} (expected #rrggbb)`)
  }
  mkdirSync(bezelsDir, { recursive: true })
  saveThemeBg(bezelsDir, { light, dark })
  console.log(`theme: video corners will bake light=${light} dark=${dark} (stored in ${join(bezelsDir, 'frames.json')})`)
  console.log('tip: near-black darks decode ~1 unit darker through YUV420; set the value one step brighter than your CSS background')
  process.exit(0)
}

if (command === 'init') {
  fail('`init` is gone: since 0.2 DKBezeler draws every iPhone frame itself and downloads no bezel art. Just bake: dkbezeler <input>. For a device it does not know, register your own PNG with `measure`.')
}

if (command === 'measure') {
  const files = positionals(args.slice(1))
  if (!files.length) fail('measure needs at least one frame PNG')
  mkdirSync(bezelsDir, { recursive: true })
  for (const f of files) {
    if (!existsSync(f)) fail(`no such file: ${f}`)
    // Copy into the bezels dir if it lives elsewhere, so frames.json paths stay local.
    const name = flag(args, '--name') ?? basename(f, extname(f))
    const local = join(bezelsDir, basename(f))
    if (resolve(f) !== resolve(local)) {
      execFileSync('cp', [f, local])
    }
    const { w, h, hole } = await registerFrame(bezelsDir, basename(f), name).catch((e) => fail(e.message))
    console.log(`${name}: ${w}x${h}, screen ${hole.w}x${hole.h} at +${hole.x}+${hole.y}`)
  }
  process.exit(0)
}

if (command === 'frames') {
  const frames = loadManifest(bezelsDir)
  if (!frames.length) {
    console.log(`no custom frames registered in ${bezelsDir} — the generator covers every iPhone since the 12 (see \`dkbezeler devices\`); register a PNG with \`dkbezeler measure\` for anything else`)
    process.exit(0)
  }
  for (const f of frames) {
    console.log(`${f.name}  (${f.file}, ${f.w}x${f.h}, screen ${f.hole.w}x${f.hole.h})`)
  }
  process.exit(0)
}

if (command === 'check') {
  const input = positionals(args.slice(1))[0]
  if (!input || !existsSync(input)) process.exit(1)
  const size = await mediaSize(input).catch(() => null)
  if (!size) process.exit(1)
  const aspect = size.h / size.w
  if (size.h > size.w && size.w >= MIN_WIDTH && aspect >= ASPECT_MIN && aspect <= ASPECT_MAX) {
    console.log(`device-${size.kind}`)
    process.exit(0)
  }
  process.exit(1)
}

// ── bake ─────────────────────────────────────────────────────────────────────
const inputs = positionals(args)
if (!inputs.length) fail('nothing to bake')

const frameArg = flag(args, '--frame')
const deviceArg = flag(args, '--device')
if (frameArg && deviceArg) fail('--frame and --device are alternatives: a custom PNG, or a drawn phone')
if (deviceArg && !byId(deviceArg)) fail(`unknown device id "${deviceArg}" — see \`dkbezeler devices\``)

// Corner colour precedence: per-bake flags > `dkbezeler theme` stored pair > defaults.
const storedBg = loadThemeBg(bezelsDir)
const themeBg = {
  light: flag(args, '--bg-light') ?? storedBg?.light ?? DEFAULT_THEME_BG.light,
  dark: flag(args, '--bg-dark') ?? storedBg?.dark ?? DEFAULT_THEME_BG.dark,
}
const bgIsDefault = !flag(args, '--bg-light') && !flag(args, '--bg-dark') && !storedBg

for (const input of inputs) {
  if (!existsSync(input)) fail(`no such file: ${input}`)
  const size = await mediaSize(input)
  if (!size) fail(`unsupported file type: ${input}`)

  const outDir = flag(args, '--out') ?? dirname(input)
  mkdirSync(outDir, { recursive: true })
  // An explicit --name is used VERBATIM — slugifying it would strip meaningful
  // characters and land re-bakes beside the originals instead of replacing them.
  const base = flag(args, '--name') ?? basename(input, extname(input))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const outBase = join(outDir, base)

  // ---- custom PNG frame (escape hatch)
  if (frameArg) {
    const frames = loadManifest(bezelsDir)
    let frame
    if (/\.png$/i.test(frameArg)) {
      if (!existsSync(frameArg)) fail(`no such frame: ${frameArg}`)
      const measured = await measureFrame(frameArg).catch((e) => fail(e.message))
      frame = { name: basename(frameArg, '.png'), file: resolve(frameArg), ...measured }
    } else {
      const found = frames.find((f) => f.name.toLowerCase().includes(frameArg.toLowerCase()))
      if (!found) fail(`no registered frame matches "${frameArg}" — see \`dkbezeler frames\``)
      frame = found
      if (!frame.file.startsWith('/')) frame = { ...frame, file: join(bezelsDir, frame.file) }
    }
    if (!existsSync(frame.file)) fail(`frame asset missing: ${frame.file}`)
    console.log(`${basename(input)} (${size.w}x${size.h}) → custom frame "${frame.name}"`)
    const outputs = size.kind === 'image'
      ? await bakeStill(input, frame, outBase)
      : await bakeVideo(input, frame, outBase, themeBg)
    for (const o of outputs) console.log(`  ${o}`)
    continue
  }

  // ---- drawn frame for the capture's own phone
  let device = deviceArg ? byId(deviceArg) : pickDevice(size.w, size.h)
  if (!device) {
    // No phone has that screen. If the user registered custom frames, fall back to the
    // raster picker (aspect match); otherwise say exactly what to do.
    const frames = loadManifest(bezelsDir)
    if (frames.length) {
      try {
        const { frame, reason } = pickFrame(size, frames)
        const f = frame.file.startsWith('/') ? frame : { ...frame, file: join(bezelsDir, frame.file) }
        console.log(`${basename(input)} (${size.w}x${size.h}) → custom frame "${f.name}" — ${reason}`)
        const outputs = size.kind === 'image' ? await bakeStill(input, f, outBase) : await bakeVideo(input, f, outBase, themeBg)
        for (const o of outputs) console.log(`  ${o}`)
        continue
      } catch (e) {
        fail(e.message, 1)
      }
    }
    fail(`${basename(input)} (${size.w}x${size.h}) matches no phone the generator knows (see \`dkbezeler devices\`). Pass --device <id> if it is a resized capture, or register a frame PNG with \`measure\` for another device.`, 1)
  }
  const twins = matchDevices(size.w, size.h).filter((d) => d !== device)
  const why = deviceArg ? 'forced by --device' : twins.length ? `by pixels; also fits ${twins.map((d) => d.name).join(', ')} — newest wins, --device to choose` : 'by pixels'
  console.log(`${basename(input)} (${size.w}x${size.h}) → ${device.name} — ${why}`)
  const outputs = size.kind === 'image'
    ? await bakeStillVector(input, device, outBase)
    : await bakeVideoVector(input, device, size, outBase, themeBg)
  for (const o of outputs) console.log(`  ${o}`)
  if (size.kind === 'video') {
    console.log(`  light/dark versions: render both, swap with CSS (see DKBezelVideo)`)
    if (bgIsDefault) {
      console.log(
        `  NOTE: corners baked with the default backgrounds (light ${themeBg.light}, dark ${themeBg.dark}).\n` +
        `  They must match YOUR page's backgrounds or they will read as tinted squares.\n` +
        `  Set yours once: dkbezeler theme --light <hex> --dark <hex>`
      )
    }
  }
}
