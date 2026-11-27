import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { dragUrl, route } from '../../src/renderer/pet/router.ts'
import { createPetInput } from '../../src/renderer/pet/input.ts'
import { deriveMmDrag, OUTPUT as MM_DRAG_OUTPUT, PALETTE, solidFills } from '../../scripts/derive-mm-drag.mjs'
import { resizePetPosition } from '../../src/shared/layout.ts'

const resources = (url) => new URL(`../../resources/${url}`, import.meta.url)

test('drag fallback keeps the stage, sex and mood', () => {
  for (const sex of ['GG', 'MM']) {
    for (const stage of ['Egg', 'Kid', 'Adult']) {
      for (const mood of ['happy', 'peaceful', 'upset', 'sad']) {
        const target = route(sex, stage, 'drag', mood)
        const expected = `pet/Action/${sex}/${stage}/${stage === 'Adult' ? `${mood}/` : ''}Stand.swf`
        assert.equal(target.url, expected)
        assert.ok(existsSync(new URL(`../../resources/${target.url}`, import.meta.url)), target.url)
      }
    }
  }
})

// Adult scruff ("lifted") artwork is picked by sex: GG keeps the upstream clip, whose palette is GG's red
// scarf; MM gets a derived copy recoloured to the female scarf (the shared clip has no female palette).
test('adult lift clip is per sex and every clip exists', () => {
  assert.equal(dragUrl('GG'), 'pet/Action/drag.swf')
  assert.equal(dragUrl('MM'), 'pet/Action/derived/MM-drag.swf')
  for (const sex of ['GG', 'MM']) assert.ok(existsSync(resources(dragUrl(sex))), dragUrl(sex))
})

// The shared clip paints the scarf with two slots: the head/side band (shade `#C00B01`) and the
// neck/chest segment (main `#FF3C2D`). A female lift clip must recolour both, while the mouth
// (`#370000`) and the tongue highlight (`#FF0000`) keep their fills. The drift guard regenerates from
// the source and must reproduce the committed derived file byte for byte.
test('the derived MM lift clip recolours both scarf slots and leaves the mouth and tongue alone', () => {
  const source = readFileSync(new URL('../../resources/pet/Action/drag.swf', import.meta.url))
  const derived = readFileSync(resources(MM_DRAG_OUTPUT))
  const colours = (swf) => solidFills(swf).map((fill) => [...fill.colour, fill.alpha].join(','))
  const count = (list, colour) => list.filter((value) => value === colour).length
  const sourceColours = colours(source)
  const derivedColours = colours(derived)
  for (const scarf of ['192,11,1,255', '255,60,45,255']) {
    assert.ok(sourceColours.includes(scarf), `the shared clip should still paint the GG scarf colour ${scarf}`)
    assert.equal(count(derivedColours, scarf), 0, `the MM clip must not keep the GG scarf colour ${scarf}`)
  }
  for (const female of ['192,43,236,255', '240,151,249,255']) {
    assert.ok(derivedColours.includes(female), `the MM clip is missing the female scarf colour ${female}`)
  }
  for (const face of ['255,0,0,255', '55,0,0,255']) {
    assert.equal(
      count(derivedColours, face),
      count(sourceColours, face),
      `mouth/tongue colour ${face} must keep its fill count`,
    )
  }
  for (const { to } of PALETTE) assert.ok(derivedColours.includes([...to, 255].join(',')), `missing ${to}`)
  assert.deepEqual(deriveMmDrag(source).buffer, derived)
})

