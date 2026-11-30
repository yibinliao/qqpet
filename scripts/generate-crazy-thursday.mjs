#!/usr/bin/env node
/**
 * Deterministic generator for the KFC Crazy Thursday ("疯狂星期四") adult action clips:
 *   - resources/pet/Action/derived/GG-crazy-thursday.swf
 *   - resources/pet/Action/derived/MM-crazy-thursday.swf
 *
 * Architecture:
 * - Imports the authentic Frame-0 vector character rig parts (feet, body/belly, wings,
 *   neck/scarf, MM hair bow, head, neutral eyes, closed beak) verbatim from the upstream
 *   `GG/Adult/peaceful/Speak.swf` and `MM/Adult/peaceful/Speak.swf` SWFs so proportions,
 *   1.00px #000000 outlines, and GG/MM palettes stay 100% faithful to the original art.
 * - Authors bespoke cel-shaded Flash vector `DefineShape3` / `DefineSprite` props & expressions
 *   in the exact same 140x140 / 12 fps / 1.00px #000000 Flash vector style:
 *     * Sly anticipation squint eyes & starry greedy eyes (+ rosy blush, MM eyelashes)
 *     * Open shouting beak & mid-chatter beak
 *     * Classic KFC red-and-white striped chicken bucket with crispy chicken & emblem
 *     * Chunky crispy golden fried chicken drumstick with double-knuckle bone tip
 *     * High-readability chunky vector "V50" placard sign engineered for 1x readability
 *     * Comic golden sparkles & radial pop ticks
 * - Animates a 48-frame (4.00 s @ 12 fps) 3-act Beat Sheet:
 *     Act 1 (F0-F11):  Anticipation (exact Stand F0 -> sly squint -> squash -> launch & bucket slam)
 *     Act 2 (F12-F37): Peak & Hold (elastic overshoot -> primary read hold -> crazy wiggle -> second hold)
 *     Act 3 (F38-F47): Recovery (props tuck -> settle squash -> exact Stand F0 idle lock)
 * - Outputs uncompressed FWS (SWF 9) for byte-identical deterministic builds across Node/zlib.
 *
 * Usage:
 *   node scripts/generate-crazy-thursday.mjs [--source-dir <dir>]
 *   node scripts/generate-crazy-thursday.mjs --check [--source-dir <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RESOURCES = join(ROOT, 'resources')

export const STAGE_W = 140
export const STAGE_H = 140
export const FPS = 12
export const TOTAL_FRAMES = 48

export const SOURCES = {
  GG: 'pet/Action/GG/Adult/peaceful/Speak.swf',
  MM: 'pet/Action/MM/Adult/peaceful/Speak.swf',
}

export const OUTPUTS = {
  GG: 'pet/Action/derived/GG-crazy-thursday.swf',
  MM: 'pet/Action/derived/MM-crazy-thursday.swf',
}

// ---------------------------------------------------------------------------
// 1. SWF Binary Reader (for extracting authentic Frame-0 character rig tags)
// ---------------------------------------------------------------------------

function readBits(buf, bit, count, signed = false) {
  let val = 0
  for (let i = 0; i < count; i++) {
    const idx = bit + i
    const byte = buf[idx >> 3]
    if (byte === undefined) throw new Error('SWF bit stream out of bounds')
    val = (val << 1) | ((byte >> (7 - (idx & 7))) & 1)
  }
  if (signed && count > 0 && (val & (1 << (count - 1)))) {
    val -= 1 << count
  }
  return val
}

function parseRect(buf, startByte) {
  let bit = startByte * 8
  const nBits = readBits(buf, bit, 5)
  bit += 5
  const xmin = readBits(buf, bit, nBits, true); bit += nBits
  const xmax = readBits(buf, bit, nBits, true); bit += nBits
  const ymin = readBits(buf, bit, nBits, true); bit += nBits
  const ymax = readBits(buf, bit, nBits, true); bit += nBits
  return { xmin, xmax, ymin, ymax, endByte: Math.ceil(bit / 8) }
}

function decompressSwf(bytes, label) {
  if (bytes.length < 8) throw new Error(`${label}: not a SWF (${bytes.length} bytes)`)
  const sig = bytes.subarray(0, 3).toString('latin1')
  if (sig === 'ver' && bytes.subarray(0, 32).toString('utf8').startsWith('version https://git-lfs')) {
    throw new Error(`${label}: Git LFS pointer file detected; run "git lfs pull" or pass --source-dir`)
  }
  const version = bytes[3]
  const fileLength = bytes.readUInt32LE(4)
  let body
  if (sig === 'FWS') body = bytes.subarray(8)
  else if (sig === 'CWS') body = inflateSync(bytes.subarray(8))
  else throw new Error(`${label}: unsupported SWF signature ${JSON.stringify(sig)}`)
  if (body.length + 8 !== fileLength) {
    throw new Error(`${label}: truncated SWF (header=${fileLength}, actual=${body.length + 8})`)
  }
  return { version, body }
}

const DEF_TAGS = new Set([2, 22, 32, 83, 39])

/**
 * Extracts all raw definition tags (DefineShape* + DefineSprite) preceding the first ShowFrame.
 * Returns raw tag buffers ready to embed directly into our derived SWF.
 */
function extractPreFrame0Definitions(swfBytes, label) {
  const { body } = decompressSwf(swfBytes, label)
  const stage = parseRect(body, 0)
  const w = (stage.xmax - stage.xmin) / 20
  const h = (stage.ymax - stage.ymin) / 20
  if (w !== STAGE_W || h !== STAGE_H) {
    throw new Error(`${label}: unexpected stage ${w}x${h}, expected ${STAGE_W}x${STAGE_H}`)
  }
  let p = stage.endByte + 4
  const defTags = []
  let maxId = 0
  while (p + 2 <= body.length) {
    const tagStart = p
    const header = body.readUInt16LE(p)
    p += 2
    const code = header >> 6
    let len = header & 0x3f
    if (len === 0x3f) {
      len = body.readUInt32LE(p)
      p += 4
    }
    const tagEnd = p + len
    if (tagEnd > body.length) throw new Error(`${label}: truncated tag ${code}`)
    if (DEF_TAGS.has(code)) {
      const id = body.readUInt16LE(p)
      if (id > maxId) maxId = id
      defTags.push(Buffer.from(body.subarray(tagStart, tagEnd)))
    }
    p = tagEnd
    if (code === 1 || code === 0) break
  }
  if (defTags.length < 10) {
    throw new Error(`${label}: expected at least 10 Frame-0 character definitions, got ${defTags.length}`)
  }
  return { defTags, maxId }
}

// ---------------------------------------------------------------------------
// 2. SWF Binary Writer (BitWriter, RECT, MATRIX, DefineShape3, DefineSprite)
// ---------------------------------------------------------------------------

class BitWriter {
  constructor() {
    this.bytes = []
    this.cur = 0
    this.bitsUsed = 0
  }
  writeUB(val, nBits) {
    if (nBits === 0) return
    for (let i = nBits - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | ((val >>> i) & 1)
      this.bitsUsed++
      if (this.bitsUsed === 8) {
        this.bytes.push(this.cur)
        this.cur = 0
        this.bitsUsed = 0
      }
    }
  }
  writeSB(val, nBits) {
    if (nBits === 0) return
    const mask = (1 << nBits) - 1
    this.writeUB(val & mask, nBits)
  }
  align() {
    if (this.bitsUsed > 0) {
      this.bytes.push(this.cur << (8 - this.bitsUsed))
      this.cur = 0
      this.bitsUsed = 0
    }
  }
  toBuffer() {
    this.align()
    return Buffer.from(this.bytes)
  }
}

function signedBitsNeeded(...vals) {
  let maxBits = 0
  for (const v of vals) {
    const iv = Math.round(v)
    let bits
    if (iv === 0) bits = 1
    else if (iv > 0) bits = Math.floor(Math.log2(iv)) + 2
    else bits = Math.floor(Math.log2(-iv - 1 === 0 ? 1 : -iv - 1)) + 2
    // Verify exact range fit
    while (bits < 31 && (iv < -(1 << (bits - 1)) || iv >= (1 << (bits - 1)))) bits++
    if (bits > maxBits) maxBits = bits
  }
  return maxBits
}

function unsignedBitsNeeded(maxVal) {
  if (maxVal <= 0) return 0
  return Math.floor(Math.log2(maxVal)) + 1
}

function encodeRect(xmin, xmax, ymin, ymax) {
  const bw = new BitWriter()
  const vals = [Math.round(xmin), Math.round(xmax), Math.round(ymin), Math.round(ymax)]
  const nBits = Math.max(1, signedBitsNeeded(...vals))
  bw.writeUB(nBits, 5)
  for (const v of vals) bw.writeSB(v, nBits)
  return bw.toBuffer()
}

/**
 * 2D Affine Matrix:
 *   x' = a * x + c * y + tx
 *   y' = b * x + d * y + ty
 * In SWF MATRIX spec:
 *   ScaleX = a, ScaleY = d, RotateSkew0 = b, RotateSkew1 = c
 */
