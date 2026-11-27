#!/usr/bin/env node
// Derive the female (MM) adult "lifted by the scruff" clip from the shared GG clip.
//
// Why a derived file: `resources/pet/Action/drag.swf` is a pure-vector 140x140 / 12 fps clip
// (8 x DefineShape3, 9 x PlaceObject2 — no bitmaps, no scripts, no sprites, see
// `tmp/reports/drag-forensics/report.md` §3). Its scarf is painted with two solid fills — the shade
// `#C00B01` on the head/side band and the main `#FF3C2D` on the neck/chest segment — so swapping both
// keeps every frame and pose while changing only the scarf. `resources/pet/Action/MM/**` has no lift
// clip of its own at all (`drag-asset-inventory.tsv`).
//
// Palette source (traceable): the adult female stand-up clip
// `resources/pet/Action/MM/Adult/peaceful/Stand.swf` paints her scarf/bow with `#F097F9` as the main
// fill (6188 px in a 560x560 render) and `#C02BEC` as shading (1343 px, about 4.6:1). The lift clip's
// scarf uses the same two-slot structure, so the swap keeps the light/shade relationship instead of
// flattening it: GG shade `#C00B01` -> MM shade `#C02BEC`, GG main `#FF3C2D` -> MM main `#F097F9`.
// (Why the main fill is `#F097F9` rather than only the shade is recorded in
// tmp/reports/drag-mm-art/report.md §9.4.)
//
// Do not touch these reds, they are not the scarf: `#370000` is the inside of the open mouth,
// `#FF0000` is the tongue highlight/tip, and `#FF9538` / `#D76F31` are the beak and feet.
// `assertPaletteSourced` re-reads that MM clip on every run and refuses to write if a target colour
// is not in its fill palette, or if a source colour is — that keeps the table honest against the art.
//
// The output is written uncompressed (FWS) on purpose: the derivation must produce byte-identical
// results on any Node/zlib build so `--check` and the drift test can compare byte for byte. The
// container costs a few hundred bytes; the source clip is never modified.
//
// Usage:
//   node scripts/derive-mm-drag.mjs           # write resources/pet/Action/derived/MM-drag.swf
//   node scripts/derive-mm-drag.mjs --check   # exit 1 when the file is missing or differs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RESOURCES = join(ROOT, 'resources')

/** Source clip, relative to `resources/`. */
export const SOURCE = 'pet/Action/drag.swf'
/** Derived clip, relative to `resources/`. */
export const OUTPUT = 'pet/Action/derived/MM-drag.swf'
/** Female stand-up clip used to prove where every target colour comes from, relative to `resources/`. */
export const PALETTE_SOURCE = 'pet/Action/MM/Adult/peaceful/Stand.swf'

/**
 * Solid-fill palette swap, `[red, green, blue]` -> `[red, green, blue]`; alpha is preserved.
 * Both GG scarf slots map to their female counterparts, preserving the light/shade structure:
 * `#C00B01` (head/side band shade) -> `#C02BEC`, `#FF3C2D` (neck/chest segment main) -> `#F097F9`.
 * `#F097F9` is the main scarf/bow fill of the clip named by `PALETTE_SOURCE` (6188 px vs 1343 px of
 * the `#C02BEC` shading in a 560x560 render).
 * The mouth (`#370000`), tongue highlight (`#FF0000`), beak and feet (`#FF9538`, `#D76F31`) are not
 * in this table on purpose.
 */
export const PALETTE = [
  { from: [192, 11, 1], to: [192, 43, 236], note: 'GG scarf shade -> MM scarf shade' },
  { from: [255, 60, 45], to: [240, 151, 249], note: 'GG scarf main (neck/chest) -> MM scarf main' },
]

const BITMAP_TAGS = new Set([6, 8, 20, 21, 35, 36, 90])
const SCRIPT_TAGS = new Set([12, 59, 82])
const MORPH_TAGS = new Set([46, 84])
const SHAPE_TAGS = new Set([2, 22, 32, 83])
const TAG_SPRITE = 39

const hex = ([r, g, b]) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
const sameColour = (colour, target) => colour[0] === target[0] && colour[1] === target[1] && colour[2] === target[2]

/** Decompress (CWS) or pass through (FWS) a SWF and return its tag stream plus the 8-byte header facts. */
function readSwf(bytes) {
  if (bytes.length < 8) throw new Error(`not a SWF: ${bytes.length} bytes`)
  const signature = bytes.subarray(0, 3).toString('latin1')
  const version = bytes[3]
  const fileLength = bytes.readUInt32LE(4)
  let body
  if (signature === 'FWS') body = bytes.subarray(8)
  else if (signature === 'CWS') body = inflateSync(bytes.subarray(8))
  else if (signature === 'ZWS') throw new Error('LZMA-compressed SWFs are not supported')
  else throw new Error(`unknown SWF signature ${JSON.stringify(signature)}`)
  if (body.length + 8 !== fileLength) {
    throw new Error(`truncated SWF: header says ${fileLength} bytes, body is ${body.length + 8}`)
  }
  return { signature, version, body }
}