// Execute the renderer entry with inert app services and real EventTargets, so
// the pointer tests exercise the actual handlers without starting Electron.
export function renderer(size, crop = { x: 0, y: 0 }, native = null, stage = 'Egg', initial = {}) {
  const pet = new EventTarget()
  const windowEvents = new EventTarget()
  const captured = new Set()
  pet.style = {}
  pet.closest = selector => selector === '#pet' || selector === '[data-hit]' ? pet : null
  pet.getRootNode = () => null
  pet.matches = () => false
  if (initial.noCheckVisibility !== true) pet.checkVisibility = () => !pet.hidden
  const front = {
    closest: pet.closest,
    matches: () => false,
    ...(initial.noCheckVisibility === true ? {} : { checkVisibility: () => true }),
  }
  front.getBoundingClientRect = () => ({ x: 100, y: 100, width: 10, height: 10 })
  if (initial.point === true) {
    // A face hotspot inside #pet reaches the visibility gate; old shells lack Element.checkVisibility.
    front.matches = selector => selector === '.point'
    front.closest = selector => (selector === '#pet' ? pet : null)
  }
  pet.querySelectorAll = () => [front]
  // Only an equipped scene adds a .petBg layer; a bare fixture has no querySelector, like older test doubles.
  if (initial.petBg !== undefined) {
    const layer = {
      style: { backgroundImage: initial.petBg },
      classList: { contains: name => name === 'hide' && initial.petBgHidden === true },
    }
    pet.querySelector = selector => (selector === ':scope > .petBg' ? layer : null)
  }
  pet.setPointerCapture = id => captured.add(id)
  pet.hasPointerCapture = id => captured.has(id)
  pet.releasePointerCapture = id => captured.delete(id)
  const info = { sex: initial.sex ?? 'GG', lastX: initial.x ?? 500, lastY: initial.y ?? 300 }
  const menu = initial.menu === true ? { className: 'ui-menu' } : null
  // The phone menu layer: [data-hit], full page, and input-disabled while its opening animation must not take the tap.
  const sheet = initial.sheet === true ? {
    className: 'qp-sheet',
    closest: () => null,
    matches: selector => selector === '.qp-sheet',
    ...(initial.noCheckVisibility === true ? {} : { checkVisibility: () => true }),
    getBoundingClientRect: () => ({ x: 0, y: 0, width: initial.area?.width ?? 1920, height: initial.area?.height ?? 1080 }),
  } : null
  const sheetChildren = initial.sheet === true
    ? (initial.sheetChildren ?? []).map((child) => ({
        className: '',
        closest: (selector) => (selector === '.qp-sheet' ? sheet : null),
        matches: () => false,
        checkVisibility: () => true,
        getBoundingClientRect: () => child.rect,
      }))
    : []
  const extraHits = (initial.extraHits ?? []).map((hit) => ({
    className: '',
    closest: () => null,
    matches: () => false,
    ...(hit.checkVisibility ? { checkVisibility: hit.checkVisibility } : { checkVisibility: () => true }),
    getBoundingClientRect: () => hit.rect,
  }))
  const listeners = []
  const poses = []
  const releases = []
  let clock = 0
  let nextFrame = 0
  const frames = new Map()
  const observers = new Set()
  const flushFrame = (elapsed = 16) => {
    const pending = [...frames.values()]
    frames.clear()
    clock += elapsed
    for (const callback of pending) callback(clock)
  }
  const noop = () => {}
  // Timers only run when a test advances them.
  let nextTimer = 0
  const timers = new Map()
  const intervals = []
  let menuCloses = 0
  const clickThrough = []
  const shapes = []
  let hitAt = null
  let area = initial.area ?? { width: 1920, height: 1080 }
  let cursorListener
  let trayListener
  const services = {
    createPetInput,
    resizePetPosition,
    info,
    save: { settings: { petBar: false }, petInfo: info, havePet: false },
    machine: { pose: { a: initial.pose ?? 'normal' }, play: pose => poses.push(pose) },
    setInfo: (key, value) => {
      info[key] = value
      listeners.forEach(listener => listener(key))
    },
    onInfoChange: listener => listeners.push(listener),
    petSize: () => size * (native ? area.width / 1920 : 1),
    stage: () => stage,
    dragUrl,
    viewportSize: () => area,
    setDesktopSize: value => { area = value },
    pageZoom: () => area.zoom ?? null,
    hitCover: el => {
      if (el === pet && !pet.style.backgroundImage) return null
      const r = el === pet ? { left: 0, top: 0, right: 1, bottom: 1 } : initial.peek ?? { left: 0, top: 0, right: 1, bottom: 1 }
      return { left: info.lastX + size * r.left, top: info.lastY + size * r.top, right: info.lastX + size * r.right, bottom: info.lastY + size * r.bottom }
    },
    update: (key, value) => Object.assign(services.save[key], value),
    applyEdge: () => null,
    pageX: event => event.clientX + crop.x,
    pageY: event => event.clientY + crop.y,
    touch: initial.touch === true,
    document: {
      getElementById: () => pet,
      // A touch host installs long-press listeners; no test dispatches document-level events.
      addEventListener: noop,
      removeEventListener: noop,
      elementFromPoint: (x, y) => hitAt?.(x, y) ? { getRootNode: () => null, closest: selector => selector === '[data-hit]' ? {} : null } : initial.petDOM ? pet : null,
      querySelectorAll: () => [...(sheet ? [pet, front, sheet, ...sheetChildren] : [pet, front]), ...extraHits],
      querySelector: selector => (selector === '.ui-menu' ? menu : selector === '.qp-sheet' ? sheet : null),
      documentElement: { dataset: { cropX: String(crop.x), cropY: String(crop.y) } },
    },
    window: {
      addEventListener: windowEvents.addEventListener.bind(windowEvents),
      dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
      qqpet: {
        onCursor: listener => { cursorListener = listener }, onTrayClick: listener => { trayListener = listener }, onClipboard: noop,
        onPresence: noop, onFront: noop,
        setClickThrough: on => clickThrough.push(on),
        ...(native ? { setDragging: native } : {}),
        ...(initial.linux || initial.hitShape ? { setHitShape: rects => shapes.push(rects) } : {}),
      },
    },
    performance: { now: () => clock },
    AbortController,
    ShadowRoot: class {},
    innerWidth: area.width,
    innerHeight: area.height,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame },
    cancelAnimationFrame: id => frames.delete(id),
    ResizeObserver: class {
      constructor(callback) { this.callback = callback }
      observe() { observers.add(this) }
      disconnect() { observers.delete(this) }
    },
    setInterval: callback => intervals.push(callback),
    getComputedStyle: el => ({ pointerEvents: el === sheet ? 'none' : 'auto', display: 'block', visibility: 'visible', opacity: '1', ...(initial.style ?? {}) }),
    // A touch host builds an empty long-press tooltip at startup; its content is only used on demand.
    div: className => ({ className, style: {}, textContent: '', isConnected: false, remove: noop }),
    setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer },
    clearTimeout: id => timers.delete(id),
    adopt: noop,
    closeMenu: () => { menuCloses++ },
    showControl: noop,
    clearFacePoints: noop,
    showFacePoints: noop,
    showFacePointsAfterClick: noop,
    // 手机菜单顶部的宠物舞台：本 harness 里没有舞台，main.ts 走原来的布局分支。
    onStageBox: () => () => {},
    stageBox: () => null,
    petStaged: () => false,
    catchDiudiule: noop,
    releaseDiudiule: (...args) => { releases.push(args); return false },
    scheduleHide: noop,
    openMenu: noop,
    closeState: noop,
    openState: noop,
    startAutoUpdate: noop, initLanVisit: noop, initWebhook: noop, initMemory: noop, initVoice: noop,
    bootRenderer: noop, mountLanVisits: () => true,
    ...initial.ui,
  }
  const source = readFileSync(new URL('../../src/renderer/main.ts', import.meta.url), 'utf8')
  runInNewContext(stripTypeScriptTypes(source).replace(/^import .*$/gm, ''), services)

  const pointer = (type, x, y, target = pet) => {
    clock += 16
    const event = new Event(type)
    Object.assign(event, { button: 0, pointerId: 1, clientX: x - crop.x, clientY: y - crop.y })
    // Ruffle is the normal target and does not have an interaction point class.
    pet.classList = { contains: () => false }
    target.dispatchEvent(event)
  }
  return {
    info, poses, releases, pointer, save: services.save, clickThrough, shapes,
    runIntervals: () => intervals.forEach(callback => callback()),
    setPose: action => { services.machine.pose.a = action },
    readInt: key => services.window.DataCenter_ReadInt32(key),
    movieMove: (dx, dy) => services.window.API.MoveBy(dx, dy),
    startPose: () => poses.at(-1)?.s?.(),
    advance: flushFrame,
    windowPointer: (type, x, y) => pointer(type, x, y, windowEvents),
    pause: () => { services.window.__qqpetHostPaused = true; services.window.__qqpetInput({ phase: 'cancel', id: -1, x: 0, y: 0 }) },
    cursor: point => { clock += 16; cursorListener(point) },
    trayClick: click => trayListener(click),
    nativeInput: input => services.window.__qqpetInput(input),
    hiddenChanged: () => windowEvents.dispatchEvent(new Event('qqpet-hidden-change')),
    menuCloses: () => menuCloses,
    /** Which page points elementFromPoint reports on a [data-hit] element, such as an open menu. */
    hitAt: test => { hitAt = test },
    runTimers: () => {
      const pending = [...timers.values()]
      timers.clear()
      for (const callback of pending) callback()
    },
    resize: next => {
      area = next
      services.innerWidth = next.width
      services.innerHeight = next.height
      windowEvents.dispatchEvent(new Event('resize'))
      flushFrame()
    },
    rootResize: next => {
      area = next
      services.innerWidth = next.width
      services.innerHeight = next.height
      for (const observer of observers) observer.callback([{ target: services.document.documentElement }], observer)
      flushFrame()
    },
    observePosition: listener => listeners.push(listener),
    element: pet,
  }
}