function encodeMatrix({ a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0 } = {}) {
  const bw = new BitWriter()
  const hasScale = Math.abs(a - 1) > 1e-5 || Math.abs(d - 1) > 1e-5
  const hasRotate = Math.abs(b) > 1e-5 || Math.abs(c) > 1e-5
  if (hasScale) {
    const sx = Math.round(a * 65536)
    const sy = Math.round(d * 65536)
    const n = Math.max(2, signedBitsNeeded(sx, sy))
    bw.writeUB(1, 1)
    bw.writeUB(n, 5)
    bw.writeSB(sx, n)
    bw.writeSB(sy, n)
  } else {
    bw.writeUB(0, 1)
  }
  if (hasRotate) {
    const r0 = Math.round(b * 65536)
    const r1 = Math.round(c * 65536)
    const n = Math.max(2, signedBitsNeeded(r0, r1))
    bw.writeUB(1, 1)
    bw.writeUB(n, 5)
    bw.writeSB(r0, n)
    bw.writeSB(r1, n)
  } else {
    bw.writeUB(0, 1)
  }
  const itx = Math.round(tx * 20)
  const ity = Math.round(ty * 20)
  if (itx === 0 && ity === 0) {
    bw.writeUB(0, 5)
  } else {
    const n = Math.max(2, signedBitsNeeded(itx, ity))
    bw.writeUB(n, 5)
    bw.writeSB(itx, n)
    bw.writeSB(ity, n)
  }
  return bw.toBuffer()
}

function matMul(m1, m2) {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  }
}

function matTranslate(tx, ty) {
  return { a: 1, b: 0, c: 0, d: 1, tx, ty }
}

function matScale(sx, sy) {
  return { a: sx, b: 0, c: 0, d: sy, tx: 0, ty: 0 }
}

function matRotate(deg) {
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return { a: cos, b: sin, c: -sin, d: cos, tx: 0, ty: 0 }
}

function matAround(px, py, { tx = 0, ty = 0, rot = 0, sx = 1, sy = 1 } = {}) {
  let m = matTranslate(px + tx, py + ty)
  if (rot) m = matMul(m, matRotate(rot))
  if (sx !== 1 || sy !== 1) m = matMul(m, matScale(sx, sy))
  return matMul(m, matTranslate(-px, -py))
}

function makeTag(code, payload = Buffer.alloc(0)) {
  const len = payload.length
  if (len < 0x3f) {
    const hdr = Buffer.alloc(2)
    hdr.writeUInt16LE((code << 6) | len, 0)
    return Buffer.concat([hdr, payload])
  }
  const hdr = Buffer.alloc(6)
  hdr.writeUInt16LE((code << 6) | 0x3f, 0)
  hdr.writeUInt32LE(len, 2)
  return Buffer.concat([hdr, payload])
}

function tagPlaceObject2({ depth, charId = null, matrix = null, move = false }) {
  let flags = 0
  if (move) flags |= 0x01
  if (charId !== null) flags |= 0x02
  if (matrix !== null) flags |= 0x04
  const parts = [Buffer.from([flags, depth & 0xff, (depth >> 8) & 0xff])]
  if (charId !== null) {
    const b = Buffer.alloc(2)
    b.writeUInt16LE(charId, 0)
    parts.push(b)
  }
  if (matrix !== null) parts.push(encodeMatrix(matrix))
  return makeTag(26, Buffer.concat(parts))
}

function tagRemoveObject2(depth) {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(depth, 0)
  return makeTag(28, b)
}

function hexToRgba(hex, alpha = 255) {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
    alpha,
  ]
}

/**
 * Builds a single-contour or multi-contour DefineShape3 (tag 32).
 * Each path is an array of commands in pixel coordinates:
 *   { op: 'M', x, y }
 *   { op: 'L', x, y }
 *   { op: 'Q', cx, cy, x, y }
 * Closed paths should wind clockwise in screen coords (+Y down) so interior is on the right (fillStyle1).
 */
function buildDefineShape3(charId, { fill = null, stroke = null, paths }) {
  const fills = fill ? [fill] : []
  const lines = stroke ? [stroke] : []

  // Convert all coordinates to integer twips and compute bounds
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity
  const twip = (v) => Math.round(v * 20)
  const track = (x, y) => {
    if (x < xmin) xmin = x
    if (x > xmax) xmax = x
    if (y < ymin) ymin = y
    if (y > ymax) ymax = y
  }

  const encodedPaths = paths.map((cmds) =>
    cmds.map((c) => {
      if (c.op === 'M' || c.op === 'L') {
        const x = twip(c.x), y = twip(c.y)
        track(x, y)
        return { op: c.op, x, y }
      }
      if (c.op === 'Q') {
        const cx = twip(c.cx), cy = twip(c.cy), x = twip(c.x), y = twip(c.y)
        track(cx, cy)
        track(x, y)
        return { op: 'Q', cx, cy, x, y }
      }
      throw new Error(`unknown path op: ${c.op}`)
    }),
  )
  const pad = stroke ? Math.ceil(stroke.width * 10) : 0
  const boundsBuf = encodeRect(xmin - pad, xmax + pad, ymin - pad, ymax + pad)

  // FillStyleArray (RGBA for DefineShape3)
  const fillBufs = [Buffer.from([fills.length])]
  for (const f of fills) {
    const [r, g, b, a] = Array.isArray(f) ? f : hexToRgba(f.color, f.alpha ?? 255)
    fillBufs.push(Buffer.from([0x00, r, g, b, a]))
  }

  // LineStyleArray (RGBA for DefineShape3)
  const lineBufs = [Buffer.from([lines.length])]
  for (const l of lines) {
    const [r, g, b, a] = hexToRgba(l.color, l.alpha ?? 255)
    const lb = Buffer.alloc(6)
    lb.writeUInt16LE(Math.round(l.width * 20), 0)
    lb[2] = r; lb[3] = g; lb[4] = b; lb[5] = a
    lineBufs.push(lb)
  }

  const numFillBits = Math.max(1, unsignedBitsNeeded(fills.length))
  const numLineBits = Math.max(1, unsignedBitsNeeded(lines.length))
  const bw = new BitWriter()
  bw.writeUB(numFillBits, 4)
  bw.writeUB(numLineBits, 4)

  let curX = 0, curY = 0
  let styleEmitted = false

  for (const cmds of encodedPaths) {
    for (const c of cmds) {
      if (c.op === 'M') {
        const setFill = !styleEmitted && fills.length > 0
        const setLine = !styleEmitted && lines.length > 0
        bw.writeUB(0, 1) // StyleChangeRecord
        bw.writeUB(0, 1) // StateNewStyles
        bw.writeUB(setLine ? 1 : 0, 1)
        bw.writeUB(setFill ? 1 : 0, 1) // StateFillStyle1 (right side of CW path)
        bw.writeUB(0, 1) // StateFillStyle0
        bw.writeUB(1, 1) // StateMoveTo
        const mb = Math.max(1, signedBitsNeeded(c.x, c.y))
        bw.writeUB(mb, 5)
        bw.writeSB(c.x, mb)
        bw.writeSB(c.y, mb)
        if (setFill) bw.writeUB(1, numFillBits)
        if (setLine) bw.writeUB(1, numLineBits)
        styleEmitted = true
        curX = c.x
        curY = c.y
      } else if (c.op === 'L') {
        const dx = c.x - curX
        const dy = c.y - curY
        if (dx === 0 && dy === 0) continue
        const n = Math.max(2, signedBitsNeeded(dx, dy))
        bw.writeUB(1, 1) // Edge
        bw.writeUB(1, 1) // Straight
        bw.writeUB(n - 2, 4)
        bw.writeUB(1, 1) // GeneralLineFlag
        bw.writeSB(dx, n)
        bw.writeSB(dy, n)
        curX = c.x
        curY = c.y
      } else if (c.op === 'Q') {
        const cdx = c.cx - curX
        const cdy = c.cy - curY
        const adx = c.x - c.cx
        const ady = c.y - c.cy
        if (cdx === 0 && cdy === 0 && adx === 0 && ady === 0) continue
        const n = Math.max(2, signedBitsNeeded(cdx, cdy, adx, ady))
        bw.writeUB(1, 1) // Edge
        bw.writeUB(0, 1) // Curved
        bw.writeUB(n - 2, 4)
        bw.writeSB(cdx, n)
        bw.writeSB(cdy, n)
        bw.writeSB(adx, n)
        bw.writeSB(ady, n)
        curX = c.x
        curY = c.y
      }
    }
  }
  // EndShapeRecord (6 zero bits)
  bw.writeUB(0, 6)

  const idBuf = Buffer.alloc(2)
  idBuf.writeUInt16LE(charId, 0)
  return makeTag(32, Buffer.concat([idBuf, boundsBuf, ...fillBufs, ...lineBufs, bw.toBuffer()]))
}

function buildDefineSprite(spriteId, childPlacements) {
  const hdr = Buffer.alloc(4)
  hdr.writeUInt16LE(spriteId, 0)
  hdr.writeUInt16LE(1, 2) // 1 frame static symbol
  const inner = childPlacements.map((p, idx) =>
    tagPlaceObject2({ depth: idx + 1, charId: p.charId, matrix: p.matrix ?? null }),
  )
  inner.push(makeTag(1)) // ShowFrame
  inner.push(makeTag(0)) // End
  return makeTag(39, Buffer.concat([hdr, ...inner]))
}

// ---------------------------------------------------------------------------
// 3. Vector Geometry Primitives (guaranteed clockwise winding for clean fills)
// ---------------------------------------------------------------------------

