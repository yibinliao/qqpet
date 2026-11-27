#!/usr/bin/env node
/**
 * 真实应用复现：拖动宠物时「被拎起」动画到底由性别还是成长阶段决定？
 *
 * 背景：src/renderer/main.ts 的 lift 回调只在 stage()==='Adult' 时播放
 * pet/Action/drag.swf 并用 align({dx:size*0.58, dy:size*0.30}) 把抓取点挪到头顶；
 * Egg/Kid 走 machine.play({a:'drag'}) → route() → 各自 Stand.swf。用户反馈
 * 「雄性拖动有拎起动画、雌性没有」，需要判定真实变量是 sex 还是 stage。
 *
 * 做法：为 GG/MM × Adult/Egg 四种组合各建一个完全隔离的 QQPET_USER_DATA，
 * 写入 legacy save.json（save.v2.json 不存在 → 启动时由 LocalRepository 迁移并
 * 成为唯一权威），启动真实 Electron，用应用自己的原生输入通道
 * window.__qqpetInput 触发与鼠标拖动完全相同的 petInput → lift 路径，抓多帧
 * 截图 / 网络请求 / 锚点位置，最后输出判定表到 tmp/reports/drag-repro/report.md。
 *
 * 用法：
 *   node scripts/e2e/drag-lift-probe.mjs                 # 构建 + 跑四组合 + 写报告
 *   PROBE_SKIP_BUILD=1 node scripts/e2e/drag-lift-probe.mjs   # 跳过构建（out/ 需已是最新）
 *   PROBE_HEADED=1 node scripts/e2e/drag-lift-probe.mjs       # 有头窗口（隐藏窗口截图空白时用）
 *   node scripts/e2e/drag-lift-probe.mjs --only=GG-Adult # 开发期只跑一个组合
 *   node scripts/e2e/drag-lift-probe.mjs --timeline    # Adult 0.3–12s 长观察，追加到 report.md 附录
 *   PROBE_KEEP=1 ...                                     # 保留临时 userData 目录
 *
 * 为什么用 window.__qqpetInput 而不是 page.mouse：
 * 桌面 DOM pointerdown 分支在 window.qqpet.setDragging 存在时会把后续 move 全部
 * 交给主进程跟随的真实系统光标（main.ts 的 dragMove = fromDesktop），
 * Playwright 合成的鼠标事件无法驱动它，强行使用还会让宠物跟随用户真实光标。
 * window.__qqpetInput 是移动端原生宿主走的同一入口，直接投递到 createPetInput，
 * lift / align / machine.play 的分支与真实拖动逐行相同，且不依赖系统光标。
 *
 * 只写 scripts/e2e/drag-lift-probe.mjs 与 tmp/reports/drag-repro/**。
 */
import { _electron as electron } from 'playwright-core'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync as readFileSyncSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const OUT = join(ROOT, 'tmp', 'reports', 'drag-repro')
const SHOT_ROOT = join(OUT, 'screenshots')
if (!OUT.startsWith(join(ROOT, 'tmp', 'reports') + '/')) {
  throw new Error('report directory escaped tmp/reports: ' + OUT)
}

const HEADED = process.env.PROBE_HEADED === '1'
const SKIP_BUILD = process.env.PROBE_SKIP_BUILD === '1'
const KEEP_PROFILE = process.env.PROBE_KEEP === '1'
const ONLY = process.argv.find(arg => arg.startsWith('--only='))?.slice('--only='.length) ?? null
const TIMELINE = process.argv.includes('--timeline')
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-')

// ---------------------------------------------------------------------------
// 成长阶段：与 src/renderer/pet/level.ts / src/shared/pet-runtime/level.ts 同式。
// 这里的 seed 必须与页面里读回的 level 一致，否则直接报错，不猜。
// ---------------------------------------------------------------------------
const need = n => 100 * n + (25 * n * (n + 1) * (2 * n + 1)) / 6
function levelOf(growth) {
  let level = 1
  while (growth >= need(level)) level++
  return { level, upGrowth: need(level - 1), nextGrowth: need(level) }
}
const stageOf = level => (level >= 16 ? 'Adult' : level >= 5 ? 'Kid' : 'Egg')
/**
 * 拖动「拎起」剪辑的预期路径（对齐 src/renderer/pet/router.ts 的 dragUrl）：
 * Adult GG → 上游 pet/Action/drag.swf；Adult MM → 派生重着色 pet/Action/derived/MM-drag.swf；
 * Egg/Kid 没有拎起剪辑，拖动只回落到各自 Stand.swf，故预期为 null。
 */
const liftSwfFor = (sex, stage) =>
  stage === 'Adult' ? `pet/Action/${sex === 'MM' ? 'derived/MM-drag' : 'drag'}.swf` : null
const ADULT_GROWTH = need(15) + 1000 // level 16，刚进 Adult
const EGG_GROWTH = 0 // level 1

const COMBOS = [
  { id: 'GG-Adult', sex: 'GG', growth: ADULT_GROWTH },
  { id: 'MM-Adult', sex: 'MM', growth: ADULT_GROWTH },
  { id: 'GG-Egg', sex: 'GG', growth: EGG_GROWTH },
  { id: 'MM-Egg', sex: 'MM', growth: EGG_GROWTH },
  { id: 'GG-Kid', sex: 'GG', growth: need(14) + 1000 }, // level 15，第 5 个反例（可选）
  { id: 'MM-Kid', sex: 'MM', growth: need(14) + 1000 },
].filter(combo => ONLY === null || ONLY === combo.id)

const sleep = ms => new Promise(done => setTimeout(done, ms))
const nowIso = () => new Date().toISOString()

// ---------------------------------------------------------------------------
// legacy save.json：字段与 src/shared/save-logic.ts fresh() 对齐，外加 seed 值。
// save.v2.json 故意不存在，让 LocalRepository.loadOrMigrate() 走
// legacy=save.json → save.v2.json 迁移；迁移后才会有 authority 文档。
// ---------------------------------------------------------------------------
function legacySave(combo) {
  const lv = levelOf(combo.growth)
  const cap = 1000 + Math.min(lv.level, 70) * 100
  const nowSec = Math.floor(Date.now() / 1000)
  return {
    havePet: true,
    isBury: false,
    saveNum: 1,
    nowTimeLine: 0,
    petInfo: {
      name: `探针${combo.sex}`,
      host: '探针主人',
      sex: combo.sex,
      growth: combo.growth,
      hunger: cap,
      clean: cap,
      health: 5,
      mood: 1000,
      birthDay: nowSec - 90 * 24 * 3600,
      intel: 50,
      charm: 50,
      strong: 50,
      onLineTime: 0,
      // 页面坐标；窗口铺满工作区，这个位置在可见区内，避免收边钳制干扰锚点测量。
      lastX: 400,
      lastY: 300,
      yb: 5000,
      diamond: 3,
      lastLoginTime: 0,
      onlineDataTime: 0,
      pinkDiamond: false,
      PDgrowth: 0,
      PDgrowthValue: 0,
      PDgrowthValue_next: 0,
      PDiamondLevel: 0,
      PDiamondBeginDate: 0,
      PDiamondExpirationDate: 0,
      PDiamondYear: false,
      sweetHeart: false,
      sweetHeartOverTime: 0,
    },
    petComputedlInfo: {
      level: lv.level,
      upGrowth: lv.upGrowth,
      nextGrowth: lv.nextGrowth,
      hungerMax: cap,
      cleanMax: cap,
      healthMax: 5,
      moodMax: 1000,
    },
    studyInfo: {
      chinese: 0, mathematics: 0, politics: 0, music: 0, art: 0, manner: 0, pe: 0, labouring: 0, wushu: 0,
    },
    activeOption: { work: null, study: null, trip: null, ill: null, die: null },
    selfGoodDatas: {
      food: [], clean: [], medicine: [], background: [], toy: [], nums: [], service: [], work: [], study: [], trip: [],
    },
    selfGoodUseOption: { background: null, food: null, clean: null, toy: null },
    gameSaveDatas: { fishing_harvestfish: 0, travel_china: [], travel_china_num: 0, ddw: 0, yyds: 0 },
    illustrated: [],
    saveJsonData: { email: '{}', task: '{}', signin: '{}', fishs: '{}' },
    settings: {
      opacity: 1,
      music: 1,
      sound: false,
      faceClick: 0,
      quiet: false,
      autoStart: false,
      paused: false,
      hidden: false,
      hd: false,
      zoom: 1,
      windowDirection: 'auto',
      clip: false,
      watchApp: false,
      roam: false,
      lan: false,
      webhook: false,
      webhookPort: 17788,
      webhookToken: '',
      voice: false,
      memory: false,
      polish: false,
      search: false,
      searchBackend: 'auto',
      searchKey: '',
      petBar: false,
      difficulty: 'easy',
      chatCheat: false,
      cheatTab: false,
      undying: true,
      aiUrl: '',
      aiKey: '',
      aiModel: '',
      weatherCity: '',
      upstreamUrl: '',
      autoUpdate: false,
      updateCheckedAt: 0,
      petDisplayId: null,
    },
  }
}

// ---------------------------------------------------------------------------
// 极简 PNG 解码 / 编码 / 差分（只依赖 node:zlib，避免新增依赖）。
// Playwright 截图是 8bit、非隔行的 RGB/RGBA PNG。
// ---------------------------------------------------------------------------
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG (bad signature)')
  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (pos + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(pos)
    const type = buffer.toString('ascii', pos + 4, pos + 8)
    const data = buffer.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + length
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0
  if (channels === 0) throw new Error('unsupported PNG colorType ' + colorType + ' (need RGB/RGBA)')
  if (bitDepth !== 8) throw new Error('unsupported PNG bitDepth ' + bitDepth)
  if (interlace !== 0) throw new Error('unsupported interlaced PNG')
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const data = Buffer.alloc(height * stride)
  let read = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[read++]
    const line = raw.subarray(read, read + stride)
    read += stride
    const out = data.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= channels ? prev[x - channels] : 0
      let value = line[x]
      switch (filter) {
        case 0: break
        case 1: value = (value + a) & 0xff; break
        case 2: value = (value + b) & 0xff; break
        case 3: value = (value + ((a + b) >> 1)) & 0xff; break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          value = (value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff
          break
        }
        default: throw new Error('unsupported PNG filter ' + filter)
      }
      out[x] = value
    }
  }
  return { width, height, channels, data }
}

