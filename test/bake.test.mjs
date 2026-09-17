import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { measureFrame } from '../cli/lib/frame.mjs'
import { bakeStill } from '../cli/lib/bake.mjs'
import { pickFrame } from '../cli/lib/pick.mjs'

const dir = mkdtempSync(join(tmpdir(), 'dkbezeler-test-'))
const framePath = join(dir, 'frame.png')

/* A synthetic 200x400 frame: transparent everywhere, a solid dark bezel ring from
 * (10,10) to (189,389), and a transparent screen hole from (30,30) to (169,369).
 * One antialiased (alpha 128) rim pixel band just outside the bezel's top edge
 * exercises the exterior repair. */
before(async () => {
  const w = 200, h = 400
  const px = Buffer.alloc(w * h * 4, 0)
  const set = (x, y, r, g, b, a) => {
    const o = (y * w + x) * 4
    px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a
  }
  for (let y = 10; y < 390; y++) {
    for (let x = 10; x < 190; x++) {
      const inHole = x >= 30 && x < 170 && y >= 30 && y < 370
      if (!inHole) set(x, y, 40, 40, 40, 255)
    }
  }
  for (let x = 10; x < 190; x++) set(x, 9, 40, 40, 40, 128) // antialiased rim
  await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toFile(framePath)
})

test('measureFrame finds the screen hole', async () => {
  const m = await measureFrame(framePath)
  assert.equal(m.w, 200)
  assert.equal(m.h, 400)
  assert.deepEqual(m.hole, { x: 30, y: 30, w: 140, h: 340 })
})

test('measureFrame rejects a frame with no cutout', async () => {
  const solid = join(dir, 'solid.png')
  await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
    .png().toFile(solid)
  await assert.rejects(() => measureFrame(solid), /no transparent screen cutout/)
})

test('bakeStill fills the hole and repairs the exterior', async () => {
  const shot = join(dir, 'shot.png')
  await sharp({ create: { width: 140, height: 340, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } })
    .png().toFile(shot)

  const m = await measureFrame(framePath)
  const [out] = await bakeStill(shot, { file: framePath, ...m }, join(dir, 'baked'))
  const { data, info } = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const at = (x, y) => {
    const o = (y * info.width + x) * 4
    return [data[o], data[o + 1], data[o + 2], data[o + 3]]
  }
  assert.deepEqual(at(100, 200), [255, 0, 0, 255], 'screen center shows the capture')
  assert.deepEqual(at(15, 200), [40, 40, 40, 255], 'bezel stays bezel')
  assert.deepEqual(at(2, 2), [0, 0, 0, 0], 'outside the device stays fully transparent')
  assert.deepEqual(at(15, 9), [40, 40, 40, 128], 'antialiased rim keeps the frame\'s own alpha')
})

test('pickFrame prefers an exact device-resolution match', () => {
  const frames = [
    { name: 'iPhone 17 Pro - Portrait', file: 'a.png', w: 900, h: 1840, hole: { x: 48, y: 46, w: 804, h: 1748 } },
    { name: 'iPad Pro M5', file: 'b.png', w: 2000, h: 2600, hole: { x: 50, y: 50, w: 1900, h: 2500 } },
  ]
  const { frame, reason } = pickFrame({ w: 1206, h: 2622 }, frames)
  assert.equal(frame.name, 'iPhone 17 Pro - Portrait')
  assert.match(reason, /1206x2622/)
})

test('pickFrame falls back to aspect and rejects hopeless fits', () => {
  const frames = [
    { name: 'Some Phone', file: 'a.png', w: 900, h: 1840, hole: { x: 48, y: 46, w: 804, h: 1748 } },
  ]
  const ok = pickFrame({ w: 1000, h: 2174 }, frames) // same ~2.174 aspect as the hole
  assert.equal(ok.frame.name, 'Some Phone')
  assert.throws(() => pickFrame({ w: 1000, h: 1333 }, frames), /no frame fits/)
})