function polyPath(pts, close = true) {
  // Ensure CW winding in screen space (+Y down => signed area > 0) for closed fills
  let list = pts
  if (close && pts.length >= 3) {
    let area = 0
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i]
      const [x2, y2] = pts[(i + 1) % pts.length]
      area += x1 * y2 - x2 * y1
    }
    if (area < 0) list = [...pts].reverse()
  }
  const cmds = [{ op: 'M', x: list[0][0], y: list[0][1] }]
  for (let i = 1; i < list.length; i++) cmds.push({ op: 'L', x: list[i][0], y: list[i][1] })
  if (close) cmds.push({ op: 'L', x: list[0][0], y: list[0][1] })
  return cmds
}

function ellipsePath(cx, cy, rx, ry, segments = 16) {
  // Smooth quadratic Bezier approximation of an ellipse (clockwise in +Y down)
  const cmds = []
  const step = (Math.PI * 2) / segments
  const sec = 1 / Math.cos(step / 2)
  cmds.push({ op: 'M', x: cx + rx, y: cy })
  for (let i = 0; i < segments; i++) {
    const aMid = (i + 0.5) * step
    const aEnd = (i + 1) * step
    cmds.push({
      op: 'Q',
      cx: cx + Math.cos(aMid) * rx * sec,
      cy: cy + Math.sin(aMid) * ry * sec,
      x: cx + Math.cos(aEnd) * rx,
      y: cy + Math.sin(aEnd) * ry,
    })
  }
  return cmds
}

function roundRectPath(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  return [
    { op: 'M', x: x + rr, y },
    { op: 'L', x: x + w - rr, y },
    { op: 'Q', cx: x + w, cy: y, x: x + w, y: y + rr },
    { op: 'L', x: x + w, y: y + h - rr },
    { op: 'Q', cx: x + w, cy: y + h, x: x + w - rr, y: y + h },
    { op: 'L', x: x + rr, y: y + h },
    { op: 'Q', cx: x, cy: y + h, x, y: y + h - rr },
    { op: 'L', x, y: y + rr },
    { op: 'Q', cx: x, cy: y, x: x + rr, y },
  ]
}

function star4Path(cx, cy, rOuter, rInner) {
  const pts = []
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2
    const r = i % 2 === 0 ? rOuter : rInner
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  return polyPath(pts, true)
}

function strokeLinePath(x1, y1, x2, y2) {
  return [{ op: 'M', x: x1, y: y1 }, { op: 'L', x: x2, y: y2 }]
}

// ---------------------------------------------------------------------------
// 4. Custom Vector Art Library (Props & Crazy Thursday Expressions)
//    Palette strictly aligned with QQ Pet (#000000 1.0px outline, #FF9538/#D76F31,
//    #FFFFFF/#CBCBCB, #9A2121/#FF3C2D) + iconic KFC Crimson (#D61C1C/#A81111)
// ---------------------------------------------------------------------------