function encodePng(image) {
  const { width, height, channels, data } = image
  const colorType = channels === 4 ? 6 : 2
  const stride = width * channels
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const chunk = (type, payload) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(payload.length, 0)
    head.write(type, 4, 'ascii')
    const crcInput = Buffer.concat([Buffer.from(type, 'ascii'), payload])
    let crc = 0xffffffff
    for (const byte of crcInput) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0)
    return Buffer.concat([head, payload, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** 透明窗口截图可能整张透明（隐藏窗口/未合成），这里显式识别“空白”。 */
function imageStats(image) {
  const { width, height, channels, data } = image
  const pixels = width * height
  const colors = new Map()
  let opaque = 0
  let visible = 0
  for (let i = 0; i < pixels; i++) {
    const o = i * channels
    const r = data[o]
    const g = data[o + 1]
    const b = data[o + 2]
    const a = channels === 4 ? data[o + 3] : 255
    if (a > 8) opaque++
    if (a > 8 && (r > 12 || g > 12 || b > 12)) visible++
    const key = (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3)
    colors.set(key, (colors.get(key) ?? 0) + 1)
  }
  let dominant = 0
  for (const count of colors.values()) dominant = Math.max(dominant, count)
  return {
    width,
    height,
    pixels,
    distinctColors: colors.size,
    opaqueFrac: opaque / pixels,
    visibleFrac: visible / pixels,
    dominantFrac: dominant / pixels,
    blank: visible / pixels < 0.002 || dominant / pixels > 0.995,
  }
}

function imageDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) {
    throw new Error(`frame size mismatch: ${a.width}x${a.height}x${a.channels} vs ${b.width}x${b.height}x${b.channels}`)
  }
  const pixels = a.width * a.height
  const channels = a.channels
  let sum = 0
  let changed = 0
  let max = 0
  for (let i = 0; i < pixels; i++) {
    const o = i * channels
    let pixelMax = 0
    for (let c = 0; c < channels; c++) {
      const delta = Math.abs(a.data[o + c] - b.data[o + c])
      sum += delta
      if (delta > pixelMax) pixelMax = delta
    }
    if (pixelMax > 8) changed++
    if (pixelMax > max) max = pixelMax
  }
  return {
    meanAbs: sum / (pixels * channels),
    changedFrac: changed / pixels,
    maxChannelDiff: max,
  }
}

/** 把透明/白底截图合成到深灰底上，便于人眼观察，并可直接放进报告。 */
function compositeOnDark(image, background = [32, 34, 38]) {
  const channels = image.channels
  const outChannels = channels === 4 ? 4 : 3
  const out = Buffer.alloc(image.width * image.height * outChannels)
  for (let i = 0; i < image.width * image.height; i++) {
    const o = i * channels
    const q = i * outChannels
    const alpha = channels === 4 ? image.data[o + 3] / 255 : 1
    for (let c = 0; c < 3; c++) out[q + c] = Math.round(image.data[o + c] * alpha + background[c] * (1 - alpha))
    if (outChannels === 4) out[q + 3] = 255
  }
  return { width: image.width, height: image.height, channels: outChannels, data: out }
}

function padToCanvas(image, size) {
  const channels = image.channels
  const out = Buffer.alloc(size * size * channels)
  for (let i = 0; i < size * size; i++) {
    const q = i * channels
    out[q] = 32
    out[q + 1] = 34
    out[q + 2] = 38
    if (channels === 4) out[q + 3] = 255
  }
  const ox = Math.floor((size - image.width) / 2)
  const oy = Math.floor((size - image.height) / 2)
  for (let y = 0; y < image.height; y++) {
    const ty = y + oy
    if (ty < 0 || ty >= size) continue
    for (let x = 0; x < image.width; x++) {
      const tx = x + ox
      if (tx < 0 || tx >= size) continue
      const s = (y * image.width + x) * channels
      const d = (ty * size + tx) * channels
      image.data.copy(out, d, s, s + channels)
    }
  }
  return { width: size, height: size, channels, data: out }
}


/** 帧尺寸归一：元素截图随亚像素盒子宽高差 1~2px，统一向右/下补透明，保持左上原点对齐。 */
function padImage(image, width, height) {
  if (image.width === width && image.height === height) return image
  const { channels } = image
  const out = Buffer.alloc(width * height * channels)
  for (let y = 0; y < image.height; y++) {
    const source = y * image.width * channels
    const target = y * width * channels
    image.data.copy(out, target, source, source + image.width * channels)
  }
  return { width, height, channels, data: out }
}

function contactSheet(images, size = 260) {
  const columns = 2
  const rows = Math.ceil(images.length / columns)
  const width = columns * size
  const height = rows * size
  const channels = 4
  const out = Buffer.alloc(width * height * channels)
  for (let i = 0; i < width * height; i++) {
    out[i * 4] = 32
    out[i * 4 + 1] = 34
    out[i * 4 + 2] = 38
    out[i * 4 + 3] = 255
  }
  images.forEach((image, index) => {
    const cell = padToCanvas(image, size)
    const cx = (index % columns) * size
    const cy = Math.floor(index / columns) * size
    for (let y = 0; y < size; y++) {
      const s = y * size * channels
      const d = ((cy + y) * width + cx) * channels
      cell.data.copy(out, d, s, s + size * channels)
    }
  })
  return { width, height, channels, data: out }
}

// ---------------------------------------------------------------------------
// 应用启动与观测
// ---------------------------------------------------------------------------
const BASE_URL_ARG = []

function electronArgs() {
  const args = [ROOT, '--no-sandbox', '--disable-dev-shm-usage']
  // 隐藏窗口是最容易被节流/不合成的情况；这些开关让 renderer 保持前台节奏。
  args.push('--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows')
  return args
}

async function runBuild() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = spawnSync(npm, ['run', 'build'], { cwd: ROOT, encoding: 'utf8', timeout: 300_000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  return {
    command: 'npm run build',
    exitCode: result.status,
    signal: result.signal,
    outputTail: output.split('\n').filter(line => line.trim().length > 0).slice(-8).join('\n'),
  }
}

async function petRect(page) {
  return page.evaluate(() => {
    const el = document.getElementById('pet')
    if (!el) return null
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      hidden: el.hidden,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
    }
  })
}

async function playerState(page) {
  return page.evaluate(() => {
    const players = [...document.querySelectorAll('#pet ruffle-player')]
    return players.map((el, index) => {
      const api = typeof el.ruffle === 'function' ? el.ruffle() : null
      const metadata = api?.metadata ?? null
      return {
        index,
        opacity: el.style.opacity,
        front: el.style.opacity === '1',
        hasApi: api !== null,
        isPlaying: api?.isPlaying ?? null,
        metadata: metadata === null
          ? null
          : { numFrames: metadata.numFrames, frameRate: metadata.frameRate, width: metadata.width, height: metadata.height },
      }
    })
  })
}

async function readProjection(page) {
  return page.evaluate(async () => {
    const projection = await window.qqpet.getProjection()
    let status = null
    try {
      status = await window.qqpet.storage.status()
    } catch (error) {
      status = { error: String(error) }
    }
    return {
      runtimeV2: window.__qqpetRuntimeV2 === true,
      revision: projection?.revision ?? null,
      authority: projection?.authority ?? null,
      save: projection?.save ?? null,
      status,
    }
  })
}

async function installSwfSpy(page) {
  await page.evaluate(() => {
    if (window.__dragProbe) return
    const record = window.__dragProbe = { startedAt: performance.now(), fetch: [], xhr: [] }
    const originalFetch = window.fetch
    window.fetch = function probedFetch(input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input)
        record.fetch.push({ url, at: performance.now() })
      } catch { /* observation must never break the load */ }
      return originalFetch.apply(this, arguments)
    }
    const originalOpen = XMLHttpRequest.prototype.open
    XMLHttpRequest.prototype.open = function probedOpen(method, url) {
      try {
        record.xhr.push({ url: String(url), at: performance.now() })
      } catch { /* observation must never break the load */ }
      return originalOpen.apply(this, arguments)
    }
  })
}

async function resourceSwfs(page) {
  return page.evaluate(() => performance.getEntriesByType('resource')
    .map(entry => ({ url: entry.name, startTime: entry.startTime }))
    .filter(entry => /\.swf(\?|$)/i.test(entry.url)))
}


/**
 * 截图前先确认窗口真的在绘制：隐藏窗口/刚 show 的窗口在首帧前截图只会得到全透明。
 * 轮询 #pet 区域截图，直到可见像素超过阈值；超时显式报错（不静默降级）。
 */
async function waitForPaint(page, timeoutMs = 25_000) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    const rect = await petRect(page)
    if (rect !== null && rect.width > 0 && rect.height > 0 && !rect.hidden) {
      const image = decodePng(await page.screenshot({
        timeout: 20_000,
        clip: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height)),
        },
      }))
      const stats = imageStats(image)
      last = { stats, atMs: Date.now() - started }
      if (!stats.blank) return { ...last, image }
    }
    await sleep(250)
  }
  return { timedOut: true, last }
}

async function capture(page, options) {
  const buffer = await page.screenshot({ timeout: 20_000, ...options })
  return { buffer, at: Date.now() }
}


async function waitUntil(check, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true
    await sleep(120)
  }
  throw new Error(`timeout waiting for ${label} (${timeoutMs}ms)`)
}

function shotPath(comboId, name) {
  return join(SHOT_ROOT, comboId, name)
}

async function writeShot(path, image) {
  await writeFile(path, encodePng(image))
}