for (const sex of ['GG', 'MM']) for (const stage of ['Egg', 'Kid']) test(`${sex} ${stage} drag keeps the original grab point at different sizes and offsets`, () => {
  for (const size of [96, 144, 164]) {
    for (const [offsetX, offsetY] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.85]]) {
      const { info, poses, pointer } = renderer(size, { x: 0, y: 0 }, null, stage, { sex })
      const x = 500 + size * offsetX
      const y = 300 + size * offsetY
      pointer('pointerdown', x, y)
      pointer('pointermove', x + 5, y)
      assert.equal(poses.length, 0)
      pointer('pointermove', x + 20, y + 12)
      assert.equal(info.lastX, 520)
      assert.equal(info.lastY, 312)
      assert.equal(poses[0].a, 'drag')
      assert.equal(poses[0].opt, undefined, 'the drag must use the stage-aware route')
      pointer('pointermove', x + 60, y + 40)
      assert.equal(info.lastX, 560)
      assert.equal(info.lastY, 340)
      pointer('pointerup', x + 60, y + 40)
      assert.equal(poses.at(-1).a, 'normal')
      assert.equal(info.lastX, 560)
      assert.equal(info.lastY, 340)
    }
  }
})

test('drag movies see the lift threshold and release without moving the host a second time', () => {
  const app = renderer(144)
  assert.equal(app.readInt('drag'), 0)
  assert.equal(app.readInt('unknown'), 0)
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointermove', 555, 340)
  assert.equal(app.readInt('drag'), 0, 'a press alone must not enter the held loop')
  app.pointer('pointermove', 580, 365)
  assert.equal(app.readInt('drag'), 1)
  app.pointer('pointerup', 580, 365)
  assert.equal(app.readInt('drag'), 0)
  const position = { ...app.info }
  app.movieMove(0, 10)
  assert.deepEqual(app.info, position, 'outgoing drop frames cannot shift the new pose')

  app.pointer('pointerdown', 580, 365)
  app.pointer('pointermove', 610, 385)
  assert.equal(app.readInt('drag'), 1)
  app.pointer('pointercancel', 610, 385)
  assert.equal(app.readInt('drag'), 0)

  app.pointer('pointerdown', 610, 385)
  app.pointer('pointermove', 640, 410)
  assert.equal(app.readInt('drag'), 1)
  app.pause()
  assert.equal(app.readInt('drag'), 0)
})