function buildCustomAssets(sex) {
  let nextId = 100
  const tags = []
  const addShape = (spec) => {
    const id = nextId++
    tags.push(buildDefineShape3(id, spec))
    return id
  }
  const addSprite = (layers) => {
    const id = nextId++
    tags.push(buildDefineSprite(id, layers))
    return id
  }

  const OUTLINE = { width: 1.0, color: '#000000' }
  const THIN_OUTLINE = { width: 0.75, color: '#000000' }

  // ---- A. Open Shouting Beak (matches happy/Stand.swf joyful shouting mouth) ----
  const beakOpen = addSprite([
    // Lower dark mouth cavity
    {
      charId: addShape({
        fill: { color: '#9A2121' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -10.5, y: -1.5 },
          { op: 'Q', cx: 0, cy: -5.0, x: 10.5, y: -1.5 },
          { op: 'Q', cx: 7.5, cy: 11.0, x: 0, y: 11.5 },
          { op: 'Q', cx: -7.5, cy: 11.0, x: -10.5, y: -1.5 },
        ]],
      }),
    },
    // Tongue inside
    {
      charId: addShape({
        fill: { color: '#FF3C2D' },
        stroke: { width: 0.6, color: '#5E1515' },
        paths: [[
          { op: 'M', x: -5.8, y: 4.5 },
          { op: 'Q', cx: 0, cy: 1.2, x: 5.8, y: 4.5 },
          { op: 'Q', cx: 3.5, cy: 10.2, x: 0, y: 10.5 },
          { op: 'Q', cx: -3.5, cy: 10.2, x: -5.8, y: 4.5 },
        ]],
      }),
    },
    // Upper beak orange arch (lifted happily)
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -12.5, y: -0.5 },
          { op: 'Q', cx: -6.5, cy: -7.2, x: 0, y: -7.5 },
          { op: 'Q', cx: 6.5, cy: -7.2, x: 12.5, y: -0.5 },
          { op: 'Q', cx: 5.5, cy: -3.0, x: 0, y: -3.0 },
          { op: 'Q', cx: -5.5, cy: -3.0, x: -12.5, y: -0.5 },
        ]],
      }),
    },
    // Upper beak warm underside highlight
    {
      charId: addShape({
        fill: { color: '#D76F31' },
        paths: [[
          { op: 'M', x: -10.2, y: -1.3 },
          { op: 'Q', cx: 0, cy: -4.2, x: 10.2, y: -1.3 },
          { op: 'Q', cx: 0, cy: -2.6, x: -10.2, y: -1.3 },
        ]],
      }),
    },
  ])

  // ---- B. Mid-Chatter Beak (alternates with beakOpen during Crazy Wiggle!) ----
  const beakMid = addSprite([
    {
      charId: addShape({
        fill: { color: '#9A2121' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -9.0, y: -0.5 },
          { op: 'Q', cx: 0, cy: -3.2, x: 9.0, y: -0.5 },
          { op: 'Q', cx: 6.0, cy: 6.2, x: 0, y: 6.6 },
          { op: 'Q', cx: -6.0, cy: 6.2, x: -9.0, y: -0.5 },
        ]],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#FF3C2D' },
        paths: [ellipsePath(0, 3.6, 4.0, 2.1, 10)],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -12.2, y: 0.2 },
          { op: 'Q', cx: -6.0, cy: -6.2, x: 0, y: -6.5 },
          { op: 'Q', cx: 6.0, cy: -6.2, x: 12.2, y: 0.2 },
          { op: 'Q', cx: 5.5, cy: -1.8, x: 0, y: -1.8 },
          { op: 'Q', cx: -5.5, cy: -1.8, x: -12.2, y: 0.2 },
        ]],
      }),
    },
  ])

  // ---- C. Starry Greedy Eyes (Peak & Wiggle! Includes MM eyelashes when sex === 'MM') ----
  const starryLayers = [
    // Left & right sclera ovals matching exact Speak.swf eye box (-12..12, -8..8)
    { charId: addShape({ fill: { color: '#FFFFFF' }, stroke: OUTLINE, paths: [ellipsePath(-5.8, -0.4, 5.7, 7.6, 14)] }) },
    { charId: addShape({ fill: { color: '#FFFFFF' }, stroke: OUTLINE, paths: [ellipsePath(5.8, -0.4, 5.7, 7.6, 14)] }) },
    // Excited dark pupils
    { charId: addShape({ fill: { color: '#000000' }, paths: [ellipsePath(-4.8, 0.2, 3.8, 5.2, 12)] }) },
    { charId: addShape({ fill: { color: '#000000' }, paths: [ellipsePath(4.8, 0.2, 3.8, 5.2, 12)] }) },
    // Golden 4-point star highlights inside pupils (greedy Crazy Thursday sparkle!)
    { charId: addShape({ fill: { color: '#FFD83B' }, paths: [star4Path(-4.8, -0.6, 3.5, 1.15)] }) },
    { charId: addShape({ fill: { color: '#FFD83B' }, paths: [star4Path(4.8, -0.6, 3.5, 1.15)] }) },
    // Crisp white specular dots
    { charId: addShape({ fill: { color: '#FFFFFF' }, paths: [ellipsePath(-3.5, 2.3, 1.0, 1.0, 8)] }) },
    { charId: addShape({ fill: { color: '#FFFFFF' }, paths: [ellipsePath(6.1, 2.3, 1.0, 1.0, 8)] }) },
    // Excited rosy cheek blushes
    { charId: addShape({ fill: { color: '#FF7A7A', alpha: 190 }, paths: [ellipsePath(-14.5, 6.2, 3.4, 2.0, 10)] }) },
    { charId: addShape({ fill: { color: '#FF7A7A', alpha: 190 }, paths: [ellipsePath(14.5, 6.2, 3.4, 2.0, 10)] }) },
  ]
  if (sex === 'MM') {
    starryLayers.push({
      charId: addShape({
        stroke: { width: 1.15, color: '#000000' },
        paths: [
          [{ op: 'M', x: -10.8, y: -4.2 }, { op: 'Q', cx: -13.2, cy: -5.5, x: -14.8, y: -7.2 }],
          [{ op: 'M', x: -11.4, y: -1.5 }, { op: 'Q', cx: -13.6, cy: -2.0, x: -15.4, y: -3.2 }],
          [{ op: 'M', x: 10.8, y: -4.2 }, { op: 'Q', cx: 13.2, cy: -5.5, x: 14.8, y: -7.2 }],
          [{ op: 'M', x: 11.4, y: -1.5 }, { op: 'Q', cx: 13.6, cy: -2.0, x: 15.4, y: -3.2 }],
        ],
      }),
    })
  }
  const eyesStarry = addSprite(starryLayers)

  // ---- D. Sly Anticipation Squint Eyes (F2-F7 mischievous "wait for it..." look) ----
  const squintLayers = [
    { charId: addShape({ fill: { color: '#FFFFFF' }, stroke: OUTLINE, paths: [ellipsePath(-5.8, 0.5, 5.5, 5.2, 12)] }) },
    { charId: addShape({ fill: { color: '#FFFFFF' }, stroke: OUTLINE, paths: [ellipsePath(5.8, 0.5, 5.5, 5.2, 12)] }) },
    // Sly half-lidded pupils looking slightly up-right
    { charId: addShape({ fill: { color: '#000000' }, paths: [ellipsePath(-4.4, 1.5, 2.8, 3.2, 10)] }) },
    { charId: addShape({ fill: { color: '#000000' }, paths: [ellipsePath(6.8, 1.5, 2.8, 3.2, 10)] }) },
    { charId: addShape({ fill: { color: '#FFFFFF' }, paths: [ellipsePath(-3.7, 0.6, 0.9, 0.9, 8)] }) },
    { charId: addShape({ fill: { color: '#FFFFFF' }, paths: [ellipsePath(7.5, 0.6, 0.9, 0.9, 8)] }) },
    // Heavy black upper eyelids (plotting anticipation!)
    {
      charId: addShape({
        fill: { color: '#000000' },
        paths: [
          polyPath([[-12.2, -5.8], [0.2, -5.8], [0.2, -0.4], [-12.2, -1.6]]),
          polyPath([[-0.2, -5.8], [12.2, -5.8], [12.2, -1.6], [-0.2, -0.4]]),
        ],
      }),
    },
  ]
  if (sex === 'MM') {
    squintLayers.push({
      charId: addShape({
        stroke: { width: 1.1, color: '#000000' },
        paths: [
          strokeLinePath(-11.2, -1.4, -14.8, -3.2),
          strokeLinePath(11.2, -1.4, 14.8, -3.2),
        ],
      }),
    })
  }
  const eyesSquint = addSprite(squintLayers)

  // ---- E. Classic KFC Red-and-White Striped Chicken Bucket (pivot at bottom-center 0,0) ----
  // Dimensions: x in [-16..+16], y in [-45..0]. Every stroke & shadow stays strictly at local y <= 0.0
  // so placing at stage y = 127.5 aligns flush with the penguin's 127.5 foot baseline!
  const kfcBucket = addSprite([
    // 1. Subtle ground contact shadow (strictly y <= -0.3)
    { charId: addShape({ fill: { color: '#000000', alpha: 46 }, paths: [ellipsePath(0, -2.1, 13.0, 1.8, 14)] }) },
    // 2. Back fried chicken mound peeking out of bucket rim
    {
      charId: addShape({
        fill: { color: '#D76F31' },
        stroke: OUTLINE,
        paths: [ellipsePath(-6.5, -39.0, 6.2, 5.2, 12)],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        stroke: OUTLINE,
        paths: [ellipsePath(5.5, -39.7, 6.8, 5.6, 12)],
      }),
    },
    // Little drumstick bone peeking out right-top of the bucket!
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        stroke: THIN_OUTLINE,
        paths: [
          polyPath([[9.0, -42.0], [14.0, -45.6], [15.3, -43.7], [10.2, -40.0]]),
          ellipsePath(14.8, -45.6, 1.9, 1.9, 8),
          ellipsePath(15.7, -43.8, 1.9, 1.9, 8),
        ],
      }),
    },
    // Center big crispy piece
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        stroke: OUTLINE,
        paths: [ellipsePath(-0.5, -41.3, 6.8, 5.6, 12)],
      }),
    },
    // Crisp golden highlight flecks on chicken pieces
    {
      charId: addShape({
        fill: { color: '#FFD06B' },
        paths: [
          ellipsePath(-2.2, -43.0, 2.6, 1.5, 8),
          ellipsePath(6.2, -41.3, 2.4, 1.4, 8),
        ],
      }),
    },
    // 3. Bucket dark interior ellipse
    { charId: addShape({ fill: { color: '#6E1111' }, stroke: OUTLINE, paths: [ellipsePath(0, -36.5, 15.2, 3.8, 14)] }) },
    // 4. Bucket trapezoid main white body
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        paths: [polyPath([[-15.2, -36.5], [15.2, -36.5], [11.6, -4.5], [-11.6, -4.5]])],
      }),
    },
    // 5. Three iconic KFC vertical red stripes (tapered along perspective)
    {
      charId: addShape({
        fill: { color: '#D61C1C' },
        paths: [
          polyPath([[-14.8, -36.0], [-8.8, -36.0], [-6.8, -4.5], [-11.4, -4.5]]),
          polyPath([[-3.2, -36.0], [3.2, -36.0], [2.5, -4.5], [-2.5, -4.5]]),
          polyPath([[8.8, -36.0], [14.8, -36.0], [11.4, -4.5], [6.8, -4.5]]),
        ],
      }),
    },
    // 6. Cylindrical right-side shading (matches QQ Pet cel shade)
    {
      charId: addShape({
        fill: { color: '#000000', alpha: 34 },
        paths: [polyPath([[6.2, -36.3], [15.2, -36.3], [11.6, -4.5], [4.8, -4.5]])],
      }),
    },
    // 7. Bottom rounded rim band (lowest stroke point sits cleanly at local y = -0.5)
    {
      charId: addShape({
        fill: { color: '#D61C1C' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -11.6, y: -5.6 },
          { op: 'Q', cx: 0, cy: -2.4, x: 11.6, y: -5.6 },
          { op: 'L', x: 11.4, y: -3.2 },
          { op: 'Q', cx: 0, cy: -0.6, x: -11.4, y: -3.2 },
          { op: 'L', x: -11.6, y: -5.6 },
        ]],
      }),
    },
    // 8. Front classic KFC medallion badge (crisp white oval + red crest ring + bold red 'K' + classic string bowtie)
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        stroke: OUTLINE,
        paths: [ellipsePath(0, -20.2, 7.8, 8.2, 14)],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#FFF8F2' },
        stroke: { width: 0.75, color: '#D61C1C' },
        paths: [ellipsePath(0, -20.2, 6.4, 6.8, 12)],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#D61C1C' },
        paths: [
          // Bold crisp geometric 'K' (unmistakable at 1x, zero skull ambiguity!)
          polyPath([[-3.6, -25.0], [-1.5, -25.0], [-1.5, -16.8], [-3.6, -16.8]]),
          polyPath([[-1.8, -20.8], [1.6, -25.0], [4.0, -25.0], [0.2, -20.4], [4.2, -16.8], [1.6, -16.8], [-1.8, -20.1]]),
        ],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#000000' },
        paths: [
          // Iconic classic string-bowtie emblem under the 'K'
          polyPath([[-3.6, -15.6], [0, -14.6], [-3.6, -13.6]]),
          polyPath([[3.6, -15.6], [0, -14.6], [3.6, -13.6]]),
          ellipsePath(0, -14.6, 1.0, 1.0, 8),
        ],
      }),
    },
    // 9. Rolled white top lip
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -16.2, y: -37.9 },
          { op: 'Q', cx: 0, cy: -34.3, x: 16.2, y: -37.9 },
          { op: 'L', x: 15.6, y: -34.3 },
          { op: 'Q', cx: 0, cy: -30.9, x: -15.6, y: -34.3 },
          { op: 'L', x: -16.2, y: -37.9 },
        ]],
      }),
    },
    // 10. Crisp outer left/right wall contours
    {
      charId: addShape({
        stroke: OUTLINE,
        paths: [
          strokeLinePath(-15.2, -34.3, -11.6, -4.5),
          strokeLinePath(15.2, -34.3, 11.6, -4.5),
        ],
      }),
    },
  ])

  // ---- F. Chunky Crispy Golden Fried Chicken Drumstick (pivot at bone grip 0,0) ----
  // Extends UP-LEFT from grip (0,0) toward (-22, -18) so silhouette juts unmistakably into open air!
  const drumstick = addSprite([
    // 1. White cartoon bone + double-knuckle tip at the lower-right grip end
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        stroke: OUTLINE,
        paths: [
          polyPath([[-5.5, -4.5], [4.8, 3.8], [2.4, 6.8], [-7.8, -1.5]]),
        ],
      }),
    },
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        stroke: OUTLINE,
        paths: [
          ellipsePath(5.4, 4.0, 2.7, 2.6, 10),
          ellipsePath(2.8, 6.8, 2.7, 2.6, 10),
        ],
      }),
    },
    // Bone knuckle joint blend (hide inner seam)
    {
      charId: addShape({
        fill: { color: '#FFFFFF' },
        paths: [polyPath([[0.0, 0.5], [4.5, 4.0], [2.5, 6.2], [-2.0, 2.5]])],
      }),
    },
    // 2. Plump bumpy crispy fried chicken meat bulb
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        stroke: OUTLINE,
        paths: [[
          { op: 'M', x: -4.2, y: -3.2 },
          { op: 'Q', cx: -7.5, cy: -11.5, x: -13.5, y: -15.5 },
          { op: 'Q', cx: -21.5, cy: -20.0, x: -25.8, y: -13.5 },
          { op: 'Q', cx: -28.5, cy: -8.0, x: -23.5, y: -2.2 },
          { op: 'Q', cx: -17.0, cy: 3.5, x: -9.5, y: 0.8 },
          { op: 'Q', cx: -6.2, cy: -0.2, x: -4.2, y: -3.2 },
        ]],
      }),
    },
    // 3. Deep crispy underside shading (#D76F31)
    {
      charId: addShape({
        fill: { color: '#D76F31' },
        paths: [[
          { op: 'M', x: -24.5, y: -4.5 },
          { op: 'Q', cx: -17.5, cy: 1.5, x: -9.5, y: -0.4 },
          { op: 'Q', cx: -6.8, cy: -1.2, x: -5.5, y: -3.0 },
          { op: 'Q', cx: -13.5, cy: -1.8, x: -22.2, y: -7.5 },
          { op: 'Q', cx: -25.2, cy: -7.0, x: -24.5, y: -4.5 },
        ]],
      }),
    },
    // 4. Golden crispy crunch highlights (#FFD06B)
    {
      charId: addShape({
        fill: { color: '#FFD06B' },
        paths: [
          ellipsePath(-17.8, -11.8, 4.4, 2.3, 10),
          ellipsePath(-11.2, -7.8, 2.2, 1.5, 8),
        ],
      }),
    },
  ])

  // ---- G. High-Readability "V50" Placard Sign (pivot at RIGHT-WING GRIP 0,0) ----
  // The wooden handle runs straight down from the signboard (y = -43) into the penguin's raised
  // right flipper grip at (0, +4), so in BOTH color and pure black silhouette the penguin unmistakably
  // holds the sign aloft! Signboard is shifted slightly left of the stick (x: [-35..+21], y: [-68..-41])
  // so it centers cleanly above GG's head and MM's bow while keeping >= 8px top/right margin.
  const sxOff = -7.0
  const syOff = -22.5
  const signV50 = addSprite([
    // 1. Wooden handle stick (extends continuously from signboard base down into right flipper grip!)
    {
      charId: addShape({
        fill: { color: '#D76F31' },
        stroke: OUTLINE,
        paths: [roundRectPath(-2.5, -43.5, 5.0, 48.0, 1.5)],
      }),
    },
    // Warm wood highlight along left edge of stick
    {
      charId: addShape({
        fill: { color: '#FF9538' },
        paths: [roundRectPath(-1.5, -41.5, 1.4, 42.0, 0.7)],
      }),
    },
    // 2. Outer KFC Crimson signboard frame (56x27)
    {
      charId: addShape({
        fill: { color: '#D61C1C' },
        stroke: OUTLINE,
        paths: [roundRectPath(-28 + sxOff, -46 + syOff, 56, 27, 4.5)],
      }),
    },
    // 3. Bottom depth bevel inside red frame
    {
      charId: addShape({
        fill: { color: '#A81111' },
        paths: [roundRectPath(-26.5 + sxOff, -23.5 + syOff, 53, 3.5, 1.5)],
      }),
    },
    // 4. Crisp cream-white inner placard surface (50x20.5)
    {
      charId: addShape({
        fill: { color: '#FFFDF7' },
        stroke: { width: 0.75, color: '#A81111' },
        paths: [roundRectPath(-25 + sxOff, -43.2 + syOff, 50, 20.5, 2.8)],
      }),
    },
    // 5. Subtle dark drop shadow behind "V50" (+1px, +1px) for 1x crispness
    {
      charId: addShape({
        fill: { color: '#000000', alpha: 70 },
        paths: [
          polyPath([
            [-20.5 + sxOff, -39.2 + syOff], [-16.6 + sxOff, -39.2 + syOff], [-13.5 + sxOff, -29.8 + syOff],
            [-10.4 + sxOff, -39.2 + syOff], [-6.5 + sxOff, -39.2 + syOff], [-11.4 + sxOff, -24.8 + syOff],
            [-15.6 + sxOff, -24.8 + syOff],
          ]),
          polyPath([
            [-3.8 + sxOff, -39.2 + syOff], [7.2 + sxOff, -39.2 + syOff], [7.2 + sxOff, -36.0 + syOff],
            [-0.4 + sxOff, -36.0 + syOff], [-0.4 + sxOff, -33.4 + syOff], [5.8 + sxOff, -33.4 + syOff],
            [7.6 + sxOff, -31.6 + syOff], [7.6 + sxOff, -26.8 + syOff], [5.4 + sxOff, -24.8 + syOff],
            [-4.2 + sxOff, -24.8 + syOff], [-4.2 + sxOff, -28.0 + syOff], [3.8 + sxOff, -28.0 + syOff],
            [3.8 + sxOff, -30.5 + syOff], [-3.8 + sxOff, -30.5 + syOff],
          ]),
          roundRectPath(10.6 + sxOff, -39.2 + syOff, 11.4, 14.4, 4.2),
        ],
      }),
    },
    // 6. Bold KFC Crimson "V", "5", "0" main glyphs
    {
      charId: addShape({
        fill: { color: '#D61C1C' },
        paths: [
          polyPath([
            [-21.5 + sxOff, -40.0 + syOff], [-17.6 + sxOff, -40.0 + syOff], [-14.5 + sxOff, -30.6 + syOff],
            [-11.4 + sxOff, -40.0 + syOff], [-7.5 + sxOff, -40.0 + syOff], [-12.4 + sxOff, -25.6 + syOff],
            [-16.6 + sxOff, -25.6 + syOff],
          ]),
          polyPath([
            [-4.8 + sxOff, -40.0 + syOff], [6.2 + sxOff, -40.0 + syOff], [6.2 + sxOff, -36.8 + syOff],
            [-1.4 + sxOff, -36.8 + syOff], [-1.4 + sxOff, -34.2 + syOff], [4.8 + sxOff, -34.2 + syOff],
            [6.6 + sxOff, -32.4 + syOff], [6.6 + sxOff, -27.6 + syOff], [4.4 + sxOff, -25.6 + syOff],
            [-5.2 + sxOff, -25.6 + syOff], [-5.2 + sxOff, -28.8 + syOff], [2.8 + sxOff, -28.8 + syOff],
            [2.8 + sxOff, -31.3 + syOff], [-4.8 + sxOff, -31.3 + syOff],
          ]),
          roundRectPath(9.6 + sxOff, -40.0 + syOff, 11.4, 14.4, 4.2),
        ],
      }),
    },
    // 7. Crisp inner hole of "0"
    {
      charId: addShape({
        fill: { color: '#FFFDF7' },
        paths: [roundRectPath(13.1 + sxOff, -36.8 + syOff, 4.4, 8.0, 1.8)],
      }),
    },
    // 8. Tiny golden corner rivets on red border
    {
      charId: addShape({
        fill: { color: '#FFD83B' },
        paths: [
          ellipsePath(-25.8 + sxOff, -43.8 + syOff, 1.1, 1.1, 6),
          ellipsePath(25.8 + sxOff, -43.8 + syOff, 1.1, 1.1, 6),
          ellipsePath(-25.8 + sxOff, -21.2 + syOff, 1.1, 1.1, 6),
          ellipsePath(25.8 + sxOff, -21.2 + syOff, 1.1, 1.1, 6),
        ],
      }),
    },
  ])

  // ---- H. Comic Sparkles & Impact Burst (two alternating pulse variants, strictly within safe margins!) ----
  const fxBurstA = addSprite([
    { charId: addShape({ fill: { color: '#FFD83B' }, stroke: THIN_OUTLINE, paths: [star4Path(22, 24, 5.8, 1.9)] }) },
    { charId: addShape({ fill: { color: '#FFD83B' }, stroke: THIN_OUTLINE, paths: [star4Path(122, 26, 5.0, 1.6)] }) },
    { charId: addShape({ fill: { color: '#FF9538' }, stroke: THIN_OUTLINE, paths: [star4Path(16, 56, 4.0, 1.3)] }) },
    {
      charId: addShape({
        fill: { color: '#FF3C2D' },
        paths: [
          polyPath([[33, 15], [38, 19], [36.5, 21], [31.5, 17]]),
          polyPath([[117, 14], [113, 19], [111.5, 17.5], [115.5, 12.5]]),
          polyPath([[124, 54], [118, 57], [117, 55], [123, 52]]),
        ],
      }),
    },
  ])

  const fxBurstB = addSprite([
    { charId: addShape({ fill: { color: '#FFD83B' }, stroke: THIN_OUTLINE, paths: [star4Path(26, 18, 4.6, 1.5)] }) },
    { charId: addShape({ fill: { color: '#FF9538' }, stroke: THIN_OUTLINE, paths: [star4Path(124, 38, 5.4, 1.7)] }) },
    { charId: addShape({ fill: { color: '#FFD83B' }, stroke: THIN_OUTLINE, paths: [star4Path(18, 46, 4.8, 1.5)] }) },
    {
      charId: addShape({
        fill: { color: '#FFD83B' },
        paths: [
          ellipsePath(36, 50, 1.6, 1.6, 6),
          ellipsePath(112, 50, 1.6, 1.6, 6),
        ],
      }),
    },
  ])

  return {
    tags,
    ids: {
      beakOpen,
      beakMid,
      eyesStarry,
      eyesSquint,
      kfcBucket,
      drumstick,
      signV50,
      fxBurstA,
      fxBurstB,
    },
  }
}

