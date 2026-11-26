import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'

const root = join(import.meta.dirname, '../..')
const tip = join(root, 'resources/pet/windowTip')

/**
 * Decodes an 8-bit non-interlaced PNG (grey, RGB or RGBA) to RGBA pixels.
 * Returns undefined for anything else, including the Git LFS pointer stubs CI
 * checks out when LFS is not fetched.
 */
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return undefined
  let off = 8
  let width
  let height
  let depth
  let color
  let interlace
  const idat = []
  const chunks = []
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('latin1', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    chunks.push(type)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      color = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    off += 12 + len
  }
  if (depth !== 8 || interlace !== 0) return undefined
  const channels = color === 6 ? 4 : color === 2 ? 3 : color === 0 ? 1 : undefined
  if (!channels) return undefined
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const pixels = Buffer.alloc(width * height * 4)
  const prev = Buffer.alloc(stride)
  const cur = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    raw.copy(cur, 0, y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      let v = cur[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[x] = v & 0xff
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (channels === 4) {
        pixels[o] = cur[x * 4]
        pixels[o + 1] = cur[x * 4 + 1]
        pixels[o + 2] = cur[x * 4 + 2]
        pixels[o + 3] = cur[x * 4 + 3]
      } else if (channels === 3) {
        pixels[o] = cur[x * 3]
        pixels[o + 1] = cur[x * 3 + 1]
        pixels[o + 2] = cur[x * 3 + 2]
        pixels[o + 3] = 255
      } else {
        pixels[o] = pixels[o + 1] = pixels[o + 2] = cur[x]
        pixels[o + 3] = 255
      }
    }
    cur.copy(prev)
  }
  return { width, height, pixels, chunks }
}

/** Reads a PNG, tolerating Git LFS pointer stubs exactly like hd-menu-chrome.test.mjs. */
function loadPng(rel) {
  const buf = readFileSync(join(root, rel))
  const img = decodePng(buf)
  if (!img) {
    assert.ok(
      buf.includes('version https://git-lfs.github.com/spec/v1'),
      `${rel}: unreadable PNG and not an LFS pointer`,
    )
  }
  return img
}

/** Normal and VIP frame slices, parsed from the SKINS table in box.ts. */
function skinSlices() {
  const src = readFileSync(join(root, 'src/renderer/ui/box.ts'), 'utf8')
  const block = src.match(/const SKINS = \{([\s\S]*?)\n\}/)
  assert.ok(block, 'SKINS table in src/renderer/ui/box.ts')
  const skins = {}
  for (const m of block[1].matchAll(/(normal|vip)\s*:\s*\{\s*head\s*:\s*\[([^\]]*)\]\s*,\s*foot\s*:\s*\[([^\]]*)\]\s*\}/g)) {
    const list = (s) => [...s.matchAll(/'([^']+)'|"([^"]+)"/g)].map((q) => q[1] ?? q[2])
    skins[m[1]] = { head: list(m[2]), foot: list(m[3]) }
  }
  return skins
}

const beijing = {
  'normal/beijing1.png': { w: 5, h: 18 },
  'normal/beijing3.png': { w: 5, h: 18 },
  'normal/beijing6.png': { w: 5, h: 6 },
  'normal/beijing8.png': { w: 5, h: 6 },
}

/** The 10 chamfer pixels each legacy BMP used #FF0000 for; now fully transparent. */
function isChamfer(file, x, y) {
  if (file === 'normal/beijing1.png') return x + y <= 3
  if (file === 'normal/beijing3.png') return 4 - x + y <= 3
  if (file === 'normal/beijing6.png') return x + (5 - y) <= 3
  return 4 - x + (5 - y) <= 3
}

const opaqueRed = (r, g, b, a) => r >= 200 && g <= 60 && b <= 60 && a > 0

describe('box corner chrome', () => {
  it('references only shipped slices, with no legacy .bmp corner caps', () => {
    const skins = skinSlices()
    assert.deepEqual(Object.keys(skins).sort(), ['normal', 'vip'])
    for (const [name, skin] of Object.entries(skins)) {
      for (const src of [...skin.head, ...skin.foot]) {
        assert.ok(existsSync(join(tip, src)), `${name} slice missing: ${src}`)
        assert.ok(existsSync(join(tip, src.replace(/\.\w+$/, '.svg'))), `${name} slice has no HD twin: ${src}`)
        assert.doesNotMatch(src, /beijing(1|3|6|8)\.bmp$/, `${name} still uses red-keyed ${src}`)
      }
    }
    for (const n of [1, 3, 6, 8]) {
      assert.ok(!existsSync(join(tip, `normal/beijing${n}.bmp`)), `legacy normal/beijing${n}.bmp should be gone`)
    }
  })

  it('corner PNGs keep the original pixels but make the chamfer transparent', () => {
    for (const [file, size] of Object.entries(beijing)) {
      const img = loadPng(`resources/pet/windowTip/${file}`)
      if (!img) continue
      assert.equal(img.width, size.w, `${file} width`)
      assert.equal(img.height, size.h, `${file} height`)
      assert.deepEqual(img.chunks.filter((c) => !['IHDR', 'IDAT', 'IEND'].includes(c)), [], `${file} has colour-profile chunks`)
      let transparent = 0
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const o = (y * img.width + x) * 4
          const [r, g, b, a] = [img.pixels[o], img.pixels[o + 1], img.pixels[o + 2], img.pixels[o + 3]]
          assert.ok(!opaqueRed(r, g, b, a), `${file} has opaque red-key at ${x},${y}`)
          if (isChamfer(file, x, y)) {
            assert.deepEqual([r, g, b, a], [0, 0, 0, 0], `${file} chamfer ${x},${y} is not transparent`)
            transparent++
          } else {
            assert.equal(a, 255, `${file} ${x},${y} lost opacity`)
          }
        }
      }
      assert.equal(transparent, 10, `${file} chamfer pixel count`)
    }
  })

  it('no opaque red survives in the VIP and email corner art', () => {
    for (const f of ['vip/Q_01.png', 'vip/Q_03.png', 'vip/Q_07.png', 'vip/Q_09.png']) {
      const img = loadPng(`resources/pet/windowTip/${f}`)
      if (!img) continue
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const o = (y * img.width + x) * 4
          assert.ok(!opaqueRed(img.pixels[o], img.pixels[o + 1], img.pixels[o + 2], img.pixels[o + 3]), `${f} has opaque red-key at ${x},${y}`)
        }
      }
    }
    // Mail panels are drawn from resources/pet/email, not windowTip.
    for (const f of ['bg_01.png', 'bg_03.png', 'bg_8.png', 'bg_10.png']) {
      const img = loadPng(`resources/pet/email/${f}`)
      if (!img) continue
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const o = (y * img.width + x) * 4
          const [r, g, b, a] = [img.pixels[o], img.pixels[o + 1], img.pixels[o + 2], img.pixels[o + 3]]
          assert.ok(!(opaqueRed(r, g, b, a) && a >= 32), `email/${f} has opaque red-key at ${x},${y}`)
        }
      }
    }
  })
})
