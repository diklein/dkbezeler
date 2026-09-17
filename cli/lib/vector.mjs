/**
 * DKBezeler frame generator. Pure ESM JavaScript, no dependencies, so the same file
 * serves the site (React wrapper), the bake script (Node + sharp), and the published
 * package. Everything is in millimetres inside the SVG's own coordinate space, from the
 * numbers in ./specs.mjs, which were transcribed from Apple's accessory dimensional
 * drawings. No raster art is involved anywhere: the frame is drawn, not traced.
 *
 * Layers, outside in: buttons → housing (metal, grain, antenna bands, chamfer highlight,
 * seam, outline) → cover glass (black bezel with a soft fall-off, the active area cut
 * OUT of it) → the screen (a capture, a blank, or nothing) → Dynamic Island or notch
 * with the front camera.
 *
 * @typedef {{ y: number, half: number, label: string, out?: number }} Button
 * @typedef {{ id: string, name: string, w: number, h: number, glassInset: number,
 *   activeInset: number, corner: { extent: number, extentY?: number, points: number[][] },
 *   island?: { w: number, h: number, cy: number },
 *   notch?: { w: number, h: number, rBottom: number, rTop: number },
 *   buttonOut: number, left: Button[], right: Button[], screenshot: { w: number, h: number } }} DeviceSpec
 */

import { DEVICES } from '../../data/specs.mjs'
export { DEVICES }

/* ------------------------------------------------------------------ matching -- */

/** Frames that fit a capture, by native pixel size, newest first. Tolerance covers
 *  exports that land a pixel or two off (Dot's 15 Pro-class captures are 1180 wide). */
export function matchDevices(width, height, tolerance = 3) {
  return DEVICES.filter((d) => Math.abs(d.screenshot.w - width) <= tolerance && Math.abs(d.screenshot.h - height) <= tolerance)
}

/** The frame for a capture. Identical sizes across generations resolve to the newest
 *  model unless `prefer` names one of the matches. */
export function pickDevice(width, height, prefer) {
  const matches = matchDevices(width, height)
  return matches.find((d) => d.id === prefer) ?? matches[0]
}

export function byId(id) {
  return DEVICES.find((d) => d.id === id)
}

/** Cover-fitting a capture into a frame's active area trims this many capture pixels
 *  in total along one axis. 0 when the frame is the capture's own device. */
export function cropPixels(d, width, height) {
  const active = (d.w - 2 * d.activeInset) / (d.h - 2 * d.activeInset)
  const shot = width / height
  if (shot > active) return { axis: 'width', px: Math.round(width - height * active) }
  return { axis: 'height', px: Math.round(height - width / active) }
}

/* ------------------------------------------------------------------ geometry -- */