// ---------------------------------------------------------------------------
// 5. Three-Act Keyframe Beat Sheet & Smooth Pose Interpolation (48 frames)
// ---------------------------------------------------------------------------

function clamp01(t) { return Math.max(0, Math.min(1, t)) }
function lerp(a, b, t) { return a + (b - a) * t }
function smoothstep(t) { const c = clamp01(t); return c * c * (3 - 2 * c) }
function easeOutBack(t, s = 1.7) {
  const c = clamp01(t) - 1
  return 1 + (s + 1) * c * c * c + s * c * c
}
function easeOutQuad(t) { const c = clamp01(t); return 1 - (1 - c) * (1 - c) }
function easeInQuad(t) { const c = clamp01(t); return c * c }

/**
 * Computes the complete kinematic rig pose for frame `f` in [0..47].
 * Guaranteed: frame 0 and frame 47 return the exact neutral Stand.swf F0 pose!
 */
export function evaluatePose(f) {
  // Neutral defaults (exact match to Speak.swf / Stand.swf Frame 0)
  const p = {
    // Whole penguin (pivoted at foot baseline 70.25, 127.5)
    bodyTx: 0, bodyTy: 0, bodySx: 1, bodySy: 1, bodyRot: 0,
    // Feet independent hop/tap offsets
    lFootTx: 0, lFootTy: 0, lFootRot: 0,
    rFootTx: 0, rFootTy: 0, rFootRot: 0,
    // Head independent bob/tilt (child of body)
    headTx: 0, headTy: 0, headRot: 0, headSx: 1, headSy: 1,
    // Wings rotation in degrees (0 = resting down; +deg swings L wing up/out, -deg swings R wing up/out)
    lWingRot: 0, lWingTx: 0, lWingTy: 0,
    rWingRot: 0, rWingTx: 0, rWingTy: 0,
    // Facial expression modes
    eyes: 'neutral', // 'neutral' | 'squint' | 'starry'
    beak: 'closed',  // 'closed' | 'open' | 'mid'
    // Props visibility & transforms (in stage coords)
    bucket: null,    // { x, y, sx, sy, rot }
    drumstick: null, // { x, y, sx, sy, rot }
    sign: null,      // { x, y, sx, sy, rot }
    fx: null,        // null | 'A' | 'B'
  }

  // Exact idle lock at start (F0) and end (F47)
  if (f === 0 || f === 47) return p

  // ==================== ACT 1: ANTICIPATION (F1..F11) ====================
  if (f >= 1 && f <= 3) {
    // F1-F3: Alert pause & sly plotting squint (subtle lift-prep)
    const t = smoothstep((f - 0) / 3)
    p.eyes = f >= 2 ? 'squint' : 'neutral'
    p.bodySy = lerp(1, 1.03, t)
    p.bodySx = lerp(1, 0.98, t)
    p.headRot = lerp(0, -5, t)
    p.lWingRot = lerp(0, -8, t)
    p.rWingRot = lerp(0, 8, t)
    return p
  }

  if (f >= 4 && f <= 7) {
    // F4-F7: Deep squash anticipation crouch, wings tucked back, feet planted on y=127.5
    const t = smoothstep((f - 3) / 4)
    p.eyes = 'squint'
    p.bodySy = lerp(1.03, 0.85, t)
    p.bodySx = lerp(0.98, 1.13, t)
    p.bodyTx = lerp(0, -3.0, t)
    p.headTy = lerp(0, 2.5, t)
    p.headRot = lerp(-5, -8, t)
    p.lWingRot = lerp(-8, -22, t)
    p.rWingRot = lerp(8, 20, t)
    // Subtle incoming bucket drop telegraph on F7
    if (f === 7) {
      p.bucket = { x: 112.5, y: 84, sx: 0.55, sy: 0.85, rot: -8 }
    }
    return p
  }

  if (f >= 8 && f <= 11) {
    // F8-F11: Sudden comedic pop jump + KFC bucket slams onto y=127.5 + props unfurl!
    const t = (f - 7) / 4 // 0.25, 0.50, 0.75, 1.00
    const arc = Math.sin(t * Math.PI) // peaks at F9-F10
    p.eyes = 'starry'
    p.beak = 'open'
    p.bodyTx = lerp(-3.0, -7.5, easeOutQuad(t))
    p.bodyTy = -10.5 * arc
    p.bodySy = 1 + 0.13 * arc - (f === 11 ? 0.08 : 0)
    p.bodySx = 1 - 0.09 * arc + (f === 11 ? 0.07 : 0)
    p.bodyRot = lerp(-6, 4, t)
    p.headRot = lerp(-8, 3, t)
    // Feet lift cleanly during air frames (F8-F10) and land firmly on F11
    p.lFootTy = -8.5 * arc
    p.rFootTy = -8.5 * arc
    p.lFootRot = -14 * arc
    p.rFootRot = 14 * arc
    // Wings thrust dramatically upward/outward (right wing grips V50 stick at ~(91.5, 81.5)!)
    p.lWingRot = lerp(-22, 118, easeOutBack(t, 1.2))
    p.rWingRot = lerp(20, -126, easeOutBack(t, 1.2))

    // Bucket drops fast onto ground (113.0, 127.5) and squashes on impact at F9-F11
    if (f === 8) p.bucket = { x: 113.0, y: 104, sx: 0.80, sy: 1.18, rot: -4 }
    else if (f === 9) p.bucket = { x: 113.0, y: 127.5, sx: 1.20, sy: 0.76, rot: 3 }
    else if (f === 10) p.bucket = { x: 113.0, y: 127.5, sx: 0.92, sy: 1.10, rot: -2 }
    else p.bucket = { x: 113.0, y: 127.5, sx: 1.04, sy: 0.96, rot: 0 }

    // Drumstick pops out from left wing tip
    const dt = clamp01((f - 8) / 3)
    if (f >= 9) {
      p.drumstick = {
        x: lerp(42, 34.0, easeOutQuad(dt)),
        y: lerp(94, 83.5, easeOutQuad(dt)),
        sx: lerp(0.45, 1.05, easeOutBack(dt, 1.4)),
        sy: lerp(0.45, 1.05, easeOutBack(dt, 1.4)),
        rot: lerp(-25, 8, easeOutQuad(dt)),
      }
    }
    // V50 sign springs up directly from the raised right wing grip (91.5, 81.5)
    if (f >= 10) {
      const st = (f - 9) / 2
      p.sign = {
        x: lerp(93.0, 91.5, st),
        y: lerp(92.0, 81.5, easeOutBack(st, 1.3)),
        sx: lerp(0.48, 1.08, easeOutBack(st, 1.3)),
        sy: lerp(0.48, 1.08, easeOutBack(st, 1.3)),
        rot: lerp(16, -5, st),
      }
    }
    if (f === 11) p.fx = 'A'
    return p
  }

  // ==================== ACT 2: PEAK, OVERSHOOT & HOLD (F12..F37) ====================
  if (f >= 12 && f <= 14) {
    // F12-F14: Elastic overshoot settle into iconic Crazy Thursday pose!
    const t = (f - 11) / 3 // 0.33, 0.67, 1.0
    const damp = Math.cos(t * Math.PI * 1.5) * (1 - t * 0.65)
    p.eyes = 'starry'
    p.beak = 'open'
    p.bodyTx = -8.0
    p.bodySx = 1 + 0.05 * damp
    p.bodySy = 1 - 0.05 * damp
    p.bodyRot = 2.5 * damp
    p.headRot = -3.5 * damp
    p.lWingRot = 114 + 10 * damp
    p.rWingRot = -124 - 8 * damp
    p.bucket = { x: 113.0, y: 127.5, sx: 1 - 0.03 * damp, sy: 1 + 0.04 * damp, rot: 0 }
    p.drumstick = { x: 34.0, y: 83.5 - 2.0 * damp, sx: 1 + 0.07 * damp, sy: 1 + 0.07 * damp, rot: 5 + 9 * damp }
    p.sign = { x: 91.5, y: 81.5 - 1.5 * damp, sx: 1 + 0.06 * damp, sy: 1 + 0.06 * damp, rot: -2.5 + 7 * damp }
    p.fx = f % 2 === 0 ? 'B' : 'A'
    return p
  }

  if (f >= 15 && f <= 22) {
    // F15-F22: PRIMARY READ HOLD (8 frames / 0.67s) — crystal clear V50 + Drumstick + KFC Bucket!
    const breath = Math.sin(((f - 15) / 7) * Math.PI * 2)
    p.eyes = 'starry'
    p.beak = 'open'
    p.bodyTx = -8.0
    p.bodySy = 1 + 0.015 * breath
    p.bodySx = 1 - 0.012 * breath
    p.headTy = -0.6 * breath
    p.headRot = 1.2 * breath
    p.lWingRot = 114 + 3 * breath
    p.rWingRot = -124 - 2.5 * breath
    p.bucket = { x: 113.0, y: 127.5, sx: 1, sy: 1, rot: 0 }
    p.drumstick = { x: 34.0, y: 83.5 - 1.0 * breath, sx: 1, sy: 1, rot: 5 + 4 * breath }
    // Stick base stays locked in right flipper grip (91.5, 81.5); signboard super steady for 1x readability!
    p.sign = { x: 91.5, y: 81.5 - 0.8 * breath, sx: 1.0, sy: 1.0, rot: -2.0 + 1.5 * breath }
    p.fx = f <= 17 ? (f % 2 === 0 ? 'B' : 'A') : (f === 20 ? 'A' : null)
    return p
  }

  if (f >= 23 && f <= 31) {
    // F23-F31: CRAZY WIGGLE & CHANT ("V我50! V我50!" — 2 juicy rhythmic beats!)
    const phase = ((f - 23) / 9) * Math.PI * 4 // 2 full left-right cycles
    const sway = Math.sin(phase)
    const bounce = Math.abs(Math.sin(phase))
    const lagSway = Math.sin(phase - 0.65) // overlapping action on sign & drumstick!
    p.eyes = 'starry'
    p.beak = f % 2 === 0 ? 'mid' : 'open'
    p.bodyTx = -8.0 + 3.0 * sway
    p.bodyTy = -3.4 * bounce
    p.bodySy = 1 + 0.045 * bounce - 0.03 * (1 - bounce)
    p.bodySx = 1 - 0.035 * bounce + 0.03 * (1 - bounce)
    p.bodyRot = 6.0 * sway
    p.headRot = 7.5 * lagSway
    p.headTy = -1.0 * bounce
    // Happy alternating tiptoe feet!
    p.lFootTy = sway > 0 ? -2.8 * sway : 0
    p.rFootTy = sway < 0 ? 2.8 * sway : 0
    p.lFootRot = sway > 0 ? -10 * sway : 0
    p.rFootRot = sway < 0 ? -10 * sway : 0
    // Enthusiastic wing waving!
    p.lWingRot = 116 + 16 * sway
    p.rWingRot = -124 + 12 * sway
    // Bucket happily jiggles in place at floor baseline y=127.5
    p.bucket = {
      x: 113.0,
      y: 127.5,
      sx: 1 + 0.045 * (1 - bounce),
      sy: 1 - 0.045 * (1 - bounce) + 0.04 * bounce,
      rot: -3.2 * sway,
    }
    // Drumstick shakes enthusiastically with left wing
    p.drumstick = {
      x: 34.0 + 2.8 * sway,
      y: 82.0 - 4.0 * bounce,
      sx: 1.02,
      sy: 1.02,
      rot: 6 + 16 * lagSway,
    }
    // V50 sign pivots directly from the waving right flipper grip (91.5, 81.5) with secondary whip!
    p.sign = {
      x: 91.5 + 3.0 * sway,
      y: 81.0 - 2.6 * bounce,
      sx: 1.01,
      sy: 1.01,
      rot: -2.0 + 7.5 * lagSway,
    }
    p.fx = f % 2 === 0 ? 'A' : 'B'
    return p
  }

  if (f >= 32 && f <= 37) {
    // F32-F37: SECOND READ HOLD (6 frames / 0.50s) — crisp settling punchline pose!
    const t = clamp01((f - 31) / 3)
    const settle = Math.cos(t * Math.PI) * (1 - t)
    p.eyes = 'starry'
    p.beak = 'open'
    p.bodyTx = -8.0
    p.bodySy = 1 - 0.03 * settle
    p.bodySx = 1 + 0.03 * settle
    p.bodyRot = 2.0 * settle
    p.headRot = -2.0 * settle
    p.lWingRot = 114 + 4 * settle
    p.rWingRot = -124 - 4 * settle
    p.bucket = { x: 113.0, y: 127.5, sx: 1, sy: 1, rot: 0 }
    p.drumstick = { x: 34.0, y: 83.5, sx: 1, sy: 1, rot: 5 + 3 * settle }
    p.sign = { x: 91.5, y: 81.5, sx: 1, sy: 1, rot: -2.0 + 3 * settle }
    p.fx = f === 32 || f === 34 ? 'A' : null
    return p
  }

  // ==================== ACT 3: RECOVERY TO EXACT IDLE (F38..F46) ====================
  if (f >= 38 && f <= 41) {
    // F38-F41: Props cleanly tuck/zip out, penguin slides back to x=70.25 neutral center
    const t = smoothstep((f - 37) / 4)
    p.eyes = f <= 39 ? 'starry' : 'neutral'
    p.beak = f === 38 ? 'mid' : 'closed'
    p.bodyTx = lerp(-8.0, 0, t)
    p.bodySy = lerp(1.0, 0.94, t)
    p.bodySx = lerp(1.0, 1.05, t)
    p.bodyRot = lerp(0, 2.5, Math.sin(t * Math.PI))
    p.lWingRot = lerp(114, 14, t)
    p.rWingRot = lerp(-124, -14, t)
    // Props tuck smoothly away without hard pop
    const pt = easeInQuad((f - 37) / 4)
    if (f <= 40) {
      p.bucket = {
        x: lerp(113.0, 115, pt),
        y: lerp(127.5, 116, pt),
        sx: lerp(1, 0.25, pt),
        sy: lerp(1, 0.25, pt),
        rot: lerp(0, 12, pt),
      }
      p.drumstick = {
        x: lerp(34.0, 48, pt),
        y: lerp(83.5, 96, pt),
        sx: lerp(1, 0.20, pt),
        sy: lerp(1, 0.20, pt),
        rot: lerp(5, -35, pt),
      }
      p.sign = {
        x: lerp(91.5, 92.5, pt),
        y: lerp(81.5, 96.0, pt),
        sx: lerp(1, 0.20, pt),
        sy: lerp(1, 0.20, pt),
        rot: lerp(-2, 16, pt),
      }
    }
    return p
  }

  // F42..F46: Gentle settle bounce directly into exact Stand.swf Frame 0 (F47)
  const t = (f - 41) / 6 // 0.167 .. 0.833 (F47 = 1.00 exact neutral)
  const env = 1 - smoothstep(t)
  const osc = Math.sin(t * Math.PI * 1.5) * env
  p.eyes = 'neutral'
  p.beak = 'closed'
  p.bodySy = 1 - 0.045 * osc
  p.bodySx = 1 + 0.045 * osc
  p.lWingRot = 12 * env * (1 - t)
  p.rWingRot = -12 * env * (1 - t)
  p.headTy = 0.8 * osc
  return p
}