for (const [sex, url] of [['GG', 'pet/Action/drag.swf'], ['MM', 'pet/Action/derived/MM-drag.swf']]) test(`adult ${sex} drag uses the ${sex} scruff animation and anchors the held head under the cursor`, () => {
  for (const size of [96, 144, 164]) {
    const { info, poses, pointer, startPose, advance } = renderer(size, { x: 320, y: 100 }, null, 'Adult', { sex })
    pointer('pointerdown', 550, 340)
    pointer('pointermove', 555, 340)
    assert.equal(poses.length, 0)
    pointer('pointermove', 580, 365)
    assert.equal(poses[0].opt.url, url)
    assert.equal(info.lastX, 530, 'the standing pose must not jump while the SWF loads')
    assert.equal(info.lastY, 325)
    startPose()
    assert.equal(info.lastX, 530, 'the first lift frame keeps the original grab')
    advance(60)
    const targetX = 580 - size * 0.58, targetY = 365 - size * 0.30
    assert.ok(Math.abs(info.lastX - targetX) < Math.abs(530 - targetX))
    assert.ok(Math.abs(info.lastY - targetY) < Math.abs(325 - targetY))
    assert.notEqual(info.lastX, targetX, 'the new anchor must ease in rather than snap')
    advance(60)
    assert.ok(Math.abs(info.lastX - targetX) < 1e-8, 'alignment finishes even if the mouse stops')
    assert.ok(Math.abs(info.lastY - targetY) < 1e-8)
    pointer('pointermove', 610, 385)
    assert.ok(Math.abs(info.lastX + size * 0.58 - 610) < 1e-8)
    assert.ok(Math.abs(info.lastY + size * 0.30 - 385) < 1e-8)
    pointer('pointerup', 610, 385)
    assert.equal(poses.at(-1).a, 'normal')
  }
})

test('a late lift animation cannot move a released pet or change a new grab', () => {
  const { info, poses, pointer, advance } = renderer(144, { x: 0, y: 0 }, null, 'Adult')
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 580, 365)
  const lateStart = poses[0].s
  pointer('pointerup', 580, 365)
  const released = { ...info }
  lateStart()
  advance(120)
  assert.deepEqual(info, released)
  pointer('pointerdown', info.lastX + 10, info.lastY + 10)
  lateStart()
  pointer('pointermove', released.lastX + 15, released.lastY + 10)
  // Under the lift threshold the press is still a click and the pet stays put (#113).
  assert.equal(info.lastX, released.lastX)
  assert.equal(info.lastY, released.lastY)
})

test('jitter below the lift threshold does not nudge a clicked pet (#113)', () => {
  const { info, pointer } = renderer(144)
  const before = { ...info }
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 554, 343)
  pointer('pointermove', 546, 337)
  pointer('pointerup', 553, 342)
  assert.deepEqual(info, before)
})

test('cancelling an anchor transition stops further frames without a fling', () => {
  const { info, pointer, startPose, advance, releases } = renderer(144, { x: 0, y: 0 }, null, 'Adult')
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 580, 365)
  startPose()
  advance(32)
  pointer('pointermove', 600, 380)
  pointer('pointercancel', 600, 380)
  const cancelled = { ...info }
  advance(120)
  assert.deepEqual(info, cancelled)
  assert.deepEqual(releases.at(-1), [false, 0, 0])
})

test('drag coordinates account for the cropped mobile overlay', () => {
  const { info, pointer } = renderer(144, { x: 320, y: 100 })
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 580, 365)
  assert.equal(info.lastX, 530)
  assert.equal(info.lastY, 325)
})

test('a lifted pet follows the cursor past the screen edge and is clamped on release', () => {
  const { info, pointer } = renderer(144)
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 30, 350)
  assert.equal(info.lastX, -20)
  assert.equal(info.lastY, 310)
  pointer('pointerup', 30, 350)
  assert.equal(info.lastX, 0)
  assert.equal(info.lastY, 310)
})