/** Read `count` bits of a bit-packed stream starting at `bit`. */
const readBits = (buf, bit, count) => {
  let value = 0
  for (let i = 0; i < count; i++) {
    const index = bit + i
    const byte = buf[index >> 3]
    if (byte === undefined) throw new Error('bit stream out of bounds')
    value = (value << 1) | ((byte >> (7 - (index & 7))) & 1)
  }
  return value
}

/** Byte offset just past a RECT that starts at byte `start`. */
function rectEnd(buf, start) {
  const nBits = readBits(buf, start * 8, 5)
  return Math.ceil((start * 8 + 5 + 4 * nBits) / 8)
}

/** Byte offset just past a MATRIX that starts at byte `start`. */
function matrixEnd(buf, start) {
  let bit = start * 8
  if (readBits(buf, bit, 1)) {
    const n = readBits(buf, bit + 1, 5)
    bit += 6 + 2 * n
  } else bit += 1
  if (readBits(buf, bit, 1)) {
    const n = readBits(buf, bit + 1, 5)
    bit += 6 + 2 * n
  } else bit += 1
  const n = readBits(buf, bit, 5)
  bit += 5 + 2 * n
  return Math.ceil(bit / 8)
}

/** Byte offset just past a GRADIENT (and its focal point, when `focal`) starting at byte `start`. */
function gradientEnd(buf, start, rgba, focal) {
  const p = start
  const flags = buf[p]
  if (flags === undefined) throw new Error('gradient out of bounds')
  const numGradients = flags & 0x0f
  let end = p + 1 + numGradients * (1 + (rgba ? 4 : 3))
  if (focal) end += 2
  return end
}

/**
 * Solid fill styles of a shape record. Only the fill array is decoded: the derivation rewrites fill
 * colours and never needs line styles or shape records, so an unsupported record there is not a risk.
 * Returns the byte offsets (in `buf`) of each colour's first channel.
 */
function readFillStyles(buf, start, tagCode) {
  const rgba = tagCode === 32 || tagCode === 83
  let p = start
  let count = buf[p++]
  if (count === 0xff) {
    count = buf.readUInt16LE(p)
    p += 2
  }
  const fills = []
  for (let i = 0; i < count; i++) {
    const type = buf[p]
    if (type === 0x00) {
      fills.push({
        offset: p + 1,
        rgba,
        colour: [buf[p + 1], buf[p + 2], buf[p + 3]],
        alpha: rgba ? buf[p + 4] : 255,
      })
      p += 1 + (rgba ? 4 : 3)
    } else if (type === 0x10 || type === 0x12 || type === 0x13) {
      p = gradientEnd(buf, matrixEnd(buf, p + 1), rgba, type === 0x13)
    } else if (type >= 0x40 && type <= 0x43) {
      p = matrixEnd(buf, p + 3) // BitmapId UI16 then a MATRIX
    } else {
      throw new Error(`unsupported fill style type 0x${type.toString(16)} at byte ${p}`)
    }
  }
  return fills
}

/** Iterate tags between `from` and `to`, descending into DefineSprite bodies when asked. */
function* tags(buf, from, to, { sprites = false } = {}) {
  let p = from
  while (p + 2 <= to) {
    const header = buf.readUInt16LE(p)
    p += 2
    const code = header >> 6
    let length = header & 0x3f
    if (length === 0x3f) {
      length = buf.readUInt32LE(p)
      p += 4
    }
    if (p + length > to) throw new Error(`truncated tag ${code} at byte ${p}`)
    yield { code, start: p, length }
    if (sprites && code === TAG_SPRITE) yield* tags(buf, p + 4, p + length, { sprites })
    p += length
    if (code === 0) return
  }
}

/** Byte offset where the root tag stream starts (past the RECT, frame rate and frame count). */
function tagStreamStart(body) {
  const afterRect = rectEnd(body, 0)
  return afterRect + 4
}