// ---------------------------------------------------------------------------
// 6. Full SWF Assembler (combines authentic Speak.swf rig + custom assets)
// ---------------------------------------------------------------------------

// Exact Frame-0 base transforms observed in both GG & MM `Adult/peaceful/Speak.swf`
const BASE = {
  rFoot: { a: 1, b: 0, c: 0, d: 1, tx: 73.3, ty: 117.25 },
  lFoot: { a: 1, b: 0, c: 0, d: 1, tx: 46.25, ty: 117.8 },
  body:  { a: 1, b: 0, c: 0, d: 1, tx: 38.95, ty: 50.45 },
  lWing: { a: 1, b: 0, c: 0, d: 1, tx: 43.2, ty: 102.85 },
  rWing: { a: -0.9898, b: -0.1394, c: -0.1394, d: 0.9898, tx: 98.25, ty: 103.45 },
  neck:  { a: 1, b: 0, c: 0, d: 1, tx: 71.6, ty: 83.8 },
  bow:   { a: 1, b: 0, c: 0, d: 1, tx: 77.2, ty: 63.1 },
  head:  { a: 1, b: 0, c: 0, d: 1, tx: 71.6, ty: 83.8 },
  eyes:  { a: 1, b: 0, c: 0, d: 1, tx: 72.15, ty: 80.65 },
  beak:  { a: 1, b: 0, c: 0, d: 1, tx: 71.95, ty: 90.65 },
}