test('pointer cancellation ends the shared drag without a fling', () => {
  const { pointer, releases } = renderer(144)
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 610, 380)
  pointer('pointercancel', 610, 380)
  assert.deepEqual(releases.at(-1), [false, 0, 0])
})

test('host pause cancels the active DOM gesture and removes its listeners', () => {
  const { pointer, pause, releases, info } = renderer(144)
  pointer('pointerdown', 550, 340)
  pointer('pointermove', 610, 380)
  pause()
  assert.deepEqual(releases.at(-1), [false, 0, 0])
  const position = { ...info }
  pointer('pointermove', 700, 430)
  pointer('pointerup', 700, 430)
  assert.deepEqual(info, position)
  assert.equal(releases.length, 1)
})

test('the renderer keeps a peeking pet attached through a staged rotation and publishes its position', () => {
  const initial = { x: 688, y: 493, pose: 'hideright', area: { width: 834, height: 1194 } }
  const app = renderer(146, { x: 0, y: 0 }, null, 'Kid', initial)
  const changed = []
  app.observePosition(key => changed.push(key))
  app.resize({ width: 1194, height: 1194 })
  app.resize({ width: 1194, height: 834 })
  assert.equal(app.info.lastX, 1048)
  assert.ok(Math.abs(app.info.lastY - 493 * 688 / 1048) < 1e-8)
  assert.equal(app.element.style.left, '1048px')
  assert.ok(changed.includes('lastX'), 'existing position subscribers must follow the resized pet')
  assert.ok(changed.includes('lastY'))
  app.resize({ width: 834, height: 1194 })
  assert.equal(app.info.lastX, 688)
  assert.ok(Math.abs(app.info.lastY - 493) < 1e-8)
})

test('rotation cancels an old grab point before applying the new viewport position', () => {
  const app = renderer(146, { x: 0, y: 0 }, null, 'Kid', { x: 600, y: 493, area: { width: 834, height: 1194 } })
  app.pointer('pointerdown', 650, 530)
  app.resize({ width: 1194, height: 834 })
  assert.deepEqual(app.releases.at(-1), [false, 0, 0])
  assert.ok(Math.abs(app.info.lastX - 600 * 1048 / 688) < 1e-8)
  const position = { ...app.info }
  app.pointer('pointermove', 700, 550)
  app.pointer('pointerup', 700, 550)
  assert.deepEqual(app.info, position)
})

test('the settled root viewport repairs a rotation with no second window resize event', () => {
  const app = renderer(146, { x: 0, y: 0 }, null, 'Kid', { x: 688, y: 315, pose: 'hideright', area: { width: 834, height: 1194 } })
  app.resize({ width: 854, height: 834 })
  assert.equal(app.info.lastX, 708)
  const landscapeY = 315 * 688 / 1048
  assert.ok(Math.abs(app.info.lastY - landscapeY) < 1e-8)
  app.rootResize({ width: 1194, height: 834 })
  assert.equal(app.info.lastX, 1048)
  assert.ok(Math.abs(app.info.lastY - landscapeY) < 1e-8)
  assert.equal(app.element.style.left, '1048px')
  app.rootResize({ width: 834, height: 1194 })
  assert.equal(app.info.lastX, 688)
  assert.ok(Math.abs(app.info.lastY - 315) < 1e-8)
})

test('the menu survives the cursor briefly overshooting it, and closes once the cursor stays on the desktop', () => {
  const app = renderer(144)
  app.hitAt((x, y) => x >= 100 && x < 210 && y >= 100 && y < 300)
  app.cursor({ x: 150, y: 200 })
  app.cursor({ x: 260, y: 200 })
  app.cursor({ x: 200, y: 200 })
  app.runTimers()
  assert.equal(app.menuCloses(), 0)

  app.cursor({ x: 260, y: 200 })
  app.cursor({ x: 300, y: 220 })
  assert.equal(app.menuCloses(), 0)
  app.runTimers()
  assert.equal(app.menuCloses(), 1)
})

test('a cursor leaving the window for the tray keeps the menu open', () => {
  const app = renderer(144)
  app.cursor({ x: 300, y: 220 })
  app.cursor({ x: 300, y: 1200 })
  app.runTimers()
  assert.equal(app.menuCloses(), 0)
})

test('hiding the pet releases its old hit box and showing it restores interaction', () => {
  const app = renderer(144)
  app.element.hidden = false
  app.cursor({ x: 550, y: 340 })
  assert.deepEqual(app.clickThrough, [false])
  app.save.settings.hidden = true
  app.cursor({ x: 551, y: 340 })
  assert.deepEqual(app.clickThrough, [false, true])
  app.save.settings.hidden = false
  app.cursor({ x: 552, y: 340 })
  assert.deepEqual(app.clickThrough, [false, true, false])
})

