import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ACTIONS,
  crazyThursdayUrl,
  route,
} from '../../src/renderer/pet/router.ts'
import {
  FPS,
  OUTPUTS,
  STAGE_H,
  STAGE_W,
  TOTAL_FRAMES,
  evaluatePose,
  generateCrazyThursdaySwf,
} from '../generate-crazy-thursday.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const RESOURCES = join(ROOT, 'resources')

function readBits(buf, bit, count, signed = false) {
  let val = 0
  for (let i = 0; i < count; i++) {
    const idx = bit + i
    val = (val << 1) | ((buf[idx >> 3] >> (7 - (idx & 7))) & 1)
  }
  if (signed && count > 0 && (val & (1 << (count - 1)))) val -= 1 << count
  return val
}

function parseSwfSummary(bytes) {
  const sig = bytes.subarray(0, 3).toString('latin1')
  const version = bytes[3]
  const fileLength = bytes.readUInt32LE(4)
  const body = bytes.subarray(8)
  let bit = 0
  const nBits = readBits(body, bit, 5)
  bit += 5
  const xmin = readBits(body, bit, nBits, true); bit += nBits
  const xmax = readBits(body, bit, nBits, true); bit += nBits
  const ymin = readBits(body, bit, nBits, true); bit += nBits
  const ymax = readBits(body, bit, nBits, true); bit += nBits
  const p0 = Math.ceil(bit / 8)
  const fps = body.readUInt16LE(p0) / 256
  const frameCount = body.readUInt16LE(p0 + 2)
  let p = p0 + 4
  let showFrames = 0
  const tagCounts = new Map()
  let ended = false
  while (p + 2 <= body.length) {
    const header = body.readUInt16LE(p)
    p += 2
    const code = header >> 6
    let len = header & 0x3f
    if (len === 0x3f) {
      len = body.readUInt32LE(p)
      p += 4
    }
    p += len
    assert.ok(p <= body.length, `tag ${code} overruns SWF body`)
    tagCounts.set(code, (tagCounts.get(code) ?? 0) + 1)
    if (code === 1) showFrames++
    if (code === 0) {
      ended = true
      break
    }
  }
  return {
    sig,
    version,
    fileLength,
    actualLength: bytes.length,
    width: (xmax - xmin) / 20,
    height: (ymax - ymin) / 20,
    fps,
    frameCount,
    showFrames,
    ended,
    tagCounts,
  }
}

test('router resolves Adult crazyThursday to per-sex derived SWF across all moods', () => {
  for (const sex of ['GG', 'MM']) {
    const expected = `pet/Action/${ACTIONS[sex].crazyThursday}.swf`
    assert.equal(crazyThursdayUrl(sex), expected)
    for (const mood of ['happy', 'peaceful', 'upset', 'sad']) {
      const target = route(sex, 'Adult', 'crazyThursday', mood)
      assert.equal(target.url, expected)
      assert.deepEqual(target.opt, {})
    }
  }
})

test('router keeps #43 invariant: Egg and Kid crazyThursday fall back to stage-native speak', () => {
  for (const sex of ['GG', 'MM']) {
    for (const stage of ['Egg', 'Kid']) {
      const target = route(sex, stage, 'crazyThursday', 'peaceful')
      assert.ok(
        target.url.startsWith(`pet/Action/${sex}/${stage}/Speak`),
        `${sex}/${stage} must never route to Adult artwork, got ${target.url}`,
      )
    }
  }
})

function isLfsPointer(bytes) {
  return bytes.length < 512 && bytes.toString('utf8', 0, 64).startsWith('version https://git-lfs.github.com/spec/v1\n')
}

test('derived GG and MM Crazy Thursday SWFs match exact 140x140 @ 12fps 48-frame pure-vector spec', () => {
  for (const sex of ['GG', 'MM']) {
    const swfPath = join(RESOURCES, OUTPUTS[sex])
    const bytes = readFileSync(swfPath)
    if (isLfsPointer(bytes)) {
      const text = bytes.toString('utf8')
      assert.match(text, /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:[0-9a-f]{64}\nsize (\d+)\n$/, `${sex} LFS pointer malformed`)
      const size = Number(text.match(/size (\d+)/)[1])
      assert.ok(size > 4096, `${sex} LFS pointer size too small: ${size}`)
      continue
    }
    const info = parseSwfSummary(bytes)
    assert.equal(info.sig, 'FWS', `${sex} derived SWF must be uncompressed FWS`)
    assert.equal(info.fileLength, info.actualLength)
    assert.equal(info.width, STAGE_W)
    assert.equal(info.height, STAGE_H)
    assert.equal(info.fps, FPS)
    assert.equal(info.frameCount, TOTAL_FRAMES)
    assert.equal(info.showFrames, TOTAL_FRAMES)
    assert.equal(info.ended, true)
    // Pure vector: zero ActionScript (tag 12/82) and zero raster bitmaps (tag 6/20/21/35/36)
    for (const forbidden of [6, 12, 20, 21, 35, 36, 82]) {
      assert.equal(info.tagCounts.get(forbidden) ?? 0, 0, `${sex} SWF must not contain tag ${forbidden}`)
    }
  }
})

test('evaluatePose guarantees exact idle lock on frame 0 and frame 47 and three-act beat progression', () => {
  const f0 = evaluatePose(0)
  const f47 = evaluatePose(TOTAL_FRAMES - 1)
  assert.deepEqual(f0, f47, 'start and end frames must lock to identical idle pose')
  assert.equal(f0.bodyTx, 0)
  assert.equal(f0.bodyTy, 0)
  assert.equal(f0.bodySx, 1)
  assert.equal(f0.bodySy, 1)
  assert.equal(f0.eyes, 'neutral')
  assert.equal(f0.beak, 'closed')
  assert.equal(f0.bucket, null)
  assert.equal(f0.drumstick, null)
  assert.equal(f0.sign, null)

  // Act 1 anticipation squash (F6)
  const f6 = evaluatePose(6)
  assert.equal(f6.eyes, 'squint')
  assert.ok(f6.bodySy < 0.92 && f6.bodySx > 1.06, 'F6 must squash before launch')

  // Act 2 primary peak read hold (F16)
  const f16 = evaluatePose(16)
  assert.equal(f16.eyes, 'starry')
  assert.equal(f16.beak, 'open')
  assert.ok(f16.bucket && f16.bucket.y === 127.5, 'bucket must rest on 127.5 baseline')
  assert.ok(f16.drumstick && f16.sign, 'peak hold must display bucket, drumstick, and V50 sign')
})

test('generator is deterministic when reference SWFs are present', (t) => {
  const srcDir = process.env.QQPET_SWF_SOURCE_DIR
  if (!srcDir) {
    t.skip('set QQPET_SWF_SOURCE_DIR when testing without pulled Git LFS')
    return
  }
  for (const sex of ['GG', 'MM']) {
    const src = readFileSync(join(srcDir, `${sex}/Adult/peaceful/Speak.swf`))
    const generated = generateCrazyThursdaySwf(sex, src)
    const onDisk = readFileSync(join(RESOURCES, OUTPUTS[sex]))
    assert.ok(generated.equals(onDisk), `${sex} derived SWF on disk drifted from generator`)
  }
})