const RIG_IDS = {
  GG: { rFoot: 2, lFoot: 4, body: 5, wing: 6, neck: 7, bow: 8, head: 9, eyes: 13, beak: 14 },
  MM: { rFoot: 2, lFoot: 4, body: 5, wing: 6, neck: 7, bow: 9, head: 10, eyes: 14, beak: 15 },
}

// Anatomical pivot points in 140x140 stage space
const PIVOT_GROUND = { x: 70.25, y: 127.5 }
const PIVOT_HEAD = { x: 71.6, y: 95.0 }
const PIVOT_LWING = { x: 47.5, y: 97.0 }
const PIVOT_RWING = { x: 93.8, y: 97.5 }
const PIVOT_LFOOT = { x: 58.0, y: 123.0 }
const PIVOT_RFOOT = { x: 84.0, y: 123.0 }

// Display list depth slots (low -> back, high -> front)
// SIGN sits at depth 9 right behind RWING (11) so the raised right flipper visibly grips the wooden stick!
const DEPTH = {
  RFOOT: 4,
  LFOOT: 6,
  BODY: 8,
  SIGN: 9,
  LWING: 10,
  RWING: 11,
  NECK: 12,
  BOW: 13,
  HEAD: 16,
  EYES: 17,
  BEAK: 22,
  DRUMSTICK: 25,
  BUCKET: 28,
  FX: 35,
}