const f = (v) => (Math.round(v * 1000) / 1000).toString()
const pathOf = (pts) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`

/* Apple dimensions each corner as sample points on a continuous-curvature curve. Fit
 * the superellipse exponent n to them: |x/ex|^n + |y/ey|^n = 1. */
function fitExponent(ex, ey, points) {
  let best = 2
  let bestErr = Infinity
  for (let n = 2; n <= 8; n += 0.01) {
    let err = 0
    for (const [px, py] of points) {
      const x = (ex - px) / ex
      const y = (ey - py) / ey
      err += (Math.pow(x, n) + Math.pow(y, n) - 1) ** 2
    }
    if (err < bestErr) { bestErr = err; best = n }
  }
  return Math.round(best * 100) / 100
}

/* One corner from the side-edge tangent to the top-edge tangent, in a local frame
 * whose origin is the bounding-box corner. That order makes the assembled outline
 * clockwise in screen space, which the inset's normal sign depends on. */
function cornerArc(ex, ey, n, steps = 40) {
  const e = 2 / n
  const out = []
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * (Math.PI / 2)
    out.push([ex - ex * Math.pow(Math.cos(t), e), ey - ey * Math.pow(Math.sin(t), e)])
  }
  return out
}

function outline(w, h, ex, ey, n) {
  const c = cornerArc(ex, ey, n)
  const tl = c.map(([x, y]) => [x, y])
  const tr = [...c].reverse().map(([x, y]) => [w - x, y])
  const br = c.map(([x, y]) => [w - x, h - y])
  const bl = [...c].reverse().map(([x, y]) => [x, h - y])
  return [...tl, ...tr, ...br, ...bl]
}

/* Parallel curve: every point moved inward by d along the averaged edge normal, so an
 * inset outline keeps a uniform bezel width around the corners. Clockwise polygon in
 * screen space → interior is to the right of each edge → normal = (-dy, dx). */
function inset(points, d) {
  const N = points.length
  const normals = points.map((p, i) => {
    const q = points[(i + 1) % N]
    let dx = q[0] - p[0], dy = q[1] - p[1]
    const len = Math.hypot(dx, dy) || 1
    dx /= len; dy /= len
    return [-dy, dx]
  })
  return points.map((p, i) => {
    const a = normals[(i - 1 + N) % N], b = normals[i]
    let nx = a[0] + b[0], ny = a[1] + b[1]
    const len = Math.hypot(nx, ny) || 1
    nx /= len; ny /= len
    const cosHalf = Math.max(0.5, nx * b[0] + ny * b[1])
    return [p[0] + (nx * d) / cosHalf, p[1] + (ny * d) / cosHalf]
  })
}

/** @param {DeviceSpec} d */
export function frameGeometry(d) {
  const ex = d.corner.extent
  const ey = d.corner.extentY ?? d.corner.extent
  const n = fitExponent(ex, ey, d.corner.points)
  const housing = outline(d.w, d.h, ex, ey, n)
  const glass = inset(housing, d.glassInset)
  const active = inset(housing, d.activeInset)
  const chamfer = inset(housing, d.glassInset - 0.2)
  const midBand = inset(housing, 0.6)
  return {
    n,
    housing: pathOf(housing),
    glass: pathOf(glass),
    active: pathOf(active),
    chamfer: pathOf(chamfer),
    midBand: pathOf(midBand),
    /** The active area's bounding rect, mm. */
    activeRect: { x: d.activeInset, y: d.activeInset, w: d.w - 2 * d.activeInset, h: d.h - 2 * d.activeInset },
  }
}

/* The e-body notch hangs from the active area's top edge: convex bottom corners,
 * concave fillets where its sides meet the bezel, lifted a little above the edge so
 * no hairline of pixels shows between notch and bezel. */
function notchPath(cx, top, w, h, rB, rT) {
  const l = cx - w / 2, r = cx + w / 2, b = top + h, lift = 0.6
  return [
    `M${f(l - rT)} ${f(top - lift)}`, `L${f(l - rT)} ${f(top)}`,
    `A${f(rT)} ${f(rT)} 0 0 0 ${f(l)} ${f(top + rT)}`, `L${f(l)} ${f(b - rB)}`,
    `A${f(rB)} ${f(rB)} 0 0 0 ${f(l + rB)} ${f(b)}`, `L${f(r - rB)} ${f(b)}`,
    `A${f(rB)} ${f(rB)} 0 0 0 ${f(r)} ${f(b - rB)}`, `L${f(r)} ${f(top + rT)}`,
    `A${f(rT)} ${f(rT)} 0 0 0 ${f(r + rT)} ${f(top)}`, `L${f(r + rT)} ${f(top - lift)}`, 'Z',
  ].join('')
}

/* ------------------------------------------------------------------ rendering -- */

/* Rim palettes. `dark` matches a device in hand; `light` is kept for comparison. */
export const PALETTE = {
  light: {
    metal: ['#e4e4e6', '#cfcfd2', '#bcbcbf'],
    roll: '#8d8d92', midBand: '#b6b6ba', chamfer: '#fdfdfd', seam: '#55555a', outline: '#6f6f74', antenna: '#dedee0',
    button: ['#f0f0f1', '#d2d2d5', '#a9a9ad'], buttonStroke: '#8a8a8e', buttonBevel: '#6d6d71',
    fallOff: '#2c2c30', glassEdge: '#4a4a4f',
  },
  dark: {
    metal: ['#cdcdd0', '#adadb1', '#8f8f94'],
    roll: '#55555a', midBand: '#87878c', chamfer: '#e6e6e8', seam: '#2f2f34', outline: '#46464b', antenna: '#bdbdc1',
    button: ['#dcdcde', '#b4b4b8', '#7e7e83'], buttonStroke: '#5f5f64', buttonBevel: '#4a4a4f',
    fallOff: '#1e1e22', glassEdge: '#37373c',
  },
}

/* Antenna bands cross the rim 16.1 mm from each end, 1.5 mm tall (measured on the
 * shipped 17 Pro raster's rim; the sheets do not dimension them). */
const ANTENNA_FROM_END = 16.1
const ANTENNA_H = 1.5
const PAD = 0.7 // viewBox room for the buttons and the outline stroke

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

/**
 * The frame as an SVG string.
 *
 * @param {DeviceSpec} d
 * @param {object} [o]
 * @param {string} [o.src]            Capture to show in the active area (an <image>).
 * @param {'dark'|'light'} [o.metal]  Rim palette. Default dark.
 * @param {boolean} [o.blank]         No src: fill the screen with a neutral gradient and
 *                                    label it with the native capture size. Default true.
 * @param {boolean} [o.transparentScreen] Leave the active area empty (for bakes, and for
 *                                    a React wrapper that supplies the screen underneath).
 * @param {{cx:number,cy:number,w:number,h:number}} [o.window] Render only this mm window.
 * @param {string} [o.chromeClass]    Class on the two chrome groups (below and above the
 *                                    screen) so a page can fade the frame and keep the screen.
 * @param {string} [o.uid]            Id prefix for defs; defaults to the device id.
 * @param {number} [o.width]          Pixel width/height attributes (rasterisers use them).
 * @param {number} [o.height]
 * @param {string} [o.title]          Accessible title.
 * @param {string} [o.fontFamily]     For the blank label.
 */
export function frameSVG(d, o = {}) {
  const P = PALETTE[o.metal ?? 'dark']
  const g = frameGeometry(d)
  const uid = o.uid ?? d.id
  const ai = d.activeInset
  const blank = o.blank ?? true
  const chrome = o.chromeClass ? ` class="${esc(o.chromeClass)}"` : ''
  const win = o.window
  const viewBox = win
    ? `${f(win.cx - win.w / 2)} ${f(win.cy - win.h / 2)} ${f(win.w)} ${f(win.h)}`
    : `${f(-PAD)} ${f(-PAD)} ${f(d.w + 2 * PAD)} ${f(d.h + 2 * PAD)}`
  const size = o.width ? ` width="${o.width}" height="${o.height ?? Math.round((o.width * (d.h + 2 * PAD)) / (d.w + 2 * PAD))}"` : ''
  const island = d.island
  const lensCx = island ? d.w / 2 + island.w / 2 - island.h / 2 : d.w / 2 + 6
  const lensCy = island ? island.cy : ai + 3.1
  const proud = (b) => (b.out ?? d.buttonOut) > 0
  const outOf = (b) => b.out ?? d.buttonOut

  const parts = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox}"${size}${win ? ' preserveAspectRatio="none"' : ''} role="img"${o.title ? ` aria-label="${esc(o.title)}"` : ' aria-hidden="true"'}>`)
  if (o.title) parts.push(`<title>${esc(o.title)}</title>`)
  parts.push(`<defs>
<linearGradient id="${uid}-metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P.metal[0]}"/><stop offset="0.5" stop-color="${P.metal[1]}"/><stop offset="1" stop-color="${P.metal[2]}"/></linearGradient>
<linearGradient id="${uid}-btn-l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.button[0]}"/><stop offset="0.55" stop-color="${P.button[1]}"/><stop offset="1" stop-color="${P.button[2]}"/></linearGradient>
<linearGradient id="${uid}-btn-r" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="${P.button[0]}"/><stop offset="0.55" stop-color="${P.button[1]}"/><stop offset="1" stop-color="${P.button[2]}"/></linearGradient>
<linearGradient id="${uid}-blank" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f4f6"/><stop offset="1" stop-color="#e2e2e6"/></linearGradient>
<radialGradient id="${uid}-iris" cx="0.42" cy="0.4" r="0.6"><stop offset="0" stop-color="#6b58b8"/><stop offset="0.45" stop-color="#2f2460"/><stop offset="1" stop-color="#0a0a12"/></radialGradient>
<filter id="${uid}-blur-s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="0.12"/></filter>
<filter id="${uid}-blur-m" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="0.32"/></filter>
<filter id="${uid}-grain" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="2.2" numOctaves="2" seed="7"/><feColorMatrix type="matrix" values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0.16 0"/></filter>
<clipPath id="${uid}-housing"><path d="${g.housing}"/></clipPath>
<clipPath id="${uid}-glass"><path d="${g.glass}"/></clipPath>
<clipPath id="${uid}-screen"><path d="${g.active}"/></clipPath>
<clipPath id="${uid}-rim" clip-rule="evenodd"><path d="${g.housing}${g.active}" clip-rule="evenodd"/></clipPath>
<clipPath id="${uid}-notscreen"><path d="M-100 -100H${f(d.w + 100)}V${f(d.h + 100)}H-100Z${g.active}" clip-rule="evenodd"/></clipPath>
</defs>`)

  // ---- chrome below the screen
  parts.push(`<g${chrome}>`)
  for (const b of d.left.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(-out)}" y="${f(b.y - b.half)}" width="${f(out + 0.9)}" height="${f(2 * b.half)}" rx="0.14" fill="url(#${uid}-btn-l)" stroke="${P.buttonStroke}" stroke-width="0.07"><title>${esc(b.label)}</title></rect>`)
  }
  for (const b of d.right.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(d.w - 0.9)}" y="${f(b.y - b.half)}" width="${f(out + 0.9)}" height="${f(2 * b.half)}" rx="0.14" fill="url(#${uid}-btn-r)" stroke="${P.buttonStroke}" stroke-width="0.07"><title>${esc(b.label)}</title></rect>`)
  }
  parts.push(`<g filter="url(#${uid}-blur-s)" opacity="0.55">`)
  for (const b of d.left.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(-out + 0.05)}" y="${f(b.y - b.half + 0.05)}" width="${f(out + 0.8)}" height="${f(2 * b.half - 0.1)}" rx="0.12" fill="none" stroke="${P.buttonBevel}" stroke-width="0.18"/>`)
  }
  for (const b of d.right.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(d.w - 0.85)}" y="${f(b.y - b.half + 0.05)}" width="${f(out + 0.8)}" height="${f(2 * b.half - 0.1)}" rx="0.12" fill="none" stroke="${P.buttonBevel}" stroke-width="0.18"/>`)
  }
  parts.push('</g>')
  for (const b of d.left.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(-out + 0.09)}" y="${f(b.y - b.half + 0.14)}" width="0.12" height="${f(2 * b.half - 0.28)}" rx="0.04" fill="#fff" opacity="0.7"/>`)
  }
  for (const b of d.right.filter(proud)) {
    const out = outOf(b)
    parts.push(`<rect x="${f(d.w + out - 0.21)}" y="${f(b.y - b.half + 0.14)}" width="0.12" height="${f(2 * b.half - 0.28)}" rx="0.04" fill="#fff" opacity="0.7"/>`)
  }

  // Everything from here to the end of the below-screen chrome is clipped to
  // everything-but-the-active-area, so the screen window is transparent whatever is
  // drawn: the housing fill, the glass, the fall-off. The buttons above stay outside
  // this clip because they sit beyond the housing edge.
  parts.push(`<g clip-path="url(#${uid}-notscreen)">`)
  // Housing: metal, rolled edge, mid-band, grain, antenna bands, flush buttons, chamfer, seam.
  parts.push(`<path d="${g.housing}" fill="url(#${uid}-metal)"/>`)
  parts.push(`<g clip-path="url(#${uid}-housing)">`)
  parts.push(`<g filter="url(#${uid}-blur-s)"><path d="${g.housing}" fill="none" stroke="${P.roll}" stroke-width="0.7" opacity="0.6"/><path d="${g.midBand}" fill="none" stroke="${P.midBand}" stroke-width="0.45" opacity="0.75"/></g>`)
  // Grain is clipped to the rim ring (housing minus active area): the screen sits UNDER
  // the chrome, so nothing translucent may cover it.
  parts.push(`<rect x="0" y="0" width="${f(d.w)}" height="${f(d.h)}" filter="url(#${uid}-grain)" clip-path="url(#${uid}-rim)"/>`)
  for (const cy of [ANTENNA_FROM_END, d.h - ANTENNA_FROM_END]) {
    parts.push(`<rect x="-1" y="${f(cy - ANTENNA_H / 2)}" width="${f(d.glassInset + 1.5)}" height="${ANTENNA_H}" fill="${P.antenna}" opacity="0.42"/>`)
    parts.push(`<rect x="${f(d.w - d.glassInset - 0.5)}" y="${f(cy - ANTENNA_H / 2)}" width="${f(d.glassInset + 1.5)}" height="${ANTENNA_H}" fill="${P.antenna}" opacity="0.42"/>`)
  }
  for (const b of d.left.filter((b) => !proud(b))) {
    parts.push(`<rect x="-0.1" y="${f(b.y - b.half)}" width="${f(d.glassInset - 0.15)}" height="${f(2 * b.half)}" rx="0.1" fill="#000" opacity="0.08" stroke="${P.roll}" stroke-width="0.07"><title>${esc(b.label)}</title></rect>`)
  }
  for (const b of d.right.filter((b) => !proud(b))) {
    parts.push(`<rect x="${f(d.w - d.glassInset + 0.25)}" y="${f(b.y - b.half)}" width="${f(d.glassInset - 0.15)}" height="${f(2 * b.half)}" rx="0.1" fill="#000" opacity="0.08" stroke="${P.roll}" stroke-width="0.07"><title>${esc(b.label)}</title></rect>`)
  }
  parts.push(`<path d="${g.chamfer}" fill="none" stroke="${P.chamfer}" stroke-width="0.2" opacity="0.95"/>`)
  parts.push(`<path d="${g.glass}" fill="none" stroke="${P.seam}" stroke-width="0.12"/>`)
  parts.push('</g>')
  parts.push(`<path d="${g.housing}" fill="none" stroke="${P.outline}" stroke-width="0.12"/>`)

  // Cover glass with the active area cut out (even-odd), and the soft fall-off.
  parts.push(`<path d="${g.glass}${g.active}" fill="#000" fill-rule="evenodd"/>`)
  parts.push(`<g clip-path="url(#${uid}-glass)"><path d="${g.glass}" fill="none" stroke="${P.fallOff}" stroke-width="1.7" opacity="0.95" filter="url(#${uid}-blur-m)"/><path d="${g.glass}" fill="none" stroke="${P.glassEdge}" stroke-width="0.16"/></g>`)
  parts.push('</g>') // end not-screen clip
  parts.push('</g>')

  // ---- the screen
  if (!o.transparentScreen) {
    if (o.src) {
      parts.push(`<image xlink:href="${esc(o.src)}" href="${esc(o.src)}" x="${f(ai)}" y="${f(ai)}" width="${f(d.w - 2 * ai)}" height="${f(d.h - 2 * ai)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${uid}-screen)"/>`)
    } else if (blank) {
      parts.push(`<g clip-path="url(#${uid}-screen)"><rect x="${f(ai)}" y="${f(ai)}" width="${f(d.w - 2 * ai)}" height="${f(d.h - 2 * ai)}" fill="url(#${uid}-blank)"/><text x="${f(d.w / 2)}" y="${f(d.h / 2)}" text-anchor="middle" dominant-baseline="middle" font-size="3.4" font-weight="500" fill="#8a8a90" style="font-family:${esc(o.fontFamily ?? 'inherit')};letter-spacing:-0.02em">${d.screenshot.w} × ${d.screenshot.h}</text></g>`)
    }
  }

  // ---- chrome above the screen: island or notch, and the camera
  parts.push(`<g${chrome}>`)
  if (island) {
    parts.push(`<rect x="${f(d.w / 2 - island.w / 2)}" y="${f(island.cy - island.h / 2)}" width="${f(island.w)}" height="${f(island.h)}" rx="${f(island.h / 2)}" fill="#000"/>`)
    parts.push(`<rect x="${f(d.w / 2 - island.w / 2 + 0.55)}" y="${f(island.cy - island.h / 2 + 0.55)}" width="${f(island.w - island.h - 1.1)}" height="${f(island.h - 1.1)}" rx="${f((island.h - 1.1) / 2)}" fill="#0c0c0d"/>`)
  }
  if (d.notch) {
    parts.push(`<path d="${notchPath(d.w / 2, ai, d.notch.w, d.notch.h, d.notch.rBottom, d.notch.rTop)}" fill="#000"/>`)
    parts.push(`<rect x="${f(d.w / 2 - 3.2)}" y="${f(ai + 0.55)}" width="6.4" height="0.7" rx="0.35" fill="#1c1c1e"/>`)
  }
  parts.push(`<circle cx="${f(lensCx)}" cy="${f(lensCy)}" r="2" fill="#040405"/><circle cx="${f(lensCx)}" cy="${f(lensCy)}" r="1.3" fill="#0a0a0f" stroke="#1e1e27" stroke-width="0.1"/><circle cx="${f(lensCx)}" cy="${f(lensCy)}" r="0.8" fill="url(#${uid}-iris)"/><circle cx="${f(lensCx - 0.26)}" cy="${f(lensCy - 0.28)}" r="0.17" fill="#fff" opacity="0.8"/>`)
  parts.push('</g>')
  parts.push('</svg>')
  return parts.join('\n')
}