test('a pet restored hidden does not block clicks, but its open panels still accept them', () => {
  const app = renderer(144)
  app.element.hidden = false
  app.save.settings.hidden = true
  app.cursor({ x: 550, y: 340 })
  assert.deepEqual(app.clickThrough, [])
  app.hitAt((x, y) => x >= 100 && x < 210 && y >= 100 && y < 300)
  app.cursor({ x: 150, y: 200 })
  assert.deepEqual(app.clickThrough, [false])
  app.cursor({ x: 550, y: 340 })
  assert.deepEqual(app.clickThrough, [false, true])
})

test('hidden pets reject DOM dragging and context menus even if an event reaches them', () => {
  let menus = 0
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', { ui: { openMenu: () => { menus++ } } })
  app.save.settings.hidden = true
  app.pointer('contextmenu', 550, 340)
  assert.equal(menus, 0)
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointermove', 610, 380)
  app.pointer('pointerup', 610, 380)
  assert.equal(app.info.lastX, 500)
  assert.equal(app.info.lastY, 300)
  assert.equal(app.poses.length, 0)
})

test('hidden pets reject native input and release click interception without another mouse move', () => {
  const app = renderer(144)
  app.element.hidden = false
  app.cursor({ x: 550, y: 340 })
  app.save.settings.hidden = true
  app.hiddenChanged()
  assert.deepEqual(app.clickThrough, [false, true])
  for (const phase of ['begin', 'move', 'end']) app.nativeInput({ phase, id: 1, x: 610, y: 380 })
  assert.equal(app.info.lastX, 500)
  assert.equal(app.info.lastY, 300)
  assert.equal(app.poses.length, 0)
  app.save.settings.hidden = false
  app.hiddenChanged()
  assert.deepEqual(app.clickThrough, [false, true, false])
})

test('hiding cancels an active gesture and releases its pointer capture', () => {
  const app = renderer(144)
  app.pointer('pointerdown', 550, 340)
  assert.equal(app.element.hasPointerCapture(1), true)
  app.save.settings.hidden = true
  app.hiddenChanged()
  assert.equal(app.element.hasPointerCapture(1), false)
  assert.deepEqual(app.releases.at(-1), [false, 0, 0])
  app.pointer('pointermove', 610, 380)
  assert.equal(app.info.lastX, 500)
})

for (const edge of ['hideleft', 'hideright']) test(`${edge} ignores the transparent movie box even with a data-hit ancestor (#74)`, () => {
  let menus = 0
  const right = edge === 'hideright'
  const app = renderer(160, undefined, null, 'Adult', {
    x: right ? 1760 : 0, y: 100, pose: edge, petDOM: true,
    peek: { left: right ? 0.8 : 0, top: 0.3, right: right ? 1 : 0.2, bottom: 0.9 },
    ui: { openMenu: () => { menus++ } },
  })
  const blank = app.info.lastX + (right ? 40 : 120), visible = app.info.lastX + (right ? 150 : 10)
  app.cursor({ x: blank, y: 180 })
  assert.deepEqual(app.clickThrough, [])
  app.pointer('contextmenu', blank, 180)
  app.pointer('pointerdown', blank, 180)
  assert.equal(menus, 0)
  assert.equal(app.element.hasPointerCapture(1), false)
  app.cursor({ x: visible, y: 180 })
  assert.deepEqual(app.clickThrough, [false])
  app.pointer('contextmenu', visible, 180)
  assert.equal(menus, 1)
  app.pointer('pointerdown', visible, 180)
  assert.equal(app.element.hasPointerCapture(1), true)
  app.pointer('pointermove', visible + (right ? -40 : 40), 180)
  app.pointer('pointerup', visible + (right ? -40 : 40), 180)
  assert.equal(app.releases.at(-1)[0], true, 'the visible sliver can still be dragged')
})

test('a movie retracting under a stationary desktop cursor releases click interception (#74)', () => {
  const peek = { left: 0, top: 0, right: 1, bottom: 1 }
  const app = renderer(160, undefined, async () => ({ x: 550, y: 340 }), 'Adult', { pose: 'hideright', peek, petDOM: true })
  app.cursor({ x: 550, y: 340 })
  assert.deepEqual(app.clickThrough, [false])
  peek.left = 0.8
  app.runIntervals()
  assert.deepEqual(app.clickThrough, [false, true])
  app.setPose('normal')
  app.runIntervals()
  assert.deepEqual(app.clickThrough, [false, true, false])
})

test('Linux input shapes contain the peek, not its transparent parent and players (#74)', () => {
  const app = renderer(160, undefined, null, 'Adult', {
    x: 1760, y: 100, pose: 'hideright', linux: true,
    peek: { left: 0.8, top: 0.3, right: 1, bottom: 0.9 },
  })
  app.runIntervals()
  assert.deepEqual(JSON.parse(JSON.stringify(app.shapes.at(-1))), [{ x: 1888, y: 148, width: 32, height: 96 }])
  app.element.style.backgroundImage = 'url(scene.gif)'
  app.runIntervals()
  assert.equal(app.shapes.at(-1)[0].width, 160, 'an equipped scene still covers the full pet box')
  app.element.hidden = true
  app.runIntervals()
  assert.deepEqual(JSON.parse(JSON.stringify(app.shapes.at(-1))), [])
})