test('theme pair round-trips through the manifest beside frames', async () => {
  const { saveThemeBg, loadThemeBg, registerFrame, loadManifest } = await import('../cli/lib/frame.mjs')
  const { mkdtempSync, copyFileSync } = await import('node:fs')
  const themeDir = mkdtempSync(join(tmpdir(), 'dkbezeler-theme-'))
  saveThemeBg(themeDir, { light: '#ffffff', dark: '#101216' })
  copyFileSync(framePath, join(themeDir, 'frame.png'))
  await registerFrame(themeDir, 'frame.png', 'Test Frame')
  assert.deepEqual(loadThemeBg(themeDir), { light: '#ffffff', dark: '#101216' }, 'theme survives frame registration')
  assert.equal(loadManifest(themeDir).length, 1)
})

/* ---- the drawn frame (0.2) ---- */
import { bakeStillVector } from '../cli/lib/bake.mjs'
import { pickDevice, matchDevices, DEVICES, frameSVG, bakeLayout } from '../cli/lib/vector.mjs'
import { existsSync, readFileSync } from 'node:fs'

test('pickDevice names the phone by pixels, newest first', () => {
  assert.equal(pickDevice(1206, 2622).id, 'iphone-17-pro')
  assert.equal(pickDevice(1260, 2736).id, 'iphone-air')
  assert.equal(pickDevice(1179, 2556).id, 'iphone-16')
  assert.equal(pickDevice(1180, 2556).id, 'iphone-16', 'a pixel off still matches')
  assert.equal(pickDevice(1179, 2556, 'iphone-15-pro').id, 'iphone-15-pro', 'prefer picks a twin')
  assert.equal(pickDevice(1000, 1000), undefined)
  assert.ok(matchDevices(1179, 2556).length >= 3)
  assert.equal(DEVICES.length, 26)
})

test('bakeLayout keeps the capture unscaled and the canvas even', () => {
  const d = pickDevice(1179, 2556)
  const L = bakeLayout(d, { w: 1179, h: 2556 })
  assert.deepEqual([L.active.w, L.active.h], [1179, 2556])
  assert.equal(L.W % 2, 0)
  assert.equal(L.H % 2, 0)
  const off = bakeLayout(d, { w: 1180, h: 2556 })
  assert.deepEqual([off.crop.width, off.crop.height], [1179, 2556], 'a wide capture loses one column, not its scale')
})

test('frameSVG draws every device without an island/notch mix-up', () => {
  for (const d of DEVICES) {
    const svg = frameSVG(d)
    assert.match(svg, /<svg /)
    if (d.notch) assert.doesNotMatch(svg, /rx="3\.035"/, `${d.id}: no island pill on a notch phone`)
  }
})

test('bakeStillVector leaves the screen pixels untouched and the outside transparent', async () => {
  const shot = join(dir, 'shot-1206.png')
  await sharp({ create: { width: 1206, height: 2622, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } })
    .png().toFile(shot)
  const d = pickDevice(1206, 2622)
  const [out, sidecar] = await bakeStillVector(shot, d, join(dir, 'vector'))
  const meta = JSON.parse(readFileSync(sidecar, 'utf-8'))
  assert.equal(meta.device, 'iphone-17-pro')
  const { data, info } = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [meta.frame.w, meta.frame.h])
  const at = (x, y) => { const o = (y * info.width + x) * 4; return [data[o], data[o + 1], data[o + 2], data[o + 3]] }
  const cx = meta.active.x + Math.round(meta.active.w / 2), cy = meta.active.y + Math.round(meta.active.h / 2)
  assert.deepEqual(at(cx, cy), [255, 0, 0, 255], 'screen centre is the capture, byte for byte')
  assert.deepEqual(at(1, 1), [0, 0, 0, 0], 'outside the device stays fully transparent')
  assert.notDeepEqual(at(meta.active.x - 20, cy), [255, 0, 0, 255], 'the rim is drawn, not the capture')
  assert.ok(existsSync(sidecar))
})