/** A white active-area mask on transparent, same coordinate space as frameSVG. */
export function maskSVG(d, o = {}) {
  const g = frameGeometry(d)
  const viewBox = o.viewBox ?? `${f(-PAD)} ${f(-PAD)} ${f(d.w + 2 * PAD)} ${f(d.h + 2 * PAD)}`
  const size = o.width ? ` width="${o.width}" height="${o.height}"` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${size}><path d="${g.active}" fill="#fff"/></svg>`
}

/**
 * Bake layout: pixel geometry that puts the capture on the pixel grid unscaled. The
 * scale is chosen so the active area's width in pixels equals the capture's width, and
 * the viewBox is nudged so the active area's top-left lands on whole pixels.
 */
export function bakeLayout(d, capture) {
  const g = frameGeometry(d)
  // Scale from the tighter axis, so the active area never exceeds the capture and the
  // capture is placed UNSCALED: a capture a pixel or two off its native size loses
  // that pixel to an integer crop, never to resampling.
  const ppm = Math.min(capture.w / g.activeRect.w, capture.h / g.activeRect.h)
  const aw = Math.round(g.activeRect.w * ppm)
  const ah = Math.round(g.activeRect.h * ppm)
  // Even canvas dimensions: H.264 (yuv420p) refuses odd sizes, and a still gaining a
  // pixel of transparent padding costs nothing.
  const even = (v) => 2 * Math.ceil(v / 2)
  const W = even((d.w + 2 * PAD) * ppm)
  const H = even((d.h + 2 * PAD) * ppm)
  const ax = Math.round((g.activeRect.x + PAD) * ppm)
  const ay = Math.round((g.activeRect.y + PAD) * ppm)
  // viewBox origin such that mm (activeRect.x, activeRect.y) → px (ax, ay) exactly.
  const minX = g.activeRect.x - ax / ppm
  const minY = g.activeRect.y - ay / ppm
  const viewBox = `${f(minX)} ${f(minY)} ${f(W / ppm)} ${f(H / ppm)}`
  // Integer crop of the capture, centred.
  const crop = { left: Math.floor((capture.w - aw) / 2), top: Math.floor((capture.h - ah) / 2), width: aw, height: ah }
  return { ppm, W, H, viewBox, active: { x: ax, y: ay, w: aw, h: ah }, crop }
}