export function generateCrazyThursdaySwf(sex, speakSwfBytes) {
  if (sex !== 'GG' && sex !== 'MM') throw new Error(`unsupported sex: ${sex}`)
  const rig = RIG_IDS[sex]
  const { defTags } = extractPreFrame0Definitions(speakSwfBytes, SOURCES[sex])
  const custom = buildCustomAssets(sex)
  const C = custom.ids

  const tags = []
  // FileAttributes (tag 69): pure vector SWF, no AS3/network flags
  tags.push(makeTag(69, Buffer.from([0x00, 0x00, 0x00, 0x00])))
  // SetBackgroundColor (tag 9): #FFFFFF (transparent wmode in Ruffle)
  tags.push(makeTag(9, Buffer.from([0xff, 0xff, 0xff])))

  // Embed authentic Frame-0 penguin rig definitions + our custom vector props/expressions
  tags.push(...defTags)
  tags.push(...custom.tags)

  // Track active display list per depth so we emit clean PlaceObject2 / RemoveObject2 diffs
  const active = new Map() // depth -> charId

  function syncSlot(depth, charId, matrix) {
    const prev = active.get(depth)
    if (charId === null) {
      if (prev !== undefined) {
        tags.push(tagRemoveObject2(depth))
        active.delete(depth)
      }
      return
    }
    if (prev === undefined) {
      tags.push(tagPlaceObject2({ depth, charId, matrix, move: false }))
    } else if (prev === charId) {
      tags.push(tagPlaceObject2({ depth, charId: null, matrix, move: true }))
    } else {
      // Replace character cleanly (remove + place avoids any Ruffle tween/cache quirk)
      tags.push(tagRemoveObject2(depth))
      tags.push(tagPlaceObject2({ depth, charId, matrix, move: false }))
    }
    active.set(depth, charId)
  }

  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const p = evaluatePose(f)

    // Root body transform around ground baseline (70.25, 127.5)
    const rootMat = matAround(PIVOT_GROUND.x, PIVOT_GROUND.y, {
      tx: p.bodyTx,
      ty: p.bodyTy,
      rot: p.bodyRot,
      sx: p.bodySx,
      sy: p.bodySy,
    })

    // Feet follow horizontal bodyTx, stay grounded on y=127.5 unless hopping/tapping!
    const lFootMat = matMul(
      matAround(PIVOT_LFOOT.x, PIVOT_LFOOT.y, {
        tx: p.bodyTx + p.lFootTx,
        ty: p.lFootTy,
        rot: p.lFootRot,
        sx: 1 + (p.bodySx - 1) * 0.35,
        sy: 1,
      }),
      BASE.lFoot,
    )
    const rFootMat = matMul(
      matAround(PIVOT_RFOOT.x, PIVOT_RFOOT.y, {
        tx: p.bodyTx + p.rFootTx,
        ty: p.rFootTy,
        rot: p.rFootRot,
        sx: 1 + (p.bodySx - 1) * 0.35,
        sy: 1,
      }),
      BASE.rFoot,
    )

    const bodyMat = matMul(rootMat, BASE.body)

    const lWingMat = matMul(
      rootMat,
      matMul(
        matAround(PIVOT_LWING.x, PIVOT_LWING.y, { tx: p.lWingTx, ty: p.lWingTy, rot: p.lWingRot }),
        BASE.lWing,
      ),
    )
    const rWingMat = matMul(
      rootMat,
      matMul(
        matAround(PIVOT_RWING.x, PIVOT_RWING.y, { tx: p.rWingTx, ty: p.rWingTy, rot: p.rWingRot }),
        BASE.rWing,
      ),
    )

    // Head chain (neck, bow, head, eyes, beak move as one cohesive unit!)
    const headLocal = matAround(PIVOT_HEAD.x, PIVOT_HEAD.y, {
      tx: p.headTx,
      ty: p.headTy,
      rot: p.headRot,
      sx: p.headSx,
      sy: p.headSy,
    })
    const headChain = matMul(rootMat, headLocal)

    const neckMat = matMul(headChain, BASE.neck)
    // Align MM's hair bow y (+2.4px) to match MM/Adult/peaceful/Stand.swf Frame 0 top bbox (52.5px)
    const bowBase = sex === 'MM' ? { ...BASE.bow, ty: BASE.bow.ty + 2.4 } : BASE.bow
    const bowMat = matMul(headChain, bowBase)
    const headMat = matMul(headChain, BASE.head)
    const eyesMat = matMul(headChain, BASE.eyes)
    const beakMat = matMul(headChain, BASE.beak)

    const eyesChar = p.eyes === 'starry' ? C.eyesStarry : p.eyes === 'squint' ? C.eyesSquint : rig.eyes
    const beakChar = p.beak === 'open' ? C.beakOpen : p.beak === 'mid' ? C.beakMid : rig.beak

    // Props matrices
    const signMat = p.sign
      ? matMul(matTranslate(p.sign.x, p.sign.y), matMul(matRotate(p.sign.rot), matScale(p.sign.sx, p.sign.sy)))
      : null
    const drumMat = p.drumstick
      ? matMul(matTranslate(p.drumstick.x, p.drumstick.y), matMul(matRotate(p.drumstick.rot), matScale(p.drumstick.sx, p.drumstick.sy)))
      : null
    const bucketMat = p.bucket
      ? matMul(matTranslate(p.bucket.x, p.bucket.y), matMul(matRotate(p.bucket.rot), matScale(p.bucket.sx, p.bucket.sy)))
      : null
    const fxChar = p.fx === 'A' ? C.fxBurstA : p.fx === 'B' ? C.fxBurstB : null

    // Sync display list
    syncSlot(DEPTH.SIGN, p.sign ? C.signV50 : null, signMat)
    syncSlot(DEPTH.RFOOT, rig.rFoot, rFootMat)
    syncSlot(DEPTH.LFOOT, rig.lFoot, lFootMat)
    syncSlot(DEPTH.BODY, rig.body, bodyMat)
    syncSlot(DEPTH.LWING, rig.wing, lWingMat)
    syncSlot(DEPTH.RWING, rig.wing, rWingMat)
    syncSlot(DEPTH.NECK, rig.neck, neckMat)
    syncSlot(DEPTH.BOW, rig.bow, bowMat)
    syncSlot(DEPTH.HEAD, rig.head, headMat)
    syncSlot(DEPTH.EYES, eyesChar, eyesMat)
    syncSlot(DEPTH.BEAK, beakChar, beakMat)
    syncSlot(DEPTH.DRUMSTICK, p.drumstick ? C.drumstick : null, drumMat)
    syncSlot(DEPTH.BUCKET, p.bucket ? C.kfcBucket : null, bucketMat)
    syncSlot(DEPTH.FX, fxChar, fxChar ? matTranslate(0, 0) : null)

    tags.push(makeTag(1)) // ShowFrame
  }

  tags.push(makeTag(0)) // End

  // Build uncompressed FWS SWF 9 header + body
  const stageRect = encodeRect(0, STAGE_W * 20, 0, STAGE_H * 20)
  const meta = Buffer.alloc(4)
  meta.writeUInt16LE(FPS << 8, 0)
  meta.writeUInt16LE(TOTAL_FRAMES, 2)

  const body = Buffer.concat([stageRect, meta, ...tags])
  const header = Buffer.alloc(8)
  header.write('FWS', 0, 'latin1')
  header[3] = 9 // SWF 9 supports DefineShape4 + DefineShape3 + PlaceObject2 natively
  header.writeUInt32LE(body.length + 8, 4)

  return Buffer.concat([header, body])
}

// ---------------------------------------------------------------------------
// 7. CLI Entrypoint (`--check` drift guard + optional `--source-dir`)
// ---------------------------------------------------------------------------

function resolveSourcePath(sex, sourceDir) {
  if (sourceDir) {
    const relFromAction = SOURCES[sex].replace(/^pet\/Action\//, '')
    return join(sourceDir, relFromAction)
  }
  return join(RESOURCES, SOURCES[sex])
}

function main(argv) {
  let check = false
  let sourceDir = process.env.QQPET_SWF_SOURCE_DIR || null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') check = true
    else if (arg === '--source-dir') sourceDir = argv[++i]
    else throw new Error(`unknown argument: ${arg}`)
  }

  for (const sex of ['GG', 'MM']) {
    const srcPath = resolveSourcePath(sex, sourceDir)
    const srcBytes = readFileSync(srcPath)
    const derived = generateCrazyThursdaySwf(sex, srcBytes)
    const outPath = join(RESOURCES, OUTPUTS[sex])

    if (check) {
      let disk
      try {
        disk = readFileSync(outPath)
      } catch (err) {
        throw new Error(`${OUTPUTS[sex]} is missing: ${err.message}`)
      }
      if (!disk.equals(derived)) {
        throw new Error(`${OUTPUTS[sex]} is stale: disk=${disk.length}B, generated=${derived.length}B`)
      }
      console.log(`generate-crazy-thursday: ${OUTPUTS[sex]} up to date (${derived.length} bytes, ${TOTAL_FRAMES} frames @ ${FPS} fps)`)
    } else {
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, derived)
      console.log(`generate-crazy-thursday: wrote ${OUTPUTS[sex]} (${derived.length} bytes, ${TOTAL_FRAMES} frames @ ${FPS} fps)`)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    console.error(`generate-crazy-thursday: ${err.message}`)
    process.exit(1)
  }
}