test('a panel remains interactive beside a peeking pet (#74)', () => {
  const app = renderer(160, undefined, null, 'Adult', { pose: 'hideright', peek: { left: 0.8, top: 0.3, right: 1, bottom: 0.9 } })
  app.hitAt((x, y) => x === 550 && y === 340)
  app.cursor({ x: 550, y: 340 })
  assert.deepEqual(app.clickThrough, [false])
})

// ---- phone hit shape: Android windows take touches only over the pixels drawn now ----------
// The overlay window stays the conservative crop (margin + animation history); the touchable
// region inside it follows the current frame, so transparent window pixels can pass through.

const rects = app => JSON.parse(JSON.stringify(app.shapes.at(-1)))

test('a touch host reports the peeking pet pixels, not its conservative box', () => {
  const app = renderer(160, undefined, null, 'Adult', {
    x: 1760, y: 100, pose: 'hideright', touch: true, hitShape: true,
    peek: { left: 0.8, top: 0.3, right: 1, bottom: 0.9 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 1888, y: 148, width: 32, height: 96 }])
})

test('a touch host follows the current frame even in a plain standing pose', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 540, y: 340, width: 80, height: 80 }])
})

test('a desktop host still reports the whole pet box for a standing pet', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, hitShape: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 500, y: 300, width: 160, height: 160 }])
})

test('an equipped scene keeps the whole pet box touchable on a touch host', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, pose: 'hideright', touch: true, hitShape: true,
    petBg: 'url(scene.gif)', peek: { left: 0.8, top: 0.3, right: 1, bottom: 0.9 },
  })
  app.runIntervals()
  // The whole box (the scene bitmap) plus the player's own pixels: the union is still the pet box.
  assert.deepEqual(rects(app), [
    { x: 500, y: 300, width: 160, height: 160 },
    { x: 628, y: 348, width: 32, height: 96 },
  ])
})

test('a hidden scene layer falls back to the player pixels on a touch host', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true,
    petBg: 'url(scene.gif)', petBgHidden: true, peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 540, y: 340, width: 80, height: 80 }])
})

test('a tablet popup menu adds a full-page catch-all target on a touch host', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true, menu: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  // The pet pixels first, then the catch-all a tap outside the menu must land on.
  assert.deepEqual(rects(app), [
    { x: 540, y: 340, width: 80, height: 80 },
    { x: 0, y: 0, width: 1920, height: 1080 },
  ])
})

test('without a popup menu a touch host adds no full-page target', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 540, y: 340, width: 80, height: 80 }])
})

test('a desktop popup menu keeps its old Linux hit shape', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, hitShape: true, menu: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 500, y: 300, width: 160, height: 160 }])
})

test('a hidden pet reports no touchable pixels to a touch host', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', { x: 500, y: 300, touch: true, hitShape: true })
  app.save.settings.hidden = true
  app.runIntervals()
  assert.deepEqual(rects(app), [])
})

test('a touch host does not re-run hover hit testing from a stale point', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', { x: 500, y: 300, touch: true, hitShape: true })
  // Enabling setHitShape starts the shape tick on Android too; it must not close a panel opened elsewhere.
  app.runIntervals()
  app.runTimers()
  assert.equal(app.menuCloses(), 0)
})

test('a WebView without Element.checkVisibility still reports the visible pet pixels', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true, noCheckVisibility: true,
    peek: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 540, y: 340, width: 80, height: 80 }])
})

test('a WebView without Element.checkVisibility still reports panel pixels', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, hitShape: true, point: true, noCheckVisibility: true,
  })
  // Pre-Chrome-105 Android WebViews throw here, which used to abort the whole setHitShape tick.
  app.runIntervals()
  assert.ok(rects(app).some(r => r.x === 100 && r.y === 100 && r.width === 10 && r.height === 10), JSON.stringify(rects(app)))
})

for (const [name, style] of [
  ['display: none', { display: 'none' }],
  ['visibility: hidden', { visibility: 'hidden' }],
  ['opacity: 0', { opacity: '0' }],
]) test(`the checkVisibility fallback drops an element with ${name}`, () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, hitShape: true, point: true, noCheckVisibility: true, style,
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 500, y: 300, width: 160, height: 160 }])
})

test('a touch host reports the opening sheet layer even while it ignores input', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true, sheet: true,
  })
  // openPhoneMenu disables the layer for 220ms; its full-page rect must still reach the native window.
  app.runIntervals()
  assert.deepEqual(rects(app), [
    { x: 500, y: 300, width: 160, height: 160 },
    { x: 0, y: 0, width: 1920, height: 1080 },
  ])
})