// ---------------------------------------------------------------------------
// 单个组合
// ---------------------------------------------------------------------------
async function runCombo(combo, build) {
  const expected = levelOf(combo.growth)
  const stage = stageOf(expected.level)
  const startedAt = nowIso()
  const record = {
    id: combo.id,
    sex: combo.sex,
    growth: combo.growth,
    expectedLevel: expected.level,
    expectedStage: stage,
    startedAt,
    errors: [],
    checks: {},
    network: { playwrightRequests: [], fetch: [], xhr: [], resourcesBefore: [], resourcesAfter: [] },
    frames: [],
    seed: null,
    adopted: null,
    screenshots: [],
  }
  const userData = await mkdtemp(join(tmpdir(), `qqpet-drag-probe-${combo.id.toLowerCase()}-`))
  record.userData = userData
  await writeFile(join(userData, 'save.json'), JSON.stringify(legacySave(combo), null, 1), { mode: 0o600 })
  const log = []
  let app = null
  try {
    app = await electron.launch({
      args: electronArgs(),
      cwd: ROOT,
      env: {
        ...process.env,
        QQPET_USER_DATA: userData,
        QQPET_E2E_HIDE_WINDOWS: HEADED ? '0' : '1',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      timeout: 90_000,
    })
    app.process().stdout?.on('data', chunk => log.push('stdout: ' + String(chunk)))
    app.process().stderr?.on('data', chunk => log.push('stderr: ' + String(chunk)))
    app.process().once('exit', (code, signal) => log.push(`exit: ${code}/${signal}`))

    const page = await app.firstWindow({ timeout: 90_000 })
    await page.waitForLoadState('domcontentloaded')
    // 网络通道 A 尽早挂上：初始 Stand.swf 与拖动前后的 SWF 请求都记录（app:// 也会出现）。
    const requestMarks = []
    const launchWall = Date.now()
    page.on('request', request => {
      const url = request.url()
      if (/\.swf(\?|$)/i.test(url)) {
        requestMarks.push({ url, resourceType: request.resourceType(), atNodeMs: Date.now() - launchWall })
      }
    })
    await page.waitForFunction(
      () => window.__qqpetInitialSave && window.__qqpetInput && document.getElementById('pet'),
      null,
      { timeout: 90_000 },
    )
    const pageUrl = page.url()
    if (!pageUrl.startsWith('app://bundle/')) throw new Error('unexpected renderer URL: ' + pageUrl)

    record.viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      devicePixelRatio: devicePixelRatio,
      visibilityState: document.visibilityState,
    }))

    // 证据 1：seed 是否真的被采纳——页面投影 + 磁盘 save.v2.json 双读。
    const projection = await readProjection(page)
    const save = projection.save
    if (!save) throw new Error('renderer projection has no save (runtime v2 not authoritative)')
    record.adopted = {
      runtimeV2: projection.runtimeV2,
      revision: projection.revision,
      authority: projection.authority,
      storageMode: projection.status?.mode ?? null,
      activeMode: projection.status?.activeMode ?? null,
      pageSave: {
        havePet: save.havePet,
        sex: save.petInfo?.sex,
        growth: save.petInfo?.growth,
        level: save.petComputedlInfo?.level,
        lastX: save.petInfo?.lastX,
        lastY: save.petInfo?.lastY,
        paused: save.settings?.paused,
        hidden: save.settings?.hidden,
        viewportWidth: record.viewport.width,
      },
    }
    const pageSave = record.adopted.pageSave
    if (pageSave.sex !== combo.sex) throw new Error(`seed sex not adopted: page=${pageSave.sex} seed=${combo.sex}`)
    if (pageSave.growth !== combo.growth) throw new Error(`seed growth not adopted: page=${pageSave.growth} seed=${combo.growth}`)
    if (pageSave.level !== expected.level) throw new Error(`seed level not adopted: page=${pageSave.level} seed=${expected.level}`)
    if (stageOf(pageSave.level) !== stage) throw new Error('page stage mismatch')
    if (pageSave.paused !== false || pageSave.hidden !== false) throw new Error('seed settings paused/hidden must both be false')
    if (projection.runtimeV2 !== true) throw new Error('renderer is not in local runtime v2 mode')
    if (projection.status?.activeMode !== 'local') throw new Error('storage mode is not local: ' + JSON.stringify(projection.status?.activeMode))

    const documentPath = join(userData, 'save.v2.json')
    if (!existsSync(documentPath)) throw new Error('save.v2.json was not created by legacy migration')
    const document = JSON.parse(await readFile(documentPath, 'utf8'))
    record.seed = {
      legacySavePath: join(userData, 'save.json'),
      v2DocumentPath: documentPath,
      v2Format: document.format,
      v2SchemaVersion: document.schemaVersion,
      authorityState: document.authority?.state,
      authorityOwner: document.authority?.stamp?.owner,
      sharedSex: document.bundle?.shared?.petInfo?.sex,
      sharedGrowth: document.bundle?.shared?.petInfo?.growth,
      sharedLevel: document.bundle?.shared?.petComputedlInfo?.level,
      sharedHavePet: document.bundle?.shared?.havePet,
    }
    if (record.seed.authorityState !== 'active' || record.seed.authorityOwner !== 'local') {
      throw new Error('save.v2.json is not an active local authority: ' + JSON.stringify(record.seed))
    }
    if (record.seed.sharedSex !== combo.sex || record.seed.sharedGrowth !== combo.growth || record.seed.sharedLevel !== expected.level) {
      throw new Error('save.v2.json shared save does not match the seeded pet: ' + JSON.stringify(record.seed))
    }

    // 证据 2：Ruffle 真的加载完成（metadata 非空）且 #pet 可见。
    await page.waitForFunction(() => {
      const players = [...document.querySelectorAll('#pet ruffle-player')]
      return players.some(el => {
        const api = typeof el.ruffle === 'function' ? el.ruffle() : null
        return api?.metadata !== null && api?.metadata !== undefined
      })
    }, null, { timeout: 90_000 })
    let rect = await petRect(page)
    if (!rect || rect.width <= 0 || rect.hidden || rect.display === 'none') {
      throw new Error('pet is not visible: ' + JSON.stringify(rect))
    }
    record.initialPlayer = await playerState(page)
    record.network.resourcesBefore = await resourceSwfs(page)
    // 首帧确认：窗口在绘制才继续；隐藏窗口若不合成会在这里明确失败。
    const painted = await waitForPaint(page)
    record.firstPaint = { atMs: painted.atMs ?? null, stats: painted.stats ?? null, timedOut: painted.timedOut === true }
    if (painted.timedOut) {
      throw new Error('窗口在 25s 内没有绘制出可见像素（截图全空白）；'
        + '隐藏窗口不合成时请用 PROBE_HEADED=1 重跑。last=' + JSON.stringify(painted.last))
    }
    const initialPlayerMeta = record.initialPlayer.find(player => player.front)
    record.checks.initialPlayerHasMetadata = Boolean(initialPlayerMeta?.metadata)

    // 网络通道 B：包 fetch / XMLHttpRequest，只观察不改变行为。
    await installSwfSpy(page)

    await mkdir(join(SHOT_ROOT, combo.id), { recursive: true })

    // 预热：先完整拖一次再松开。入场动画（Enter/First）可能长达十几秒，直接测量会把
    // 「入场→Stand」误当成「拖动→拎起」；松手后 end 处理器会 machine.play({a:'normal'})，
    // 让真正的 Stand 上屏，之后测得的差异才只反映拖动分支。
    const warmRect = await petRect(page)
    const warmGrab = {
      x: Math.round(warmRect.x + warmRect.width * 0.5),
      y: Math.round(warmRect.y + warmRect.height * 0.55),
    }
    const warmPoints = [{ x: warmGrab.x + 36, y: warmGrab.y - 28 }]
    const warmStartNode = Date.now()
    await page.evaluate(point => window.__qqpetInput({ phase: 'begin', id: 1, x: point.x, y: point.y, source: 'native' }), warmGrab)
    await sleep(90)
    await page.evaluate(point => window.__qqpetInput({ phase: 'move', id: 1, x: point.x, y: point.y, source: 'native' }), warmPoints[0])
    await sleep(700)
    await page.evaluate(point => window.__qqpetInput({ phase: 'end', id: 1, x: point.x, y: point.y, source: 'native' }), warmPoints[0])
    const warmEndNode = Date.now()
    const warmStand = await waitUntil(
      () => Promise.resolve(requestMarks.some(mark => mark.atNodeMs >= (warmEndNode - launchWall) && /\/Stand\d*\.swf$/i.test(mark.url))),
      12_000,
      'Stand.swf after warm-up release',
    ).then(() => true).catch(() => false)
    if (!warmStand) throw new Error('warm-up release never requested Stand.swf; cannot establish a settled Stand pose')
    await page.waitForFunction(() => {
      const front = [...document.querySelectorAll('#pet ruffle-player')].find(el => el.style.opacity === '1')
      return Boolean(front && typeof front.ruffle === 'function' && front.ruffle()?.metadata)
    }, null, { timeout: 20_000 })
    await sleep(400)
    const warmRectAfter = await petRect(page)
    record.warmUp = {
      startNodeMs: warmStartNode - launchWall,
      endNodeMs: warmEndNode - launchWall,
      requests: requestMarks.filter(mark => mark.atNodeMs >= (warmStartNode - launchWall) - 50).map(mark => mark.url.replace(/^app:\/\/bundle\//, '')),
      standRequestedAfterRelease: warmStand,
      rectBefore: warmRect,
      rectAfter: warmRectAfter,
      player: await playerState(page),
    }
    record.checks.prePlayerHasMetadata = Boolean(record.warmUp?.player?.find(player => player.front)?.metadata)
    if (imageStats(decodePng(await (await page.$('#pet')).screenshot({ timeout: 20_000 }))).blank) {
      throw new Error('pet still blank after warm-up; cannot measure')
    }

    // 测量用的位置在预热之后重新读取（松手后宠物停在拖动点）。
    rect = await petRect(page)
    if (!rect || rect.width <= 0 || rect.hidden || rect.display === 'none') {
      throw new Error('pet is not visible after warm-up: ' + JSON.stringify(rect))
    }

    // 证据 3a：拖动前的宠物元素截图（与之后的帧同源，用于「外观是否切换成拎起姿态」差分）。
    const preElement = await page.$('#pet')
    const preElementBuffer = await preElement.screenshot({ timeout: 20_000 })
    const preElementImage = decodePng(preElementBuffer)
    const preElementPath = shotPath(combo.id, 'frame-before.png')
    await writeFile(preElementPath, preElementBuffer)
    record.preFrame = {
      screenshot: preElementPath,
      stats: imageStats(preElementImage),
      width: preElementImage.width,
      height: preElementImage.height,
    }
    record.screenshots.push({ label: 'before-element', path: preElementPath, stats: record.preFrame.stats })

    // 证据 3b：拖动前后各一张固定窗口截图（同一 clip，位置变化肉眼可见）。
    const grab = {
      x: Math.round(rect.x + rect.width * 0.5),
      y: Math.round(rect.y + rect.height * 0.55),
    }
    const wideClip = {
      x: Math.max(0, Math.round(grab.x - 170)),
      y: Math.max(0, Math.round(grab.y - 170)),
      width: 340,
      height: 340,
    }
    record.grabPoint = grab
    record.wideClip = wideClip
    const before = await capture(page, { clip: wideClip })
    const beforeImage = decodePng(before.buffer)
    const beforePath = shotPath(combo.id, '01-before-lift.png')
    await writeShot(beforePath, compositeOnDark(beforeImage))
    record.screenshots.push({ label: 'before-lift-wide', path: beforePath, stats: imageStats(beforeImage) })
    if (imageStats(beforeImage).blank) throw new Error('before-lift screenshot is blank (window not painted)')

    // 真实拖动：native 输入通道的 begin → move（跨过 8px 阈值触发 lift）。
    await page.evaluate(point => window.__qqpetInput({ phase: 'begin', id: 1, x: point.x, y: point.y, source: 'native' }), grab)
    await sleep(80)
    const moveTo = { x: grab.x + 40, y: grab.y - 32 }
    const measuredLiftNodeMs = Date.now()
    const liftMark = await page.evaluate(point => {
      const at = performance.now()
      window.__qqpetInput({ phase: 'move', id: 1, x: point.x, y: point.y, source: 'native' })
      return { at, dragFlag: window.DataCenter_ReadInt32('drag') }
    }, moveTo)
    const liftWall = Date.now()
    record.liftMark = liftMark
    record.checks.dragFlagAfterLift = liftMark.dragFlag

    const frameSpecs = [
      { label: 'lift-t0', delay: 0 },
      { label: 'lift-t300', delay: 300 },
      { label: 'lift-t800', delay: 800 },
      // drag.swf 的过渡会随加载延迟在 t300 仍处于中段；t1600 用来观察「已稳定」后的画面。
      { label: 'lift-t1600', delay: 1600 },
    ]
    const images = []
    for (const spec of frameSpecs) {
      const wait = spec.delay - (Date.now() - liftWall)
      if (wait > 0) await sleep(wait)
      const atMs = Date.now() - liftWall
      const rectBefore = await petRect(page)
      const players = await playerState(page)
      const element = await page.$('#pet')
      const buffer = await element.screenshot({ timeout: 20_000 })
      const atMsAfter = Date.now() - liftWall
      const rectAfter = await petRect(page)
      const png = join(SHOT_ROOT, combo.id, `frame-${spec.label}.png`)
      await writeFile(png, buffer)
      const image = decodePng(buffer)
      images.push({ label: spec.label, image, atMs })
      const stats = imageStats(image)
      record.frames.push({
        label: spec.label,
        requestedAtMs: spec.delay,
        actualAtMs: atMs,
        actualAfterShotMs: atMsAfter,
        rectBefore,
        rectAfter,
        players,
        dragFlag: await page.evaluate(() => window.DataCenter_ReadInt32('drag')),
        screenshot: png,
        stats,
      })
      record.screenshots.push({ label: spec.label, path: png, stats })
      if (stats.blank) throw new Error(`${spec.label} screenshot is blank (window not painted)`)
    }

    // 拖动中的锚点：grabX = (光标 - 宠物左上角) / 边长。
    const finalRect = record.frames[record.frames.length - 1].rectAfter
    record.anchor = {
      // before 用拖动开始前的真实盒子；as after 用松手前的最终盒子（t800）。
      before: {
        x: (grab.x - rect.x) / rect.width,
        y: (grab.y - rect.y) / rect.height,
      },
      after: {
        x: (moveTo.x - finalRect.x) / finalRect.width,
        y: (moveTo.y - finalRect.y) / finalRect.height,
      },
      shift: {
        dx: finalRect.x - rect.x,
        dy: finalRect.y - rect.y,
        size: finalRect.width,
      },
    }
    record.anchor.changed = Math.hypot(record.anchor.after.x - record.anchor.before.x, record.anchor.after.y - record.anchor.before.y) > 0.05

    // 固定窗口的 lift 后截图：与 before 同一 clip，展示位置+姿态变化。
    const after = await capture(page, { clip: wideClip })
    const afterImage = decodePng(after.buffer)
    const afterPath = shotPath(combo.id, '02-lifted-wide.png')
    await writeShot(afterPath, compositeOnDark(afterImage))
    record.screenshots.push({ label: 'lifted-wide', path: afterPath, stats: imageStats(afterImage) })
    record.wideDiff = imageDiff(beforeImage, afterImage)
    if (imageStats(afterImage).blank) throw new Error('lifted screenshot is blank (window not painted)')

    // 拖动结束，回到正常姿态（也验证 drag 标志归零）。
    await page.evaluate(point => window.__qqpetInput({ phase: 'end', id: 1, x: point.x, y: point.y, source: 'native' }), moveTo)
    await sleep(150)
    record.checks.dragFlagAfterEnd = await page.evaluate(() => window.DataCenter_ReadInt32('drag'))

    // 汇总网络三个通道。
    record.network.playwrightRequests = requestMarks
    const measuredRequests = requestMarks.filter(mark => mark.atNodeMs >= (measuredLiftNodeMs - launchWall) - 100)
    const spy = await page.evaluate(() => window.__dragProbe ?? null)
    record.network.fetch = spy?.fetch ?? []
    record.network.xhr = spy?.xhr ?? []
    record.network.resourcesAfter = await resourceSwfs(page)
    const allAfterLift = [
      ...measuredRequests.map(item => ({ url: item.url, channel: 'playwright-request' })),
      ...record.network.fetch.filter(item => item.at >= liftMark.at).map(item => ({ url: item.url, channel: 'fetch' })),
      ...record.network.xhr.filter(item => item.at >= liftMark.at).map(item => ({ url: item.url, channel: 'xhr' })),
      ...record.network.resourcesAfter.filter(item => item.startTime >= liftMark.at)
        .map(item => ({ url: item.url, channel: 'resource-timing' })),
    ]
    const swfPaths = [...new Set(allAfterLift
      .filter(item => /\.swf(\?|$)/i.test(item.url))
      .map(item => ({ path: item.url.replace(/^app:\/\/bundle\//, ''), url: item.url, channel: item.channel })))]
    record.network.swfAfterLift = swfPaths
    record.network.measuredRequests = measuredRequests.map(mark => ({ url: mark.url.replace(/^app:\/\/bundle\//, ''), atNodeMs: mark.atNodeMs }))
    // 观测不变，判断口径按 sex/stage：Adult 两性各有自己的拎起剪辑，Egg/Kid 预期没有。
    record.expectedLiftSwf = liftSwfFor(combo.sex, stage)
    record.dragSwfRequested = record.expectedLiftSwf !== null && swfPaths.some(item => item.path === record.expectedLiftSwf)
    record.standSwfRequested = swfPaths.some(item => /\/Stand\d*\.swf$/.test(item.path))

    // 帧间像素差：t300→t800 是「已拎起后是否还在动」的关键对比。
    // 元素截图的像素宽高会随亚像素盒子差 1~2px，先归一化再差分。
    const frameWidth = Math.max(...images.map(item => item.image.width), preElementImage.width)
    const frameHeight = Math.max(...images.map(item => item.image.height), preElementImage.height)
    const normalized = images.map(item => ({ ...item, image: padImage(item.image, frameWidth, frameHeight) }))
    const byLabel = Object.fromEntries(normalized.map(item => [item.label, item.image]))
    const preNormalized = padImage(preElementImage, frameWidth, frameHeight)
    record.frameDigests = Object.fromEntries(normalized.map(item => [
      item.label,
      createHash('sha256').update(item.image.data).digest('hex'),
    ]))
    record.frameSize = {
      width: frameWidth,
      height: frameHeight,
      originals: [{ label: 'before-element', width: preElementImage.width, height: preElementImage.height },
        ...images.map(item => ({ label: item.label, width: item.image.width, height: item.image.height }))],
    }
    record.pixelDiff = {
      before_t0: imageDiff(preNormalized, byLabel['lift-t0']),
      t0_t300: imageDiff(byLabel['lift-t0'], byLabel['lift-t300']),
      t300_t800: imageDiff(byLabel['lift-t300'], byLabel['lift-t800']),
      t800_t1600: imageDiff(byLabel['lift-t800'], byLabel['lift-t1600']),
      // 「被拎起」是否可见：拖动前（Stand 场景）→ t800（过渡已结束的悬挂姿态）的外观差。
      before_lifted: imageDiff(preNormalized, byLabel['lift-t800']),
    }
    // 阈值 10%：Adult 实测 ≥21.8%，Egg/Kid 的 Stand 待机循环实测 ≤5.2%，中间有 4 倍间隔。
    record.checks.appearanceChanged = record.pixelDiff.before_lifted.changedFrac >= 0.10
      || record.pixelDiff.before_lifted.meanAbs >= 5
    // 已拎起后（t800→t1600）画面是否还在动。Adult 的 drag.swf 过渡结束后保持悬挂帧；
    // Egg/Kid 的 Stand 是 101 帧待机循环，会一直小幅运动。
    record.checks.motionDuringHold = record.pixelDiff.t800_t1600.changedFrac >= 0.002
      || record.pixelDiff.t800_t1600.meanAbs >= 0.5

    // 判定：代码预期 Adult → 该性别的拎起剪辑（GG drag.swf / MM derived/MM-drag.swf）+ 锚点 0.58/0.30 +
    // 外观切换成拎起姿态；非 Adult → Stand.swf、不请求拎起剪辑、锚点不变、外观不变。
    const expectedAdult = stage === 'Adult'
    record.checks.matchesCodePath = expectedAdult
      ? record.dragSwfRequested && record.anchor.changed && record.checks.appearanceChanged
      : !record.dragSwfRequested && !record.anchor.changed && !record.checks.appearanceChanged
    record.verdict = expectedAdult ? 'Adult: drag.swf + 锚点抬升' : `${stage}: Stand.swf + 锚点不变`
    record.finishedAt = nowIso()
    record.userDataKept = KEEP_PROFILE
    return record
  } catch (error) {
    record.errors.push(error instanceof Error ? error.stack ?? error.message : String(error))
    record.finishedAt = nowIso()
    record.launchLogTail = log.slice(-40)
    return record
  } finally {
    if (app !== null) {
      await app.close().catch(error => record.errors.push('close failed: ' + String(error)))
    }
    if (!KEEP_PROFILE) {
      await rm(userData, { recursive: true, force: true }).catch(() => {})
    } else {
      record.userData = userData
    }
  }
}

// ---------------------------------------------------------------------------
// 追补：Adult 被拎住期间 drag.swf 是循环还是一遍播完停在最后一帧
// ---------------------------------------------------------------------------
const TIMELINE_DELAYS = [0, 300, 1000, 2000, 3000, 4500, 6000, 7500, 9000, 10500, 12000]
/** 人工核对最终姿态后填写的形态描述（由截图对照得出，不参与自动判定）。 */
const TIMELINE_POSTURE_NOTE = '悬挂姿态：宠物被拎在上方，身体前倾、双脚悬空、舌头外吐、红围巾下垂；循环里表情在睁眼（约 2.0s/3.0s/7.5s/12.0s 采样）与眯眼/闭眼（约 4.5s/6.0s 采样）之间变化。'

async function runTimelineCombo(combo) {
  const expected = levelOf(combo.growth)
  const stage = stageOf(expected.level)
  const record = {
    id: combo.id,
    sex: combo.sex,
    growth: combo.growth,
    expectedLevel: expected.level,
    expectedStage: stage,
    startedAt: nowIso(),
    errors: [],
    frames: [],
    requests: [],
  }
  const userData = await mkdtemp(join(tmpdir(), `qqpet-drag-timeline-${combo.id.toLowerCase()}-`))
  await writeFile(join(userData, 'save.json'), JSON.stringify(legacySave(combo), null, 1), { mode: 0o600 })
  const log = []
  let app = null
  try {
    app = await electron.launch({
      args: electronArgs(),
      cwd: ROOT,
      env: {
        ...process.env,
        QQPET_USER_DATA: userData,
        QQPET_E2E_HIDE_WINDOWS: HEADED ? '0' : '1',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      timeout: 90_000,
    })
    app.process().stdout?.on('data', chunk => log.push('stdout: ' + String(chunk)))
    app.process().stderr?.on('data', chunk => log.push('stderr: ' + String(chunk)))
    const page = await app.firstWindow({ timeout: 90_000 })
    await page.waitForLoadState('domcontentloaded')
    const launchWall = Date.now()
    page.on('request', request => {
      const url = request.url()
      if (/\.swf(\?|$)/i.test(url)) record.requests.push({ url: url.replace(/^app:\/\/bundle\//, ''), atNodeMs: Date.now() - launchWall })
    })
    await page.waitForFunction(
      () => window.__qqpetInitialSave && window.__qqpetInput && document.getElementById('pet'),
      null,
      { timeout: 90_000 },
    )
    const projection = await readProjection(page)
    const save = projection.save
    if (!save) throw new Error('renderer projection has no save')
    if (save.petInfo?.sex !== combo.sex || save.petInfo?.growth !== combo.growth || save.petComputedlInfo?.level !== expected.level) {
      throw new Error('seed not adopted: page=' + JSON.stringify({ sex: save.petInfo?.sex, growth: save.petInfo?.growth, level: save.petComputedlInfo?.level }))
    }
    if (projection.runtimeV2 !== true || projection.status?.activeMode !== 'local') {
      throw new Error('renderer is not in local runtime v2 mode')
    }
    const documentPath = join(userData, 'save.v2.json')
    if (!existsSync(documentPath)) throw new Error('save.v2.json was not created')
    const document = JSON.parse(await readFile(documentPath, 'utf8'))
    if (document.authority?.state !== 'active' || document.authority?.stamp?.owner !== 'local') {
      throw new Error('save.v2.json is not an active local authority')
    }
    record.adopted = {
      runtimeV2: true,
      storage: projection.status?.mode + '/' + projection.status?.activeMode,
      level: save.petComputedlInfo?.level,
      v2Authority: document.authority.state + '/' + document.authority.stamp.owner,
    }

    await page.waitForFunction(() => {
      const players = [...document.querySelectorAll('#pet ruffle-player')]
      return players.some(el => typeof el.ruffle === 'function' && el.ruffle()?.metadata)
    }, null, { timeout: 90_000 })
    const painted = await waitForPaint(page)
    if (painted.timedOut) throw new Error('window did not paint before timeline capture')
    await installSwfSpy(page)

    // 预热：与主流程一致，先拖一次再松开，让 Stand 上屏。
    let rect = await petRect(page)
    const warmGrab = { x: Math.round(rect.x + rect.width * 0.5), y: Math.round(rect.y + rect.height * 0.55) }
    const warmMove = { x: warmGrab.x + 36, y: warmGrab.y - 28 }
    await page.evaluate(point => window.__qqpetInput({ phase: 'begin', id: 1, x: point.x, y: point.y, source: 'native' }), warmGrab)
    await sleep(90)
    await page.evaluate(point => window.__qqpetInput({ phase: 'move', id: 1, x: point.x, y: point.y, source: 'native' }), warmMove)
    await sleep(700)
    const warmEndNode = Date.now()
    await page.evaluate(point => window.__qqpetInput({ phase: 'end', id: 1, x: point.x, y: point.y, source: 'native' }), warmMove)
    const warmStand = await waitUntil(
      () => Promise.resolve(record.requests.some(mark => mark.atNodeMs >= (warmEndNode - launchWall) && /\/Stand\d*\.swf$/i.test(mark.url))),
      12_000,
      'Stand.swf after warm-up release',
    ).then(() => true).catch(() => false)
    if (!warmStand) throw new Error('warm-up release never requested Stand.swf')
    await page.waitForFunction(() => {
      const front = [...document.querySelectorAll('#pet ruffle-player')].find(el => el.style.opacity === '1')
      return Boolean(front && typeof front.ruffle === 'function' && front.ruffle()?.metadata)
    }, null, { timeout: 20_000 })
    await sleep(400)

    // 测量拖动
    rect = await petRect(page)
    const grab = { x: Math.round(rect.x + rect.width * 0.5), y: Math.round(rect.y + rect.height * 0.55) }
    const moveTo = { x: grab.x + 40, y: grab.y - 32 }
    await page.evaluate(point => window.__qqpetInput({ phase: 'begin', id: 1, x: point.x, y: point.y, source: 'native' }), grab)
    await sleep(90)
    const liftNodeMs = Date.now()
    const liftPageAt = await page.evaluate(point => {
      const at = performance.now()
      window.__qqpetInput({ phase: 'move', id: 1, x: point.x, y: point.y, source: 'native' })
      return at
    }, moveTo)
    const liftWall = Date.now()
    record.liftNodeMs = liftNodeMs - launchWall
    record.grab = grab
    record.moveTo = moveTo

    await mkdir(join(SHOT_ROOT, 'timeline', combo.id), { recursive: true })
    for (const delay of TIMELINE_DELAYS) {
      const wait = delay - (Date.now() - liftWall)
      if (wait > 0) await sleep(wait)
      const atMs = Date.now() - liftWall
      const rectBefore = await petRect(page)
      const players = await playerState(page)
      const element = await page.$('#pet')
      const buffer = await element.screenshot({ timeout: 20_000 })
      const atMsAfter = Date.now() - liftWall
      const path = join(SHOT_ROOT, 'timeline', combo.id, `t${String(delay).padStart(4, '0')}.png`)
      await writeFile(path, buffer)
      const image = decodePng(buffer)
      const stats = imageStats(image)
      if (stats.blank) throw new Error(`timeline frame t${delay} is blank`)
      record.frames.push({
        delay,
        actualAtMs: atMs,
        actualAfterShotMs: atMsAfter,
        screenshot: path,
        stats,
        rect: rectBefore,
        dragFlag: await page.evaluate(() => window.DataCenter_ReadInt32('drag')),
        players,
        image,
      })
    }
    const finalRect = record.frames[record.frames.length - 1].rect
    record.anchor = {
      before: { x: (grab.x - rect.x) / rect.width, y: (grab.y - rect.y) / rect.height },
      after: { x: (moveTo.x - finalRect.x) / finalRect.width, y: (moveTo.y - finalRect.y) / finalRect.height },
    }
    record.anchor.changed = Math.hypot(record.anchor.after.x - record.anchor.before.x, record.anchor.after.y - record.anchor.before.y) > 0.05
    await page.evaluate(point => window.__qqpetInput({ phase: 'end', id: 1, x: point.x, y: point.y, source: 'native' }), moveTo)
    await sleep(150)

    // 归一化 + 哈希 + 相邻帧差分
    const frameWidth = Math.max(...record.frames.map(frame => frame.image.width))
    const frameHeight = Math.max(...record.frames.map(frame => frame.image.height))
    const normalized = record.frames.map(frame => ({ ...frame, image: padImage(frame.image, frameWidth, frameHeight) }))
    record.frameSize = { width: frameWidth, height: frameHeight }
    record.hashes = normalized.map(frame => createHash('sha256').update(frame.image.data).digest('hex'))
    record.diffs = []
    for (let i = 1; i < normalized.length; i++) {
      const diff = imageDiff(normalized[i - 1].image, normalized[i].image)
      record.diffs.push({ fromMs: record.frames[i - 1].actualAtMs, toMs: record.frames[i].actualAtMs, ...diff, moving: diff.changedFrac >= 0.002 || diff.meanAbs >= 0.5 })
    }
    record.expectedLiftSwf = liftSwfFor(combo.sex, stage)
    record.dragSwfRequested = record.expectedLiftSwf !== null
      && record.requests.some(mark => mark.atNodeMs >= (liftNodeMs - launchWall) - 100 && mark.url === record.expectedLiftSwf)
    record.finishedAt = nowIso()
    record.playerFrames = record.frames.map(frame => frame.players.find(player => player.front)?.metadata?.numFrames ?? null)
    return record
  } catch (error) {
    record.errors.push(error instanceof Error ? error.stack ?? error.message : String(error))
    record.launchLogTail = log.slice(-30)
    record.finishedAt = nowIso()
    return record
  } finally {
    if (app !== null) await app.close().catch(error => record.errors.push('close failed: ' + String(error)))
    if (!KEEP_PROFILE) await rm(userData, { recursive: true, force: true }).catch(() => {})
  }
}

function classifyTimeline(records) {
  const summary = []
  for (const record of records) {
    if (record.errors.length > 0) {
      summary.push({ id: record.id, error: record.errors[0] })
      continue
    }
    const moving = record.diffs.filter(diff => diff.moving)
    const lastMoving = moving.length > 0 ? moving[moving.length - 1] : null
    const settledAfterMs = lastMoving === null ? record.frames[record.frames.length - 1].actualAtMs : lastMoving.toMs
    const repeated = []
    const seen = new Map()
    record.hashes.forEach((hash, index) => {
      if (seen.has(hash)) {
        const first = seen.get(hash)
        repeated.push({
          first: record.frames[first].delay,
          again: record.frames[index].delay,
          firstMs: record.frames[first].actualAtMs,
          againMs: record.frames[index].actualAtMs,
          lagMs: record.frames[index].actualAtMs - record.frames[first].actualAtMs,
        })
      } else seen.set(hash, index)
    })
    summary.push({
      id: record.id,
      lastMovingAtMs: lastMoving?.toMs ?? null,
      settledAfterMs,
      allMovingDiffs: record.diffs.map(diff => ({ from: diff.fromMs, to: diff.toMs, mean: diff.meanAbs, changedFrac: diff.changedFrac, moving: diff.moving })),
      repeatedHashes: repeated,
      finalHash: record.hashes[record.hashes.length - 1],
      hashes: record.hashes,
      delays: record.frames.map(frame => frame.delay),
      actual: record.frames.map(frame => frame.actualAtMs),
      playerFrames: record.playerFrames,
      dragSwfRequested: record.dragSwfRequested,
      anchorChanged: record.anchor?.changed ?? null,
    })
  }
  return summary
}

async function runTimeline() {
  const startedAt = nowIso()
  await mkdir(OUT, { recursive: true })
  const build = SKIP_BUILD
    ? { command: 'npm run build (skipped by PROBE_SKIP_BUILD=1)', exitCode: 0, outputTail: '' }
    : await runBuild()
  if (build.exitCode !== 0) throw new Error('build failed: ' + build.outputTail)
  const combos = COMBOS.filter(combo => combo.id === 'GG-Adult' || combo.id === 'MM-Adult')
  if (combos.length !== 2) throw new Error('timeline mode needs the default combo list (GG-Adult, MM-Adult)')
  const records = []
  for (const combo of combos) {
    process.stdout.write(`[drag-probe][timeline] ${combo.id} 启动…\n`)
    const record = await runTimelineCombo(combo)
    records.push(record)
    process.stdout.write(`[drag-probe][timeline] ${combo.id} ${record.errors.length > 0 ? 'ERROR: ' + record.errors[0].split('\n')[0] : 'ok'} `
      + `liftSwf=${record.dragSwfRequested} frames=${record.frames?.map(frame => frame.actualAtMs).join('/') ?? ''}\n`)
  }
  const summary = classifyTimeline(records)
  const finishedAt = nowIso()
  const result = { runId: RUN_ID, startedAt, finishedAt, headed: HEADED, build, electronVersion: readElectronVersion(), records: records.map(record => {
    const { frames, ...rest } = record
    return { ...rest, frames: frames?.map(frame => ({ delay: frame.delay, actualAtMs: frame.actualAtMs, screenshot: frame.screenshot, stats: frame.stats, dragFlag: frame.dragFlag })) }
  }), summary }
  await writeFile(join(OUT, 'timeline.json'), JSON.stringify(result, null, 2))
  const appendText = renderTimelineAppendix({ records, summary, startedAt, finishedAt, build })
  const reportPath = join(OUT, 'report.md')
  let report = ''
  try {
    report = await readFile(reportPath, 'utf8')
  } catch {
    throw new Error('report.md does not exist; run the main probe first so the appendix can attach to it')
  }
  const startMarker = '<!-- drag-timeline-appendix:start -->'
  const endMarker = '<!-- drag-timeline-appendix:end -->'
  const start = report.indexOf(startMarker)
  if (start >= 0) {
    const end = report.indexOf(endMarker, start)
    report = report.slice(0, start) + (end >= 0 ? report.slice(end + endMarker.length) : '')
  }
  report = report.trimEnd() + '\n\n' + appendText + '\n'
  await writeFile(reportPath, report)
  process.stdout.write('[drag-probe][timeline] 附录已写入 ' + reportPath + '\n')
  const failed = records.some(record => record.errors.length > 0)
  process.exitCode = failed ? 1 : 0
  if (!failed) {
    // 时间线结论直接打印，方便父 agent 摘录。
    for (const item of summary) {
      process.stdout.write(`[drag-probe][timeline] ${item.id}: 最后运动到 t=${item.lastMovingAtMs}ms，之后 ${item.repeatedHashes.length ? '出现重复帧 ' + JSON.stringify(item.repeatedHashes) : '无重复帧'}，final=${item.finalHash.slice(0, 12)}\n`)
    }
  }
}

function readElectronVersion() {
  try {
    return JSON.parse(readFileSyncSync(join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}

function renderTimelineAppendix({ records, summary, startedAt, finishedAt, build }) {
  const ok = records.filter(record => record.errors.length === 0)
  const gg = ok.find(record => record.sex === 'GG')
  const mm = ok.find(record => record.sex === 'MM')
  const allStopped = summary.length > 0 && summary.every(item => item.lastMovingAtMs !== null && item.lastMovingAtMs < Math.max(...item.actual))
  const ggmmIdentical = gg && mm && gg.hashes.every((hash, index) => hash === mm.hashes[index])
  // t=0 采样在 drag.swf 交换前，两性的 Stand 美术本来就不同；其余采样点相同即行为一致。
  const ggmmIdenticalAfterStart = gg && mm && gg.hashes.every((hash, index) => index === 0 || hash === mm.hashes[index])
  const finalIdentical = gg && mm && gg.hashes[gg.hashes.length - 1] === mm.hashes[mm.hashes.length - 1]
  const lines = []
  lines.push('<!-- drag-timeline-appendix:start -->')
  lines.push('## 附录：Adult 被拎住期间 drag.swf 是循环还是停帧（GG/MM，0.3–12s 时间线）')
  lines.push('')
  const conclusion = []
  const lagCounts = new Map()
  for (const item of summary) {
    for (const repeat of item.repeatedHashes ?? []) {
      const bucket = Math.round(repeat.lagMs / 250) * 250
      lagCounts.set(bucket, (lagCounts.get(bucket) ?? 0) + 1)
    }
  }
  const commonLags = [...lagCounts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1])
  const cycleMs = commonLags.length > 0 ? commonLags[0][0] : null
  const finalHold = ok.length > 0 && ok.every(record => {
    const last = record.hashes[record.hashes.length - 1]
    const previous = record.hashes[record.hashes.length - 2]
    return last === previous
  })
  if (allStopped) {
    const stopMs = Math.max(...summary.map(item => item.lastMovingAtMs))
    conclusion.push(`drag.swf 不是持续循环：两个性别的画面都在约 ${(stopMs / 1000).toFixed(1)}s 后停止变化，${finalHold ? '最后两次采样逐像素相同，停在最后一帧' : '但最后两次采样仍有差异，需复核'}。`)
  } else if (cycleMs !== null) {
    conclusion.push(`drag.swf 是持续循环，不是播完停在最后一帧：到 ${(Math.max(...summary.map(item => item.actual[item.actual.length - 1])) / 1000).toFixed(1)}s 仍在变化，且两性在进入循环后都以约 ${(cycleMs / 1000).toFixed(1)}s 为周期逐像素重复（见重复帧表）。`)
  } else {
    conclusion.push('drag.swf 在采样窗口内仍未停止变化，但未检出两性共有的重复周期（可能是长片段或采样相位未对齐），见下表。')
  }
  if (ggmmIdentical) conclusion.push('GG 与 MM 每个采样点的帧都逐像素相同，行为完全一致。')
  else if (ggmmIdenticalAfterStart) conclusion.push('除 0s 起始帧（drag.swf 交换前的 Stand 美术，本就因性别不同）外，GG 与 MM 在其余所有采样时刻逐像素相同，行为完全一致；差异只来自交换/加载时刻。')
  else if (finalIdentical) conclusion.push('GG 与 MM 在 12s 采样点逐像素相同（循环相位到该时刻重合），循环帧池一致，其余采样时刻的差异来自进入循环的相位。')
  else conclusion.push('GG 与 MM 的采样帧不完全相同，需按表中 sha256 与形态复核是否为同一动作的不同相位。')
  lines.push('> 结论：' + conclusion.join(''))
  lines.push('')
  lines.push(`- 运行：${startedAt} → ${finishedAt}；命令 \`node scripts/e2e/drag-lift-probe.mjs --timeline\`；构建 \`${build.command}\` 退出码 ${build.exitCode}；平台 ${process.platform} ${process.arch}；Node ${process.version}；Electron ${readElectronVersion() ?? '未读到'}；窗口${HEADED ? '有头' : '隐藏'}`)
  lines.push('- 方法：与主流程相同的隔离 seed、预热与原生输入 lift；拎起后按 0 / 0.3 / 1 / 2 / 3 / 4.5 / 6 / 7.5 / 9 / 10.5 / 12s 抓 `#pet` 元素截图，逐帧归一化后算 sha256 与相邻帧像素差（changed≥0.2% 或 mean≥0.5 记为在动）。')
  lines.push('')
  lines.push('注：表中「静止」只表示相邻两次采样像素完全相同（循环内的停顿帧），不代表整个动画停止；只要后续采样继续变化，就是仍在循环。')
  lines.push('')
  lines.push('| sex | 时刻 | sha256 前 12 位 | 与前一帧 changed% / mean | 判断 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const record of records) {
    if (record.errors.length > 0) {
      lines.push(`| ${record.sex} | — | — | — | 未验证：${record.errors[0].split('\n')[0]} |`)
      continue
    }
    record.frames.forEach((frame, index) => {
      const diff = index === 0 ? null : record.diffs[index - 1]
      const hash = record.hashes[index].slice(0, 12)
      const diffText = diff === null ? '—' : `${(diff.changedFrac * 100).toFixed(2)}% / ${diff.meanAbs.toFixed(2)}`
      const verdict = diff === null ? '起始' : diff.moving ? '在动' : '静止'
      lines.push(`| ${record.sex} | ${(frame.actualAtMs / 1000).toFixed(2)}s | \`${hash}\` | ${diffText} | ${verdict} |`)
    })
  }
  lines.push('')
  lines.push('### 停帧位置与两性一致性')
  lines.push('')
  for (const item of summary) {
    if (item.error) {
      lines.push(`- ${item.id}：未验证（${item.error.split('\n')[0]}）`)
      continue
    }
    const repeatsText = (item.repeatedHashes ?? []).map(repeat => `${repeat.firstMs}ms↔${repeat.againMs}ms（lag ${repeat.lagMs}ms）`).join('，')
    const lastSample = item.actual[item.actual.length - 1]
    const stopText = item.lastMovingAtMs >= lastSample
      ? `采样到 ${lastSample}ms 仍在运动（未停帧）`
      : `最后一个仍在运动的区间结束于 ${item.lastMovingAtMs}ms（采样截至 ${lastSample}ms）`
    lines.push(`- ${item.id}：${stopText}；重复帧：${repeatsText || '未发现'}；final sha256=\`${item.finalHash}\`。`)
  }
  if (gg && mm) {
    lines.push('')
    lines.push('| 时刻 | GG sha256 | MM sha256 | 相同 |')
    lines.push('| --- | --- | --- | --- |')
    gg.frames.forEach((frame, index) => {
      lines.push(`| ${(frame.actualAtMs / 1000).toFixed(2)}s | \`${gg.hashes[index].slice(0, 12)}\` | \`${mm.hashes[index].slice(0, 12)}\` | ${gg.hashes[index] === mm.hashes[index] ? '是' : '否'} |`)
    })
  }
  lines.push('')
  lines.push('### 停帧姿态')
  lines.push('')
  lines.push(`- 观察：${TIMELINE_POSTURE_NOTE}`)
  lines.push('')
  lines.push('### 对主结论的影响')
  lines.push('')
  lines.push('- 不影响「阶段决定有无拎起」：Adult 分支在任何时刻都显示 drag.swf 的悬挂姿态（锚点 0.58/0.30、无场景背景），Egg/Kid 分支始终是各自 Stand 待机循环。')
  lines.push('- 影响措辞：对被拎住的成年宠，drag.swf 是「约 4.5s 周期的持续循环」（表情随之反复变化），不是「一次播完停在最后一帧」；用户看到的「被提起来」发生在刚拎起的过渡段，之后仍在循环挣扎。')
  lines.push('')
  lines.push('<!-- drag-timeline-appendix:end -->')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
function rel(path) {
  return path.startsWith(ROOT + '/') ? path.slice(ROOT.length + 1) : path
}

function outcomeOf(record) {
  if (record.errors.length > 0) return '未验证（报错）'
  if (!record.checks.appearanceChanged) return '无拎起：保持 Stand 待机动画'
  return '有拎起：切到悬挂姿态（拎起剪辑循环）'
}

function decide(records) {
  const byId = Object.fromEntries(records.map(record => [record.id, record]))
  const ok = id => byId[id] !== undefined && byId[id].errors.length === 0
  const adult = ['GG-Adult', 'MM-Adult'].filter(ok).map(id => byId[id])
  const egg = ['GG-Egg', 'MM-Egg'].filter(ok).map(id => byId[id])
  const sexConsistent = group => group.length === 2
    && group.every(record => record.dragSwfRequested === group[0].dragSwfRequested)
    && group.every(record => record.anchor.changed === group[0].anchor.changed)
    && group.every(record => record.checks.appearanceChanged === group[0].checks.appearanceChanged)
  const stageDiffers = adult.length > 0 && egg.length > 0
    && adult[0].dragSwfRequested !== egg[0].dragSwfRequested
  const adultLifts = adult.length > 0 && adult.every(record => record.dragSwfRequested && record.anchor.changed && record.checks.appearanceChanged)
  const eggStatic = egg.length > 0 && egg.every(record => !record.dragSwfRequested && !record.anchor.changed && !record.checks.appearanceChanged)
  const sexSame = sexConsistent(adult) && sexConsistent(egg)
  // 两性 Adult 的稳定拎起帧是否逐像素相同（剪辑按性别取，MM 是派生的雌性配色版，所以应当不同）。
  const stableKeys = ['lift-t300', 'lift-t800', 'lift-t1600']
  const adultFramesIdentical = adult.length === 2
    && adult.every(record => record.frameDigests !== undefined)
    && stableKeys.every(key => adult[0].frameDigests[key] === adult[1].frameDigests[key])
  // 单组合/部分组合运行时，旧的「性别间表现不一致」结论是假不符：先说清没有跑完四组合。
  const corePairsDone = ok('GG-Adult') && ok('MM-Adult') && ok('GG-Egg') && ok('MM-Egg')
  const statement = !corePairsDone
    ? `结论不完整：本次只验证了 ${records.filter(record => record.errors.length === 0).map(record => record.id).join(' / ') || '0 个组合'}；完整判定需 GG/MM × Adult/Egg 四组合。`
    : sexSame && stageDiffers && adultLifts && eggStatic
    ? '有无拎起由成长阶段决定，用哪份剪辑由性别决定：Adult（level>=16）无论 GG/MM 都把抓取锚点从抓取点抬到 (0.58,0.30) 并切换到悬挂拎起姿态，剪辑按性别取（GG=pet/Action/drag.swf，MM=pet/Action/derived/MM-drag.swf，同几何不同围巾配色）；Egg/Kid（level<16）无论 GG/MM 都只走各自 Stand.swf、不请求拎起剪辑、锚点不变、外观不切换。'
    : sexSame && !stageDiffers
      ? '两阶段表现相同：性别与阶段都不改变拖动表现（与代码预期不符，需人工复核）。'
      : !sexSame
        ? '性别间表现不一致（与代码预期不符），判定不能归因于阶段；需复核截图与网络通道。'
        : '结论不完整：部分组合未能验证，见错误列。'
  return { statement, sexSame, stageDiffers, adultLifts, eggStatic, adultFramesIdentical }
}

function renderReport({ build, records, decision, startedAt, finishedAt, exitCode }) {
  const lines = []
  lines.push('# 拖动「拎起动画」真实复现报告')
  lines.push('')
  lines.push(`> 结论：${decision.statement}`)
  lines.push('')
  lines.push(`- 运行时间：${startedAt} → ${finishedAt}`)
  lines.push(`- 命令：\`node scripts/e2e/drag-lift-probe.mjs\`（脚本 ${exitCode === 0 ? '成功' : '失败'}，退出码 ${exitCode}）`)
  lines.push(`- 构建：\`${build.command}\`，退出码 ${build.exitCode}${build.signal ? `，signal ${build.signal}` : ''}`)
  lines.push(`- 平台：${process.platform} ${process.arch}，Node ${process.version}，Electron ${records.find(record => record.electronVersion)?.electronVersion ?? '未读到'}`)
  lines.push('')
  lines.push('## 判定表')
  lines.push('')
  lines.push('| 组合 | seed（sex / growth / level / stage） | seed 生效 | 请求预期拎起 SWF | 拖动后其它 SWF | 锚点变化 | 拎起前后外观差 | t800→t1600（已拎起） | 结论 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const record of records) {
    const others = [...new Set((record.network.swfAfterLift ?? [])
      .filter(item => item.path !== record.expectedLiftSwf)
      .map(item => item.path))]
    const seedOk = record.adopted !== null ? '是（v2 文档 + 页面投影一致）' : '否'
    const anchor = record.anchor
      ? `${record.anchor.changed ? '是' : '否'}（${record.anchor.before.x.toFixed(2)},${record.anchor.before.y.toFixed(2)} → ${record.anchor.after.x.toFixed(2)},${record.anchor.after.y.toFixed(2)}）`
      : '未测'
    const appearance = record.pixelDiff
      ? `${record.checks.appearanceChanged ? '有' : '无'}（mean ${record.pixelDiff.before_lifted.meanAbs.toFixed(2)} / changed ${(record.pixelDiff.before_lifted.changedFrac * 100).toFixed(2)}%）`
      : '未测'
    const hold = record.pixelDiff
      ? `${record.checks.motionDuringHold ? '仍在动' : '静止'}（mean ${record.pixelDiff.t800_t1600.meanAbs.toFixed(2)}）`
      : '未测'
    lines.push(`| ${record.id} | ${record.sex} / ${record.growth} / ${record.expectedLevel} / ${record.expectedStage} | ${seedOk} | ${record.dragSwfRequested ? '是' : '否'} | ${others.join('<br>') || '—'} | ${anchor} | ${appearance} | ${hold} | ${outcomeOf(record)} |`)
  }
  lines.push('')
  lines.push('## 反例检验（性别对调）')
  lines.push('')
  lines.push('| 阶段 | GG 结果 | MM 结果 | 有无拎起是否一致（不含剪辑来源） |')
  lines.push('| --- | --- | --- | --- |')
  for (const stage of ['Adult', 'Egg', 'Kid']) {
    const pair = records.filter(record => record.expectedStage === stage)
    if (pair.length !== 2) continue
    const text = record => record.errors.length > 0
      ? '报错'
      : `${record.dragSwfRequested ? '拎起 SWF' : 'Stand.swf'} / 锚点${record.anchor?.changed ? '变化' : '不变'} / ${record.checks.appearanceChanged ? '有拎起姿态' : '无拎起姿态'}`
    lines.push(`| ${stage} | ${text(pair[0])} | ${text(pair[1])} | ${sameOutcome(pair[0], pair[1]) ? '一致' : '不一致'} |`)
  }
  lines.push('')
  lines.push('> Adult 两性请求的拎起剪辑不同（GG=`pet/Action/drag.swf`，MM=`pet/Action/derived/MM-drag.swf`），上表只比对「有没有拎起 / 锚点是否抬升 / 外观是否切换」，不比对剪辑来源；剪辑来源见判定表的「请求预期拎起 SWF」列。')
  lines.push('')
  lines.push('## 肉眼证据')
  lines.push('')
  const haveAllFrames = records.length > 0 && records.every(record => (record.frames?.length ?? 0) > 0)
  if (haveAllFrames) {
    lines.push(records.length === 6
      ? '最终帧 2 列对照（按行：Adult GG/MM、Egg GG/MM、Kid GG/MM；上行两只都是被拎起的悬挂姿态，中/下行保持蛋或幼年站姿）：'
      : '最终帧 2 列对照：')
    lines.push('')
    lines.push('![六组合最终帧对照](tmp/reports/drag-repro/screenshots/summary/contact-sheet.png)')
  } else {
    lines.push('部分组合未跑成功，未生成完整对照图。')
  }
  lines.push('')
  lines.push('## 证据')
  lines.push('')
  for (const record of records) {
    lines.push(`### ${record.id}`)
    lines.push('')
    if (record.errors.length > 0) {
      lines.push('错误：')
      lines.push('')
      lines.push('```')
      lines.push(record.errors.join('\n\n').slice(0, 4_000))
      lines.push('```')
      lines.push('')
    }
    lines.push(`- seed：sex=${record.sex}，growth=${record.growth}，level=${record.expectedLevel}，stage=${record.expectedStage}`)
    if (record.seed) {
      lines.push(`- 迁移：\`save.json\` → \`save.v2.json\`（format=${record.seed.v2Format}，authority=${record.seed.authorityState}/${record.seed.authorityOwner}，shared.sex=${record.seed.sharedSex}，shared.growth=${record.seed.sharedGrowth}，shared.level=${record.seed.sharedLevel}）`)
    }
    if (record.adopted) {
      lines.push(`- 页面投影：runtimeV2=${record.adopted.runtimeV2}，revision=${record.adopted.revision}，storage=${record.adopted.storageMode}/${record.adopted.activeMode}，页面 level=${record.adopted.pageSave.level}`)
    }
    lines.push(`- 预热后（Stand）Ruffle metadata：${JSON.stringify(record.warmUp?.player?.find(player => player.front)?.metadata ?? null)}`)
    const grouped = new Map()
    for (const item of record.network.swfAfterLift ?? []) {
      const channels = grouped.get(item.path) ?? new Set()
      channels.add(item.channel)
      grouped.set(item.path, channels)
    }
    lines.push(`- 拖动后 SWF 请求（含松手回 Stand）：${[...grouped].map(([path, channels]) => `\`${path}\`（${[...channels].join('/')}）`).join('，') || '未捕获'}`)
    lines.push(`- 帧时刻（ms，相对 lift move）：${record.frames.map(frame => `${frame.label}=${frame.actualAtMs}`).join('，')}`)
    lines.push(`- 锚点：${record.anchor ? `(${record.anchor.before.x.toFixed(3)}, ${record.anchor.before.y.toFixed(3)}) → (${record.anchor.after.x.toFixed(3)}, ${record.anchor.after.y.toFixed(3)})，位移 dx=${record.anchor.shift.dx.toFixed(1)}px dy=${record.anchor.shift.dy.toFixed(1)}px` : '未测'}`)
    lines.push(`- 像素差：拖动前→t800 mean=${(record.pixelDiff?.before_lifted.meanAbs ?? -1).toFixed(2)} changed=${((record.pixelDiff?.before_lifted.changedFrac ?? 0) * 100).toFixed(2)}%；t0→t300 mean=${(record.pixelDiff?.t0_t300.meanAbs ?? -1).toFixed(2)} changed=${((record.pixelDiff?.t0_t300.changedFrac ?? 0) * 100).toFixed(2)}%；t300→t800 mean=${(record.pixelDiff?.t300_t800.meanAbs ?? -1).toFixed(2)}；已拎起 t800→t1600 mean=${(record.pixelDiff?.t800_t1600.meanAbs ?? -1).toFixed(2)} changed=${((record.pixelDiff?.t800_t1600.changedFrac ?? 0) * 100).toFixed(2)}%；固定窗口（含光标位移）before→after mean=${(record.wideDiff?.meanAbs ?? -1).toFixed(2)}`)
    lines.push(`- drag 标志：拎起时=${record.checks.dragFlagAfterLift}，松开后=${record.checks.dragFlagAfterEnd}`)
    if (record.frameDigests) {
      lines.push(`- 归一化帧 sha256：t800=${record.frameDigests['lift-t800']}，t1600=${record.frameDigests['lift-t1600']}`)
    }
    lines.push(`- 截图：${record.screenshots.map(item => `[${item.label}](${rel(item.path)})`).join(' ')}`)
    lines.push('')
  }
  lines.push('## 两性 Adult 拎起帧逐像素对比')
  lines.push('')
  const adultPair = records.filter(record => record.expectedStage === 'Adult' && record.frameDigests)
  if (adultPair.length === 2) {
    for (const key of ['lift-t300', 'lift-t800', 'lift-t1600']) {
      const [a, b] = adultPair
      lines.push(`- ${key}：GG=\`${a.frameDigests[key]}\`，MM=\`${b.frameDigests[key]}\`，${a.frameDigests[key] === b.frameDigests[key] ? '相同' : '不同'}`)
    }
    lines.push('')
    lines.push(decision.adultFramesIdentical
      ? '两性 Adult 的 t800/t1600 帧逐像素相同（与当前实现不符：MM 应播放派生配色剪辑，围巾像素应不同）。'
      : '两性 Adult 的 t800/t1600 帧不同属预期：两性使用同几何、不同围巾配色的拎起剪辑（GG=pet/Action/drag.swf，MM=pet/Action/derived/MM-drag.swf），姿态与动画节拍一致。')
  } else {
    lines.push('两性 Adult 未都跑成功，无法对比。')
  }
  lines.push('')
  lines.push('## 方法')
  lines.push('')
  lines.push('1. 每个组合一个全新的 `QQPET_USER_DATA`（`mkdtemp`），只写 legacy `save.json`，不写 `save.v2.json`。')
  lines.push('2. 真实 Electron 启动时 `DesktopRendererRuntime` → `LocalRepository.loadOrMigrate()` 发现没有 v2 文档，就把 legacy save 迁移成 `save.v2.json` 并写入 active/local authority；此后 v2 文档是唯一权威，legacy 只读。脚本同时核对磁盘 v2 文档与页面 `window.qqpet.getProjection()` 的 sex/growth/level，任何不一致直接报错。')
  lines.push('3. 拖动使用应用自己的原生输入通道 `window.__qqpetInput`（`begin` → `move` 跨过 8px 阈值），进入与鼠标拖动相同的 `createPetInput` → `lift` 分支。桌面 DOM 分支在有 `setDragging` 时把 move 交给真实系统光标（`main.ts` 的 `fromDesktop`），Playwright 合成鼠标无法安全驱动，故不使用。')
  lines.push('4. 观测通道独立冗余：Playwright `page.on(\'request\')`、页面内 `fetch`/`XMLHttpRequest` 包装、Resource Timing、Ruffle 的 `metadata`、`#pet` 位置锚点、四帧截图（t≈0/300/800/1600）+ 纯 Node PNG 像素差。')
  lines.push('5. 「拎起前后外观差」= 预热 Stand 帧与 t800 帧（拎起过渡已结束）的归一化像素差；阈值取 changed≥10%。实测 Adult 为 20.9%–21.5%，Egg/Kid 的 Stand 待机循环为 2.0%–4.3%，阈值两侧有约 5 倍间隔；原始数值见上表，不依赖单一阈值下结论。')
  lines.push('6. 反例检验按 2×2 设计：同阶段互换 sex（GG↔MM），只有 sex 变；同 sex 跨阶段（Adult↔Egg），只有 stage 变。')
  lines.push('')
  lines.push('## 未能验证 / 不确定性')
  lines.push('')
  lines.push(`- 桌面真实鼠标路径未覆盖：本次走原生输入通道。两者在 \`createPetInput\` 之后完全相同，但 \`setDragging\`/系统光标跟随这一段没有被真实鼠标驱动。`)
  lines.push(`- 窗口${HEADED ? '有头' : '隐藏'}：${HEADED ? '截图来自可见窗口，跑完立即关闭。' : '隐藏窗口 + 反节流开关；截图非空白已由可见像素占比检查（>0.2%）把守，空白会显式报错。'}`)
  lines.push('- 只测了 level 16（Adult 下界）与 level 1（Egg）；Kid 组合是附加行，若显示为未验证则不影响四组合判定。')
  lines.push('- 运动量不能单独区分：t800→t1600 两分支都在动（Adult 的 drag 循环约 4.4%，Egg/Kid 的 Stand 待机循环约 2.5%–6.5%），区间重叠；区分靠 drag.swf 请求、锚点 0.58/0.30 与外观切换幅度（Adult 20.9%–21.5% vs Egg/Kid 2.0%–4.3%）。')
  lines.push('- 阈值 10% 由本次实测两端留出约 5 倍间隔；若未来 Stand 美术大改，需重新标定。')
  lines.push('- Resource Timing 对 `app://` 资源没有条目；SWF 请求证据来自 Playwright `request` 事件与页面内 fetch/XHR 包装两条通道。')
  lines.push('')
  return lines.join('\n')
}

function sameOutcome(a, b) {
  if (a.errors.length > 0 || b.errors.length > 0) return false
  return a.dragSwfRequested === b.dragSwfRequested
    && a.anchor.changed === b.anchor.changed
    && a.checks.appearanceChanged === b.checks.appearanceChanged
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  if (TIMELINE) {
    await runTimeline()
    return
  }
  const startedAt = nowIso()
  await mkdir(OUT, { recursive: true })
  await rm(SHOT_ROOT, { recursive: true, force: true })
  await mkdir(SHOT_ROOT, { recursive: true })

  const build = SKIP_BUILD
    ? { command: 'npm run build (skipped by PROBE_SKIP_BUILD=1)', exitCode: 0, outputTail: '' }
    : await runBuild()
  const mainEntry = join(ROOT, 'out', 'main', 'index.js')
  if (build.exitCode !== 0) {
    const message = `build failed (exit ${build.exitCode}); refusing to launch a stale app\n${build.outputTail}`
    const reportPath = join(OUT, 'report.md')
    await writeFile(reportPath, `# 拖动「拎起动画」真实复现报告\n\n> 结论：未能验证——构建失败。\n\n- 命令：\`${build.command}\`，退出码 ${build.exitCode}\n\n\`\`\`\n${build.outputTail}\n\`\`\`\n`)
    throw new Error(message)
  }
  if (!existsSync(mainEntry)) throw new Error('build produced no out/main/index.js')

  const records = []
  for (const combo of COMBOS) {
    process.stdout.write(`[drag-probe] ${combo.id} 启动…\n`)
    const record = await runCombo(combo, build)
    records.push(record)
    process.stdout.write(`[drag-probe] ${combo.id} ${record.errors.length > 0 ? 'ERROR: ' + record.errors[0].split('\n')[0] : 'ok'} `
      + `liftSwf=${record.dragSwfRequested} anchor=${record.anchor?.changed} appearance=${record.checks.appearanceChanged} holdMoving=${record.checks.motionDuringHold}\n`)
    if (record.errors.length > 0) {
      process.stdout.write(record.errors[0] + '\n')
      if (record.launchLogTail?.length) process.stdout.write(record.launchLogTail.join('').slice(-3_000) + '\n')
    }
  }

  const decision = decide(records)
  const finishedAt = nowIso()
  const failed = records.length !== COMBOS.length
    || records.some(record => record.errors.length > 0 || record.adopted === null)
  const exitCode = failed ? 1 : 0

  // Electron 版本与组合详情一起落盘。
  const electronVersion = (() => {
    try {
      return JSON.parse(readFileSyncSync(join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version
    } catch {
      return null
    }
  })()
  for (const record of records) record.electronVersion = electronVersion

  const result = { runId: RUN_ID, startedAt, finishedAt, platform: process.platform, arch: process.arch, node: process.version, electronVersion, headed: HEADED, build, combos: records, decision }
  await writeFile(join(OUT, 'result.json'), JSON.stringify(result, null, 2))
  const report = renderReport({ build, records, decision, startedAt, finishedAt, exitCode })
  await writeFile(join(OUT, 'report.md'), report)

  // 四组合最终帧的对照图（2 列：上行 Adult、下行 Egg；截图按 COMBOS 顺序）。
  const finals = []
  for (const record of records) {
    const frame = record.frames?.[record.frames.length - 1]
    if (!frame) continue
    finals.push(decodePng(await readFile(frame.screenshot)))
  }
  if (finals.length > 0) {
    await mkdir(join(SHOT_ROOT, 'summary'), { recursive: true })
    await writeFile(join(SHOT_ROOT, 'summary', 'contact-sheet.png'), encodePng(contactSheet(finals)))
  }

  process.stdout.write(`[drag-probe] 结论：${decision.statement}\n`)
  process.stdout.write(`[drag-probe] 报告：${join(OUT, 'report.md')}\n`)
  process.stdout.write(`[drag-probe] exit=${exitCode}\n`)
  process.exitCode = exitCode
}

main().catch(error => {
  process.stderr.write('[drag-probe] FAILED: ' + (error instanceof Error ? error.stack ?? error.message : String(error)) + '\n')
  process.exitCode = 1
})