/** Every solid fill style in the file (root shapes, plus sprite bodies when `sprites`). */
export function solidFills(swf, { sprites = false } = {}) {
  const { body } = readSwf(swf)
  const fills = []
  for (const tag of tags(body, tagStreamStart(body), body.length, { sprites })) {
    if (!SHAPE_TAGS.has(tag.code)) continue
    const shapeId = body.readUInt16LE(tag.start)
    let p = rectEnd(body, tag.start + 2)
    if (tag.code === 83) p = rectEnd(body, p) + 1 // EdgeBounds then the stroke-flags byte
    for (const fill of readFillStyles(body, p, tag.code)) fills.push({ shapeId, tag: tag.code, ...fill })
  }
  return fills
}

/** `true` when every target colour exists in the MM stand-up palette and no source colour does. */
export function assertPaletteSourced() {
  const path = join(RESOURCES, PALETTE_SOURCE)
  let bytes
  try {
    bytes = readFileSync(path)
  } catch (error) {
    throw new Error(`cannot read the female palette source ${PALETTE_SOURCE}: ${error.message}`)
  }
  const palette = new Set(solidFills(bytes, { sprites: true }).map((fill) => fill.colour.join(',')))
  for (const { from, to } of PALETTE) {
    if (!palette.has(to.join(','))) {
      throw new Error(`target colour ${hex(to)} is not a fill colour of ${PALETTE_SOURCE}`)
    }
    if (palette.has(from.join(','))) {
      throw new Error(`source colour ${hex(from)} also appears in ${PALETTE_SOURCE}; the swap is ambiguous`)
    }
  }
  return palette
}

/**
 * Recolour the shared GG clip for the female adult. Returns the derived SWF bytes and what changed.
 * Throws instead of silently producing a partial result: unknown structure, a palette entry that
 * matches nothing, or an artwork that is no longer pure vector all fail the derivation.
 * `palette` defaults to the shipped `PALETTE`; an explicit one-entry table is only used to render
 * colour alternatives for review and is never written back to the default.
 */
export function deriveMmDrag(source, palette = PALETTE) {
  const { version, body } = readSwf(source)
  const start = tagStreamStart(body)
  for (const tag of tags(body, start, body.length)) {
    if (tag.code === TAG_SPRITE) throw new Error('unexpected DefineSprite: the shared drag clip is pure root-level shapes')
    if (MORPH_TAGS.has(tag.code)) throw new Error(`unexpected morph shape tag ${tag.code}`)
    if (BITMAP_TAGS.has(tag.code)) throw new Error(`unexpected bitmap tag ${tag.code}: the drag clip must stay vector-only`)
    if (SCRIPT_TAGS.has(tag.code)) throw new Error(`unexpected script tag ${tag.code}`)
  }
  const fills = solidFills(source)
  const out = Buffer.from(body)
  const replaced = []
  for (const { from, to } of palette) {
    const hits = fills.filter((fill) => fill.alpha === 255 && sameColour(fill.colour, from))
    if (hits.length === 0) {
      throw new Error(`palette entry ${hex(from)} -> ${hex(to)} matched no fill style in ${SOURCE}`)
    }
    for (const hit of hits) {
      out[hit.offset] = to[0]
      out[hit.offset + 1] = to[1]
      out[hit.offset + 2] = to[2]
    }
    replaced.push({ from, to, count: hits.length })
  }
  const header = Buffer.alloc(8)
  header.write('FWS', 0, 'latin1') // uncompressed: deterministic bytes across Node/zlib builds
  header[3] = version
  header.writeUInt32LE(out.length + 8, 4)
  return { buffer: Buffer.concat([header, out]), replaced }
}

function main(argv) {
  const check = argv.includes('--check')
  const unknown = argv.filter((arg) => arg !== '--check')
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(' ')}`)
  let source
  try {
    source = readFileSync(join(RESOURCES, SOURCE))
  } catch (error) {
    throw new Error(`cannot read the source clip ${SOURCE}: ${error.message}`)
  }
  assertPaletteSourced()
  const { buffer, replaced } = deriveMmDrag(source)
  const outPath = join(RESOURCES, OUTPUT)
  const summary = replaced.map(({ from, to, count }) => `${hex(from)} -> ${hex(to)} x${count}`).join(', ')
  if (check) {
    let disk
    try {
      disk = readFileSync(outPath)
    } catch (error) {
      throw new Error(`${OUTPUT} is missing: ${error.message}`)
    }
    if (!disk.equals(buffer)) {
      throw new Error(`${OUTPUT} is stale: ${disk.length} bytes on disk, ${buffer.length} bytes derived (${summary})`)
    }
    console.log(`derive-mm-drag: up to date (${buffer.length} bytes; ${summary})`)
    return
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, buffer)
  console.log(`derive-mm-drag: wrote ${OUTPUT} (${buffer.length} bytes; ${summary})`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`derive-mm-drag: ${error.message}`)
    process.exit(1)
  }
}