test('a phone sheet reports its full-page root but no descendant hit rectangles', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, touch: true, hitShape: true, sheet: true,
    sheetChildren: [
      { rect: { x: 40, y: 500, width: 300, height: 64 } },
      { rect: { x: 40, y: 564, width: 300, height: 64 } },
    ],
  })
  app.runIntervals()
  // Every row of the phone menu lives inside the sheet's full-page layer; scanning them adds no input
  // rectangle and only makes the 50 ms tick scale with the menu DOM.
  assert.deepEqual(rects(app), [
    { x: 500, y: 300, width: 160, height: 160 },
    { x: 0, y: 0, width: 1920, height: 1080 },
  ])
})

test('the modern hit visibility check treats an opacity:0 layer as invisible', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, hitShape: true,
    // Chrome's checkVisibility({visibilityProperty:true}) returns true for this layer; only
    // opacityProperty:true reports it as invisible.
    extraHits: [{
      rect: { x: 10, y: 10, width: 30, height: 30 },
      checkVisibility: (options) => options.opacityProperty !== true,
    }],
  })
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 500, y: 300, width: 160, height: 160 }])
})

test('a touch host keeps the whole page touchable while a finger drags the pet', () => {
  const app = renderer(160, { x: 0, y: 0 }, null, 'Egg', { x: 500, y: 300, touch: true, hitShape: true })
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointermove', 600, 340)
  app.runIntervals()
  assert.deepEqual(rects(app), [{ x: 0, y: 0, width: 1920, height: 1080 }])
})

// ---- phone pet: tap opens the menu, drag moves it, system bars are edges -----------------

/** Services a phone host provides; a phone layout is on and reports system-bar insets. */
const phoneServices = (top = 0, bottom = 0) => ({
  phoneUI: () => true,
  applyPhoneClass: () => true,
  safeInset: side => (side === 'top' ? top : side === 'bottom' ? bottom : 0),
})

test('a phone click opens the pet menu at the finger', () => {
  const menus = []
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, ui: { ...phoneServices(), openMenu: at => menus.push(at) },
  })
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointerup', 550, 340)
  // The panel opens on the next task, after the tap's own click has been dispatched and gone to the pet.
  app.runTimers()
  // The menu arguments were built inside the sandbox realm; compare their data, not prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(menus)), [{ x: 550, y: 340, pet: true }])
})

test('a desktop click keeps its old behaviour and opens no menu', () => {
  const menus = []
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', { x: 500, y: 300, ui: { openMenu: at => menus.push(at) } })
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointerup', 550, 340)
  assert.deepEqual(menus, [], 'desktop clicks belong to the face hotspots')
})

test('a phone drag moves the pet and never opens the menu on release', () => {
  const menus = []
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, ui: { ...phoneServices(), openMenu: at => menus.push(at) },
  })
  app.pointer('pointerdown', 550, 340)
  app.pointer('pointermove', 570, 340)
  app.pointer('pointerup', 570, 340)
  assert.equal(app.info.lastX, 520)
  assert.equal(app.info.lastY, 300)
  assert.deepEqual(menus, [])
})

test('a phone pet is clamped between the status and navigation bars', () => {
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 100, y: 0, area: { width: 412, height: 892 }, ui: phoneServices(24, 34),
  })
  assert.equal(app.info.lastX, 100)
  assert.equal(app.info.lastY, 24, 'y=0 would sit under the status bar')
  // Dragged above the status bar it follows the finger, then springs back below the inset.
  app.pointer('pointerdown', 150, 80)
  app.pointer('pointermove', 150, -60)
  assert.equal(app.info.lastY, -116, 'while held the pet follows the finger')
  app.pointer('pointerup', 150, -60)
  assert.equal(app.info.lastY, 24)
  // A rotation that shortens the page cannot leave it under the bars either.
  app.resize({ width: 412, height: 300 })
  assert.equal(app.info.lastY, 24)
})

test('the phone class is applied at startup and refreshed on every resize', () => {
  let applied = 0
  const app = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, area: { width: 412, height: 892 },
    ui: { ...phoneServices(), applyPhoneClass: () => { applied++ } },
  })
  assert.equal(applied, 1)
  app.resize({ width: 892, height: 412 })
  assert.equal(applied, 2, 'a rotation re-checks whether the phone layout applies')
})

test('the phone entry point is the menu panel, not the floating icon bar', () => {
  let shown = 0
  const phone = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, ui: { ...phoneServices(), showControl: () => { shown++ } },
  })
  phone.save.settings.petBar = true
  phone.pointer('pointerdown', 550, 340)
  assert.equal(shown, 0, 'the phone does not pop the desktop icon bar')
  phone.pointer('pointerup', 550, 340)

  const desktop = renderer(144, { x: 0, y: 0 }, null, 'Egg', {
    x: 500, y: 300, ui: { showControl: () => { shown++ } },
  })
  desktop.save.settings.petBar = true
  desktop.pointer('pointerdown', 550, 340)
  assert.equal(shown, 1, 'the desktop keeps the icon bar')
})
