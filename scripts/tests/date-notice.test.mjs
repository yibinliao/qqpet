// Date-notice throttling contracts: the pure throttle core, the calendar/ai modules that
// must use it, and the pet/main wiring that must stop repeating itself.
//
// Every behaviour below is derived from the change requirement; the production code is
// loaded as-is (VM injection for the renderer modules, direct import for the pure core) so
// the tests fail for the missing behaviour instead of a mocked approximation.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

// Renderer modules are bundled with extensionless relative imports; teach Node the same
// resolution for the source tree this test imports into the VM.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL &&
        /\/src\/(?:shared\/(?:pet-runtime|sync)|renderer)\//.test(context.parentURL) &&
        /\.[cm]?[jt]s$/.test(specifier) === false && specifier.endsWith('.json') === false) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})

const sourceOf = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8')

let throttleModule = null
/** The new pure throttle core; every other contract in this file depends on it. */
async function speechThrottle() {
  const path = new URL('../../src/renderer/pet/speech-throttle.ts', import.meta.url)
  assert.ok(
    existsSync(path),
    'src/renderer/pet/speech-throttle.ts must exist: it is the shared throttle core for date, countdown, weekend, greeting, welcome-back and clipboard lines',
  )
  if (throttleModule === null) throttleModule = await import(path.href)
  return throttleModule
}

/** Import from a VM module object; a missing export is reported as the contract failure it is. */
function exported(value, name, owner) {
  assert.equal(typeof value, 'function', `${owner} must export ${name}()`)
  return value
}

/** Local wall-clock milliseconds for the fixture date; time zone independent because it is also local when formatted. */
const at = (year, month, dayOfMonth, hour = 0, minute = 0) =>
  new Date(year, month - 1, dayOfMonth, hour, minute, 0, 0).getTime()

function fakeStorage(entries = {}) {
  const data = new Map(Object.entries(entries))
  return {
    data,
    getItem(key) { return data.has(String(key)) ? data.get(String(key)) : null },
    setItem(key, value) { data.set(String(key), String(value)) },
    removeItem(key) { data.delete(String(key)) },
    clear() { data.clear() },
  }
}

/** A Date the module under test sees; `at()` moves the wall clock. */
function fakeClock(initial) {
  let now = initial
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  return {
    Date: FakeDate,
    at(year, month, dayOfMonth, hour = 0, minute = 0) {
      now = new Date(year, month - 1, dayOfMonth, hour, minute, 0, 0).getTime()
      return now
    },
    set(value) { now = value },
  }
}

// ---------------------------------------------------------------------------
// Renderer source -> VM
// ---------------------------------------------------------------------------

/** Replace every `import`/`export ... from` with a destructuring from an injected object. */
function transformImports(source, provide) {
  const modules = []
  const varOf = (specifier) => {
    const found = modules.find((entry) => entry.specifier === specifier)
    if (found) return found.name
    const name = `__qqpetModule${modules.length}`
    modules.push({ specifier, name, value: provide(specifier) })
    return name
  }
  let code = source
  // `export * from`, `export * as ns from`, `export { a } from` are re-exports only.
  code = code.replace(/^[ \t]*export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+(['"])([^'"]+)\1[ \t]*;?/gm, '')
  // Side-effect imports contribute nothing this harness can observe.
  code = code.replace(/^[ \t]*import\s+(['"])([^'"]+)\1[ \t]*;?/gm, '')
  code = code.replace(
    /^[ \t]*import\s+(type\s+)?([\s\S]*?)\s+from\s+(['"])([^'"]+)\3[ \t]*;?/gm,
    (match, typeOnly, rawClause, quote, specifier) => {
      if (typeOnly) return ''
      const clause = rawClause.trim()
      if (clause === '') return ''
      const name = varOf(specifier)
      const statements = []
      const braceAt = clause.indexOf('{')
      const defaultPart = (braceAt >= 0 ? clause.slice(0, braceAt) : clause).replace(/,\s*$/, '').trim()
      if (defaultPart !== '' && defaultPart.startsWith('*') === false) {
        statements.push(`const ${defaultPart} = ${name}.default ?? ${name};`)
      }
      if (braceAt >= 0) {
        const members = clause.slice(braceAt + 1, clause.lastIndexOf('}'))
          .split(',')
          .map((member) => member.trim())
          .filter((member) => member !== '' && member.startsWith('type ') === false)
        if (members.length > 0) statements.push(`const { ${members.join(', ')} } = ${name};`)
      }
      if (clause.startsWith('*')) {
        statements.push(`const ${clause.replace(/^\*\s+as\s+/, '').trim()} = ${name};`)
      }
      return statements.join('\n')
    },
  )
  code = code.replace(/^([ \t]*)export\s+/gm, '$1')
  return { code: stripTypeScriptTypes(code), modules }
}

/** Compiled logic plus a controlled wall clock and storage for one renderer module. */
function runRendererModule({ relative, provide, globals, expose }) {
  const compiled = transformImports(sourceOf(relative), provide)
  const context = { ...globals }
  for (const entry of compiled.modules) context[entry.name] = entry.value
  vm.createContext(context)
  const fields = expose
    .map((name) => `${name}: typeof ${name} === 'undefined' ? undefined : ${name}`)
    .join(', ')
  vm.runInContext(`${compiled.code}\nthis.__qqpetTest = { ${fields} };`, context)
  return context.__qqpetTest
}

// ---------------------------------------------------------------------------
// 1. Pure throttle core (src/renderer/pet/speech-throttle.ts)
// ---------------------------------------------------------------------------

test('localDayKey renders the local calendar day', async () => {
  const { localDayKey } = await speechThrottle()
  exported(localDayKey, 'localDayKey', 'speech-throttle')
  assert.equal(localDayKey(at(2026, 11, 26, 0, 30)), '2026-11-26')
  assert.equal(localDayKey(at(2026, 11, 26, 23, 59)), '2026-11-26')
  assert.equal(localDayKey(at(2026, 11, 27, 0, 0)), '2026-11-27')
  assert.equal(localDayKey(at(2026, 1, 5, 12, 0)), '2026-01-05')
  assert.equal(localDayKey(at(2027, 12, 31, 12, 0)), '2027-12-31')
})

test('the date line may be said once per natural day, and a restart remembers it', async () => {
  const { createSpeechThrottle } = await speechThrottle()
  exported(createSpeechThrottle, 'createSpeechThrottle', 'speech-throttle')
  const storage = fakeStorage()
  const throttle = createSpeechThrottle(storage)
  const morning = at(2026, 11, 26, 9, 0)

  assert.equal(throttle.canSayDate(morning), true)
  assert.equal(throttle.canSayDate(morning), true, 'checking must not consume the day')
  throttle.markDateSaid(morning)
  assert.ok(storage.data.size > 0, 'the day marker must be persisted, not kept only in memory')
  assert.equal(throttle.canSayDate(morning), false)
  assert.equal(throttle.canSayDate(at(2026, 11, 26, 23, 59)), false, 'the same natural day stays used')

  const restarted = createSpeechThrottle(storage)
  assert.equal(restarted.canSayDate(morning), false, 'a restart on the same day must not replay the date line')

  assert.equal(restarted.canSayDate(at(2026, 11, 27, 0, 0)), true, 'the line resets at local midnight')
  assert.equal(restarted.canSayDate(at(2026, 11, 27, 9, 0)), true)
})

test('countdown and weekend lines may each be said once per natural day', async () => {
  const { createSpeechThrottle } = await speechThrottle()
  const morning = at(2026, 11, 26, 9, 0)
  const nextDay = at(2026, 11, 27, 9, 0)

  for (const kind of ['Countdown', 'Weekend']) {
    const storage = fakeStorage()
    const throttle = createSpeechThrottle(storage)
    const canSay = throttle[`canSay${kind}`].bind(throttle)
    const markSaid = throttle[`mark${kind}Said`].bind(throttle)
    assert.equal(canSay(morning), true, `${kind} line is available on a fresh day`)
    markSaid(morning)
    assert.equal(canSay(morning), false, `${kind} line is used up for the day`)
    assert.equal(createSpeechThrottle(storage)[`canSay${kind}`](morning), false, `${kind} marker survives a restart`)
    assert.equal(canSay(nextDay), true, `${kind} line resets on the next natural day`)
  }
})

test('a greeting is once per time-of-day bucket per day, and buckets are independent', async () => {
  const { createSpeechThrottle } = await speechThrottle()
  const storage = fakeStorage()
  const throttle = createSpeechThrottle(storage)
  const morning = at(2026, 11, 26, 9, 0)
  const noon = at(2026, 11, 26, 12, 0)

  assert.equal(throttle.canGreetBucket('8', morning), true)
  throttle.markGreetBucket('8', morning)
  assert.equal(throttle.canGreetBucket('8', morning), false)
  assert.equal(throttle.canGreetBucket('12', morning), true, 'a later bucket is a new greeting opportunity')
  throttle.markGreetBucket('12', morning)

  const restarted = createSpeechThrottle(storage)
  assert.equal(restarted.canGreetBucket('8', morning), false, 'a restart keeps the morning bucket used')
  assert.equal(restarted.canGreetBucket('8', at(2026, 11, 27, 9, 0)), true, 'the next day frees every bucket')
  assert.equal(restarted.canGreetBucket('12', noon), false)
})

test('welcome back ignores absences shorter than five minutes', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, PRESENCE_MIN_AWAY_MS, WELCOME_BACK_LINES } = api
  assert.equal(PRESENCE_MIN_AWAY_MS, 5 * 60_000)
  assert.ok(Array.isArray(WELCOME_BACK_LINES), 'WELCOME_BACK_LINES must be exported')
  assert.ok(WELCOME_BACK_LINES.length >= 5, 'the welcome-back pool needs at least five lines')
  for (const line of WELCOME_BACK_LINES) {
    assert.equal(typeof line, 'string')
    assert.ok(line.length > 0)
  }
  assert.equal(new Set(WELCOME_BACK_LINES).size, WELCOME_BACK_LINES.length, 'the welcome-back pool repeats a line')

  const throttle = createSpeechThrottle(fakeStorage())
  const now = at(2026, 11, 26, 9, 0)
  assert.equal(throttle.takeWelcomeBack(0, now), null)
  assert.equal(throttle.takeWelcomeBack(PRESENCE_MIN_AWAY_MS - 1, now), null, 'a quick trip must not be greeted')
  assert.equal(throttle.takeWelcomeBack(1_000, now), null)
  const line = throttle.takeWelcomeBack(PRESENCE_MIN_AWAY_MS, now)
  assert.ok(WELCOME_BACK_LINES.includes(line), 'a real return picks a welcome-back line')
})

test('welcome back waits out the two hour cooldown before repeating, rotating the line', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, PRESENCE_COOLDOWN_MS, WELCOME_BACK_LINES } = api
  assert.equal(PRESENCE_COOLDOWN_MS, 2 * 60 * 60_000)
  const throttle = createSpeechThrottle(fakeStorage())
  const now = at(2026, 11, 26, 8, 0)

  const first = throttle.takeWelcomeBack(6 * 60_000, now)
  assert.ok(WELCOME_BACK_LINES.includes(first))
  assert.equal(throttle.takeWelcomeBack(6 * 60_000, now + PRESENCE_COOLDOWN_MS - 60_000), null, 'inside the cooldown a return is silent')
  const second = throttle.takeWelcomeBack(6 * 60_000, now + PRESENCE_COOLDOWN_MS + 60_000)
  assert.ok(WELCOME_BACK_LINES.includes(second))
  assert.notEqual(second, first, 'the next welcome back must not repeat the previous line')
  const third = throttle.takeWelcomeBack(6 * 60_000, now + 2 * (PRESENCE_COOLDOWN_MS + 60_000))
  assert.ok(WELCOME_BACK_LINES.includes(third))
  assert.notEqual(third, second)
})

test('welcome back stops after three returns a day and starts over the next day', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, PRESENCE_COOLDOWN_MS, PRESENCE_MAX_PER_DAY } = api
  assert.equal(PRESENCE_MAX_PER_DAY, 3)
  const throttle = createSpeechThrottle(fakeStorage())
  const now = at(2026, 11, 26, 8, 0)
  const gap = PRESENCE_COOLDOWN_MS + 60_000

  for (let index = 0; index < PRESENCE_MAX_PER_DAY; index++) {
    assert.ok(throttle.takeWelcomeBack(6 * 60_000, now + index * gap), `return ${index + 1} of the day is welcome`)
  }
  assert.equal(throttle.takeWelcomeBack(6 * 60_000, now + PRESENCE_MAX_PER_DAY * gap), null, 'the fourth return of the day is silent')

  const tomorrow = at(2026, 11, 27, 8, 0)
  assert.ok(throttle.takeWelcomeBack(6 * 60_000, tomorrow), 'the daily count resets at local midnight')
  assert.ok(throttle.takeWelcomeBack(6 * 60_000, tomorrow + gap))
})

test('welcome back honors an explicit pick index', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, PRESENCE_MIN_AWAY_MS, WELCOME_BACK_LINES } = api
  const now = at(2026, 11, 26, 7, 0)
  assert.equal(createSpeechThrottle(fakeStorage()).takeWelcomeBack(PRESENCE_MIN_AWAY_MS, now, 0), WELCOME_BACK_LINES[0])
  assert.equal(createSpeechThrottle(fakeStorage()).takeWelcomeBack(PRESENCE_MIN_AWAY_MS, now, 2), WELCOME_BACK_LINES[2])
})

test('pickWithoutRecent never re-picks a recent entry and never deadlocks', async () => {
  const { pickWithoutRecent } = await speechThrottle()
  exported(pickWithoutRecent, 'pickWithoutRecent', 'speech-throttle')
  const keyOf = (item) => item.id
  const first = (list) => list[0]
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const recent = []

  const picked = []
  for (let index = 0; index < 3; index++) {
    const item = pickWithoutRecent(items, recent, keyOf, first)
    assert.ok(item, 'a pick must never be null while candidates exist')
    picked.push(item.id)
    recent.push(item.id)
  }
  assert.deepEqual(picked, ['a', 'b', 'c'], 'recent entries are skipped until the pool is exhausted')

  const wrapped = pickWithoutRecent(items, ['a', 'b', 'c'], keyOf, first)
  assert.ok(wrapped, 'an exhausted pool still returns an item instead of looping or returning null')
  assert.notEqual(wrapped.id, 'c', 'only the most recent entry is avoided once everything was seen')

  const single = [{ id: 'only' }]
  assert.deepEqual(pickWithoutRecent(single, ['only'], keyOf, first), { id: 'only' }, 'a one-item pool can still return that item')

  const pair = pickWithoutRecent([{ id: 'a' }, { id: 'b' }], ['a', 'b'], keyOf, first)
  assert.equal(pair.id, 'a', 'a fully seen pool avoids only its last entry')
})

test('clipboard remarks respect the thirty second cooldown and the ten minute dedup', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, CLIPBOARD_COOLDOWN_MS, CLIPBOARD_DEDUP_MS } = api
  assert.equal(CLIPBOARD_COOLDOWN_MS, 30_000)
  assert.equal(CLIPBOARD_DEDUP_MS, 10 * 60_000)
  const throttle = createSpeechThrottle(fakeStorage())
  const now = at(2026, 11, 26, 10, 0)

  assert.equal(throttle.shouldRemarkClipboard('', now), false)
  assert.equal(throttle.shouldRemarkClipboard('   \n\t ', now), false)
  assert.equal(throttle.shouldRemarkClipboard('hello world', now), true)
  assert.equal(throttle.shouldRemarkClipboard('different text', now + 1_000), false, 'a copy inside the cooldown stays silent')
  assert.equal(throttle.shouldRemarkClipboard('hello world', now + CLIPBOARD_COOLDOWN_MS + 1_000), false, 'the same text is not remarked again within ten minutes')
  assert.equal(throttle.shouldRemarkClipboard('  hello world  ', now + CLIPBOARD_COOLDOWN_MS + 2_000), false, 'leading/trailing spaces do not make it new text')
  assert.equal(throttle.shouldRemarkClipboard('something else', now + CLIPBOARD_COOLDOWN_MS + 3_000), true, 'different text is allowed once the cooldown passed')
  assert.equal(throttle.shouldRemarkClipboard('hello world', now + CLIPBOARD_DEDUP_MS + 60_000), true, 'the same text is allowed again after ten minutes')
})

test('a backwards clock jump does not pin the welcome-back or clipboard cooldown', async () => {
  const api = await speechThrottle()
  const { createSpeechThrottle, PRESENCE_MIN_AWAY_MS, WELCOME_BACK_LINES } = api
  const now = at(2026, 11, 26, 10, 0)
  // The host clock is corrected backwards after the markers were written, so they now sit in the future.
  const rolledBack = now - 5 * 60_000

  const presence = createSpeechThrottle(fakeStorage())
  assert.ok(WELCOME_BACK_LINES.includes(presence.takeWelcomeBack(PRESENCE_MIN_AWAY_MS, now)))
  assert.ok(
    presence.takeWelcomeBack(PRESENCE_MIN_AWAY_MS, rolledBack),
    'a marker written in the future must not keep a real return silent at the corrected wall clock',
  )

  const clipboard = createSpeechThrottle(fakeStorage())
  assert.equal(clipboard.shouldRemarkClipboard('hello world', now), true)
  assert.equal(
    clipboard.shouldRemarkClipboard('hello world', rolledBack),
    true,
    'a dedup marker written in the future must not keep the same text silent at the corrected wall clock',
  )
  assert.equal(
    clipboard.shouldRemarkClipboard('another copy', rolledBack),
    false,
    'the cooldown re-arms from the corrected clock instead of staying stuck',
  )
})

test('clipboard dedup stores only a digest, never the copied text', async () => {
  const { createSpeechThrottle } = await speechThrottle()
  const storage = fakeStorage()
  const throttle = createSpeechThrottle(storage)
  const secret = 'private clipboard payload 超级私密内容 42'
  const now = at(2026, 11, 26, 10, 0)

  assert.equal(throttle.shouldRemarkClipboard(secret, now), true)
  const persisted = [...storage.data.values()].join('\n')
  assert.equal(persisted.includes(secret), false, 'the copied text must never be persisted in plain text')
  assert.equal(persisted.includes('超级私密内容'), false, 'a fragment of the copied text leaked into storage')
  assert.equal(persisted.includes('private clipboard payload'), false, 'a fragment of the copied text leaked into storage')
  assert.equal(
    throttle.shouldRemarkClipboard(secret, now + 60_000),
    false,
    'the digest still dedups the same text inside the ten minute window',
  )
})

test('missing, throwing and corrupt storage degrade safely', async () => {
  const { createSpeechThrottle } = await speechThrottle()
  const now = at(2026, 11, 26, 10, 0)

  const silent = { getItem() { return '{bad' }, setItem() {}, removeItem() {} }
  const throwing = {
    getItem() { throw new Error('storage blocked') },
    setItem() { throw new Error('storage blocked') },
    removeItem() { throw new Error('storage blocked') },
  }
  for (const storage of [null, undefined, silent, throwing]) {
    assert.doesNotThrow(() => {
      const throttle = createSpeechThrottle(storage)
      assert.equal(typeof throttle.canSayDate(now), 'boolean')
      assert.equal(typeof throttle.canSayCountdown(now), 'boolean')
      assert.equal(typeof throttle.canSayWeekend(now), 'boolean')
      assert.equal(typeof throttle.canGreetBucket('8', now), 'boolean')
      assert.equal(typeof throttle.shouldRemarkClipboard('text', now), 'boolean')
      const welcome = throttle.takeWelcomeBack(6 * 60_000, now)
      assert.ok(welcome === null || typeof welcome === 'string')
      throttle.markDateSaid(now)
      throttle.markCountdownSaid(now)
      throttle.markWeekendSaid(now)
      throttle.markGreetBucket('8', now)
      throttle.canSayDate(now)
    }, `a ${storage === null ? 'null' : storage === undefined ? 'missing' : 'broken'} storage must not throw`)
  }
})

// ---------------------------------------------------------------------------
// 2. Real calendar.ts behaviour
// ---------------------------------------------------------------------------

let talkModule = null
async function talkData() {
  if (talkModule === null) talkModule = await import('../../src/renderer/pet/data/talk.ts')
  return talkModule.TALK
}

async function calendarFixture({ days, now, storage = fakeStorage(), random = 0 }) {
  const clock = fakeClock(now)
  const source = sourceOf('../../src/renderer/pet/calendar.ts')
  const [greet, compat, festival] = await Promise.all([
    import('../../src/renderer/pet/data/greet.ts'),
    import('../../src/shared/compat.ts'),
    import('../../src/shared/pet-runtime/festival.ts'),
  ])
  const throttle = /from\s+['"][^'"]*speech-throttle['"]/.test(source) ? await speechThrottle() : null
  const api = runRendererModule({
    relative: '../../src/renderer/pet/calendar.ts',
    provide(specifier) {
      if (specifier.endsWith('speech-throttle')) {
        assert.ok(throttle, 'calendar.ts imports the throttle core, so it must exist')
        return throttle
      }
      if (specifier.endsWith('/store')) return { save: { saveJsonData: {} }, info: { host: '主人' } }
      if (specifier.endsWith('/rand')) return { rand: (min) => min }
      if (specifier.endsWith('data/greet')) return greet
      if (specifier.endsWith('shared/compat')) return compat
      if (specifier.endsWith('pet-runtime/festival')) return festival
      throw new Error(`the calendar fixture has no module to inject for ${specifier}`)
    },
    globals: {
      Date: clock.Date,
      Math: Object.create(Math, { random: { value: () => random } }),
      localStorage: storage,
      window: { qqpet: { calendar: async () => days } },
    },
    expose: ['loadCalendar', 'dayText', 'dateTalk', 'festival', 'greeting', 'festivalExhausted', 'dateExhausted'],
  })
  return { api, clock, storage }
}

const CALENDAR_DAY = (date, lunar, extra = {}) => ({ date, lunar, term: null, holiday: null, ...extra })
const isDateLine = (line) => typeof line === 'string' && line.includes('今天是农历')

test('dateTalk says the date once a day, across calls and restarts', async () => {
  const days = [CALENDAR_DAY('2026-11-26', '十月十六')]
  const fixture = await calendarFixture({ days, now: at(2026, 11, 26, 10, 0) })
  await fixture.api.loadCalendar()
  exported(fixture.api.dateTalk, 'dateTalk', 'calendar')

  const first = fixture.api.dateTalk()
  assert.ok(isDateLine(first), `the first call should be allowed to say the date: ${first}`)
  for (let index = 0; index < 4; index++) {
    const line = fixture.api.dateTalk()
    assert.equal(isDateLine(line), false, `dateTalk repeated the date line on the same day: ${line}`)
  }

  fixture.clock.at(2026, 11, 27, 10, 0)
  assert.ok(isDateLine(fixture.api.dateTalk()), 'the next natural day restores the date line')

  const restarted = await calendarFixture({ days, now: at(2026, 11, 27, 12, 0), storage: fixture.storage })
  await restarted.api.loadCalendar()
  assert.equal(isDateLine(restarted.api.dateTalk()), false, 'a restart on a day the date was already said must stay silent')

  restarted.clock.at(2026, 11, 28, 10, 0)
  assert.ok(isDateLine(restarted.api.dateTalk()), 'a restart on a new day may say the date again')
})

test('dayText, dateTalk and festival use today\'s CalendarDay even before 06:00', async () => {
  const days = [
    CALENDAR_DAY('2026-11-25', '十月十五'),
    CALENDAR_DAY('2026-11-26', '十月十六', { term: '小雪' }),
    CALENDAR_DAY('2026-11-27', '十月十七'),
  ]
  const fixture = await calendarFixture({ days, now: at(2026, 11, 26, 2, 0) })
  await fixture.api.loadCalendar()

  const text = fixture.api.dayText()
  assert.match(text, /农历十月十六/, `dayText used the wrong CalendarDay: ${text}`)
  assert.doesNotMatch(text, /十月十五/)
  assert.match(text, /小雪/, `dayText must keep today's solar term: ${text}`)

  const talk = fixture.api.dateTalk()
  assert.equal(typeof talk, 'string')
  assert.match(talk, /农历十月十六/, `dateTalk used the wrong CalendarDay: ${talk}`)
  assert.doesNotMatch(talk, /十月十五/)

  const festivalLine = fixture.api.festival()
  assert.equal(typeof festivalLine, 'string', 'a solar term on today\'s entry must still be announced')
  assert.match(festivalLine, /小雪/)
})

test('picking the date line does not burn the festival quota', async () => {
  const days = [CALENDAR_DAY('2026-10-01', '八月廿一', { holiday: { name: '国庆节', off: true } })]
  const fixture = await calendarFixture({ days, now: at(2026, 10, 1, 10, 0) })
  await fixture.api.loadCalendar()

  const first = fixture.api.dateTalk()
  assert.ok(isDateLine(first), `the date line is the first candidate: ${first}`)
  assert.equal(fixture.api.festivalExhausted(), false, 'saying the date is not a festival remark')

  for (let index = 0; index < 3; index++) {
    const line = fixture.api.festival()
    assert.equal(typeof line, 'string', `festival remark ${index + 1} must still be available after the date line`)
    assert.match(line, /国庆/)
  }
  assert.equal(fixture.api.festivalExhausted(), true, 'the festival quota is exactly three remarks')
  assert.equal(fixture.api.festival(), null)
})

test('dateTalk still returns the holiday line once the date line is throttled', async () => {
  const days = [CALENDAR_DAY('2026-10-01', '八月廿一', { holiday: { name: '国庆节', off: true } })]
  const fixture = await calendarFixture({ days, now: at(2026, 10, 1, 10, 0) })
  await fixture.api.loadCalendar()

  assert.ok(isDateLine(fixture.api.dateTalk()))
  const second = fixture.api.dateTalk()
  assert.equal(typeof second, 'string', 'the holiday line must survive the date throttle')
  assert.match(second, /国庆/)
})

function countdownFixture(offsetDays) {
  const dateAt = (offset) => {
    const value = new Date(2026, 10, 26 + offset)
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  }
  const days = Array.from({ length: offsetDays + 1 }, (_, index) => CALENDAR_DAY(
    dateAt(index),
    `测试${index}`,
    index === offsetDays ? { holiday: { name: '元旦', off: true } } : {},
  ))
  return { days, dateAt }
}

test('the holiday countdown only shows within a week and at most once a day', async () => {
  for (const offset of [2, 7]) {
    const { days } = countdownFixture(offset)
    const fixture = await calendarFixture({ days, now: at(2026, 11, 26, 9, 0) })
    await fixture.api.loadCalendar()
    assert.ok(isDateLine(fixture.api.dateTalk()))
    const lines = Array.from({ length: 6 }, () => fixture.api.dateTalk())
    const countdown = lines.filter((line) => typeof line === 'string' && /再过\d+天就是元旦/.test(line))
    assert.equal(countdown.length, 1, `a holiday ${offset} days away must be announced exactly once a day`)
  }

  for (const offset of [8, 10]) {
    const { days } = countdownFixture(offset)
    const fixture = await calendarFixture({ days, now: at(2026, 11, 26, 9, 0) })
    await fixture.api.loadCalendar()
    fixture.api.dateTalk()
    for (let index = 0; index < 4; index++) {
      const line = fixture.api.dateTalk()
      assert.equal(/再过\d+天就是/.test(String(line ?? '')), false, `a holiday ${offset} days away is too far to count down`)
    }
  }
})

test('the weekend reminder is said at most once a day', async () => {
  const days = [CALENDAR_DAY('2026-11-28', '十月二十')]
  const fixture = await calendarFixture({ days, now: at(2026, 11, 28, 10, 0) })
  await fixture.api.loadCalendar()
  assert.ok(isDateLine(fixture.api.dateTalk()))
  const lines = Array.from({ length: 6 }, () => fixture.api.dateTalk())
  const weekend = lines.filter((line) => typeof line === 'string' && line.includes('周末'))
  assert.equal(weekend.length, 1, `the weekend reminder must appear exactly once a day: ${JSON.stringify(weekend)}`)
})

test('greeting is once per bucket and day, even after a restart', async () => {
  const days = [CALENDAR_DAY('2026-11-26', '十月十六')]
  const storage = fakeStorage()
  const morning = at(2026, 11, 26, 9, 0)
  const fixture = await calendarFixture({ days, now: morning, storage })
  await fixture.api.loadCalendar()
  exported(fixture.api.greeting, 'greeting', 'calendar')

  const first = fixture.api.greeting()
  assert.ok(first && typeof first.tolk === 'string', `the morning greeting should play: ${JSON.stringify(first)}`)
  assert.equal(fixture.api.greeting(), null, 'the same bucket cannot greet twice')

  const restarted = await calendarFixture({ days, now: morning, storage })
  await restarted.api.loadCalendar()
  assert.equal(restarted.api.greeting(), null, 'a restart in the same bucket stays silent')

  restarted.clock.at(2026, 11, 26, 12, 0)
  assert.ok(restarted.api.greeting(), 'a new time-of-day bucket greets again')
  restarted.clock.at(2026, 11, 27, 9, 0)
  assert.ok(restarted.api.greeting(), 'the next day frees the bucket')
})

test('dateExhausted reflects the persisted date marker', async () => {
  const days = [CALENDAR_DAY('2026-11-26', '十月十六')]
  const storage = fakeStorage()
  const fixture = await calendarFixture({ days, now: at(2026, 11, 26, 10, 0), storage })
  await fixture.api.loadCalendar()
  exported(fixture.api.dateExhausted, 'dateExhausted', 'calendar')

  assert.equal(fixture.api.dateExhausted(), false)
  assert.ok(isDateLine(fixture.api.dateTalk()))
  assert.equal(fixture.api.dateExhausted(), true)

  const restarted = await calendarFixture({ days, now: at(2026, 11, 26, 10, 0), storage })
  await restarted.api.loadCalendar()
  assert.equal(restarted.api.dateExhausted(), true, 'the marker is restored from storage after a restart')
})

test('an empty calendar never breaks dateTalk', async () => {
  const fixture = await calendarFixture({ days: [], now: at(2026, 11, 26, 10, 0) })
  await fixture.api.loadCalendar()
  assert.doesNotThrow(() => fixture.api.dayText())
  assert.doesNotThrow(() => fixture.api.festival())
  assert.equal(fixture.api.dateTalk(), null, 'offline with no solar festival leaves dateTalk empty')
})

// ---------------------------------------------------------------------------
// 3. Real ai.ts behaviour
// ---------------------------------------------------------------------------

async function aiFixture({ now, replies = [], festivalExhausted = false, dateExhausted = false, dayText = '星期四，农历十月十六' }) {
  const clock = fakeClock(now)
  const source = sourceOf('../../src/renderer/pet/ai.ts')
  const throttle = /from\s+['"][^'"]*speech-throttle['"]/.test(source) ? await speechThrottle() : null
  const state = { festivalExhausted, dateExhausted, dayText, prompts: [], replies: [...replies], replyIndex: 0 }
  const info = { name: '企鹅', host: '主人', sex: 'GG', hunger: 500, clean: 500, mood: 500, health: 5 }
  const save = {
    petComputedlInfo: { level: 3, hungerMax: 1000, cleanMax: 1000, moodMax: 1000 },
    settings: { aiModel: 'test-model', aiUrl: 'https://example.test', aiKey: 'test-key' },
  }
  const api = runRendererModule({
    relative: '../../src/renderer/pet/ai.ts',
    provide(specifier) {
      if (specifier.endsWith('speech-throttle')) {
        assert.ok(throttle, 'ai.ts imports the throttle core, so it must exist')
        return throttle
      }
      if (specifier.endsWith('/calendar')) {
        return {
          dayText: () => state.dayText,
          festivalExhausted: () => state.festivalExhausted,
          dateExhausted: () => state.dateExhausted,
        }
      }
      if (specifier.endsWith('/store')) return { info, save }
      throw new Error(`the ai fixture has no module to inject for ${specifier}`)
    },
    globals: {
      Date: clock.Date,
      Math: Object.create(Math, { random: { value: () => 0 } }),
      console,
      window: {
        qqpet: {
          aiChat: async (_config, messages) => {
            state.prompts.push(messages[0].content)
            const reply = state.replies[state.replyIndex]
            state.replyIndex += 1
            return reply ?? '好的'
          },
        },
      },
    },
    expose: ['note', 'ask', 'rephrase', 'IDLE'],
  })
  return { api, clock, state }
}

test('note keeps one copy of a repeated event and drops the previous day', async () => {
  const fixture = await aiFixture({ now: at(2026, 11, 26, 10, 0) })
  exported(fixture.api.note, 'note', 'ai')

  for (let index = 0; index < 5; index++) fixture.api.note('主人回来了')
  await fixture.api.ask([{ role: 'user', content: '在吗' }])
  const firstPrompt = fixture.state.prompts.at(-1)
  assert.equal(firstPrompt.split('主人回来了').length - 1, 1, 'a repeated event must be remembered once, not fill the five slots')

  for (const event of ['吃了饭', '洗了澡', '玩了玩具', '看了邮件']) fixture.api.note(event)
  await fixture.api.ask([{ role: 'user', content: '在吗' }])
  const slotsPrompt = fixture.state.prompts.at(-1)
  assert.equal(slotsPrompt.split('主人回来了').length - 1, 1)
  for (const event of ['吃了饭', '洗了澡', '玩了玩具', '看了邮件']) assert.ok(slotsPrompt.includes(event), `${event} must still fit in the five slots`)

  fixture.clock.at(2026, 11, 27, 10, 0)
  fixture.api.note('新的一天到了')
  await fixture.api.ask([{ role: 'user', content: '在吗' }])
  const nextDayPrompt = fixture.state.prompts.at(-1)
  assert.ok(nextDayPrompt.includes('新的一天到了'))
  assert.equal(nextDayPrompt.includes('主人回来了'), false, 'yesterday\'s events must not be recalled as 今天刚发生')
  assert.equal(nextDayPrompt.includes('吃了饭'), false)
})

test('persona tells the model to stop volunteering dates once today is used', async () => {
  const exhausted = await aiFixture({ now: at(2026, 11, 26, 10, 0), dateExhausted: true, festivalExhausted: true })
  await exhausted.api.ask([{ role: 'user', content: '在吗' }])
  const guarded = exhausted.state.prompts.at(-1)
  const guardLine = guarded.split('\n').find((line) =>
    /(?:不要|别|避免|禁止|勿)/.test(line) && /日期/.test(line) && /(?:星期|周几)/.test(line) && /周末/.test(line) && /(?:问候|时段)/.test(line))
  assert.ok(guardLine, `persona must forbid volunteering dates/weekdays/weekends/time-of-day greetings once the date line was used:\n${guarded}`)

  const fresh = await aiFixture({ now: at(2026, 11, 26, 10, 0) })
  await fresh.api.ask([{ role: 'user', content: '在吗' }])
  const plain = fresh.state.prompts.at(-1)
  assert.equal(plain.split('\n').some((line) =>
    /(?:不要|别|避免|禁止|勿)/.test(line) && /日期/.test(line) && /(?:星期|周几)/.test(line) && /周末/.test(line)), false,
  'before the date line is used the persona must not forbid it')
})

test('IDLE no longer asks the model to bring up the date', async () => {
  const fixture = await aiFixture({ now: at(2026, 11, 26, 10, 0) })
  const idle = fixture.api.IDLE
  assert.equal(typeof idle, 'string', 'ai.ts must export IDLE')
  assert.doesNotMatch(idle, /时间和日期/, 'IDLE must not ask the model to combine time and date anymore')
  assert.doesNotMatch(idle, /结合[^。；\n]*(?:日期|星期|时间)/, 'IDLE must not request date/weekday/time context')
  assert.match(idle, /一句话|说一句/, 'IDLE still asks for one line of idle talk')
})

test('rephrase rejects looped and already-said lines', async () => {
  const fixture = await aiFixture({
    now: at(2026, 11, 26, 10, 0),
    replies: [
      '糖糖糖糖糖糖',
      '晚安啦，早点睡',
      '晚安啦，早点睡',
      '晚安啦，早点睡',
      '今天也辛苦啦',
    ],
  })
  exported(fixture.api.rephrase, 'rephrase', 'ai')
  const { IDLE } = fixture.api

  assert.equal(await fixture.api.rephrase('早上好'), null, 'a looped model reply must be rejected')
  assert.equal(await fixture.api.rephrase('晚安', IDLE), '晚安啦，早点睡', 'a fresh idle line is accepted')
  assert.equal(await fixture.api.rephrase('再说一次晚安', IDLE), null, 'the same idle line twice must be rejected')
  assert.equal(await fixture.api.rephrase('随便一句'), null, 'reverting another line to a recent idle line must be rejected')
  assert.equal(await fixture.api.rephrase('辛苦', IDLE), '今天也辛苦啦', 'a different idle line is accepted')
})

// ---------------------------------------------------------------------------
// 4. Real pet.ts, talk.ts and main.ts behaviour
// ---------------------------------------------------------------------------

/** End offset of a top-level import block, so the harness can run the module's runtime part. */
function importBlockEnd(source) {
  const regex = /^[ \t]*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+(['"])([^'"]+)\2[ \t]*;?/gm
  let end = 0
  for (const match of source.matchAll(regex)) end = match.index + match[0].length
  return end
}

function functionBounds(source, name) {
  const signature = `function ${name}(`
  const start = source.indexOf(signature)
  assert.notEqual(start, -1, `pet.ts must still define ${name}()`)
  let depth = 0
  let index = start + signature.length - 1
  for (; index < source.length; index++) {
    if (source[index] === '(') depth += 1
    else if (source[index] === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  let body = index + 1
  while (body < source.length && source[body] !== '{') body += 1
  let braces = 0
  let end = body
  for (; end < source.length; end++) {
    if (source[end] === '{') braces += 1
    else if (source[end] === '}') {
      braces -= 1
      if (braces === 0) {
        end += 1
        break
      }
    }
  }
  return { start, end }
}

class MachineStub {
  constructor() { this.pose = { a: 'normal' } }
  add(pose) { if (pose.s) pose.s() }
  play(pose) { if (pose.s) pose.s() }
  start() {}
}

class PetSwfStub {
  applySound() {}
}

async function petFixture({ quiet, random = 0.9, dateTalk = () => null }) {
  // `random` is either one fixed roll or a function, so a test can walk idle() down its branches.
  const roll = typeof random === 'function' ? random : () => random
  const source = sourceOf('../../src/renderer/pet/pet.ts')
  const talk = await talkData()
  const throttle = /from\s+['"][^'"]*speech-throttle['"]/.test(source) ? await speechThrottle() : null
  const end = functionBounds(source, 'speak').end
  // Everything from the first runtime statement through speak(): idle(), line(), the
  // speech hooks type and any helper the fix adds next to them.
  const code = stripTypeScriptTypes(sourceOf('../../src/renderer/pet/pet.ts').slice(importBlockEnd(source), end).replace(/^([ \t]*)export\s+/gm, '$1'))
  const bubbles = []
  let idleSchedules = 0
  const globals = {
    TALK: talk,
    rand: (min) => min,
    info: { host: '主人', health: 5, hunger: 500, clean: 500, mood: 500, yb: 500, sex: 'GG' },
    save: { settings: { quiet, polish: false, roam: false, paused: false, hidden: false }, havePet: true },
    say: (text, buttons) => bubbles.push({ text, buttons }),
    emitSaid: () => {},
    rephrase: async (line) => line,
    machine: new MachineStub(),
    document: { getElementById: () => ({}) },
    PetSwf: PetSwfStub,
    Machine: MachineStub,
    localStorage: fakeStorage(),
    window: { __qqpetHostPaused: false, setTimeout: () => { idleSchedules += 1; return 0 }, setInterval: () => 0 },
    Math: Object.create(Math, { random: { value: () => roll() } }),
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    runtimeProjectionMode: false,
    busy: () => false,
    petStaged: () => false,
    playingDesk: () => false,
    currentProjectionView: () => null,
    dateTalk,
    IDLE: 'IDLE-PROMPT',
    restPlan: () => null,
    applyEdge: () => null,
    setBackgroundPeeking: () => {},
    refreshTray: () => {},
    setTray: () => {},
    setInfo: () => {},
    update: () => {},
    stage: () => 'Kid',
  }
  if (throttle) for (const [name, value] of Object.entries(throttle)) globals[name] = value
  vm.createContext(globals)
  vm.runInContext(`${code}\nthis.__qqpetTest = { speak, idle: typeof idle === 'undefined' ? undefined : idle, line: typeof line === 'undefined' ? undefined : line };`, globals)
  return { api: globals.__qqpetTest, bubbles, idleSchedules: () => idleSchedules }
}

test('idle chatter is blocked by do-not-disturb, but necessary prompts still show', async () => {
  const quiet = await petFixture({ quiet: true })
  exported(quiet.api.idle, 'idle', 'pet')
  quiet.api.idle()
  assert.deepEqual(quiet.bubbles, [], 'idle small talk must be dropped while do-not-disturb is on')

  quiet.api.speak({ s: '该去看病了', b: '带你看病' }, 'speak', { ok: () => {} })
  assert.equal(quiet.bubbles.length, 1, 'a reminder with a required callback must still show while quiet')

  quiet.api.speak({ c: 'state', s: 'overStudyUp' }, 'speak', { ok: () => {} })
  assert.equal(quiet.bubbles.length, 2, 'activity completion prompts with a callback must still show while quiet')

  const chatty = await petFixture({ quiet: false })
  chatty.api.idle()
  const talk = await talkData()
  assert.equal(chatty.bubbles.length, 1, 'idle small talk shows when do-not-disturb is off')
  assert.ok(talk.smallTalk.some((line) => line.tolk === chatty.bubbles[0].text), 'the idle bubble carries a small-talk line')
})

test('do-not-disturb idle chatter never spends the date-talk quota', async () => {
  const rolls = (values) => {
    let index = 0
    return () => values[Math.min(index++, values.length - 1)]
  }
  // 0.9 skips rest/walk/play and 0 takes the date branch, so both fixtures walk the same idle() path.
  let quietTalks = 0
  const quiet = await petFixture({
    quiet: true,
    random: rolls([0.9, 0.9, 0]),
    dateTalk: () => { quietTalks += 1; return '今天是农历测试日' },
  })
  quiet.api.idle()
  assert.equal(quietTalks, 0, 'idle() must not ask for the date line while do-not-disturb is on')
  assert.deepEqual(quiet.bubbles, [])
  assert.ok(
    quiet.idleSchedules() >= 1,
    'the quiet early exit must re-arm the idle timer, otherwise do-not-disturb breaks the idle chain for good',
  )

  let talks = 0
  const chatty = await petFixture({
    quiet: false,
    random: rolls([0.9, 0.9, 0]),
    dateTalk: () => { talks += 1; return '今天是农历测试日' },
  })
  chatty.api.idle()
  assert.equal(talks, 1, 'with do-not-disturb off the same idle path still says the date line')
  assert.equal(chatty.bubbles.length, 1)
})

test('line never repeats the previous pick back to back', async () => {
  const fixture = await petFixture({ quiet: false })
  exported(fixture.api.line, 'line', 'pet')
  const talk = await talkData()
  const picks = []
  for (let index = 0; index < 12; index++) {
    const line = fixture.api.line('smallTalk')
    assert.ok(line && typeof line.tolk === 'string', 'line(smallTalk) must return a line')
    picks.push(line.tolk)
  }
  for (let index = 1; index < picks.length; index++) {
    assert.notEqual(picks[index], picks[index - 1], `line() repeated the previous pick: ${picks[index]}`)
  }
  assert.ok(picks.every((text) => talk.smallTalk.some((line) => line.tolk === text)))

  const first = fixture.api.line('clean').tolk
  assert.notEqual(fixture.api.line('clean').tolk, first, 'each talk category has its own recent-line memory')
})

test('smallTalk has no duplicate lines after punctuation normalization', async () => {
  const talk = await talkData()
  const normalize = (text) => text.replace(/[\s\p{P}\p{S}]/gu, '')
  const seen = new Map()
  const duplicates = []
  for (const line of talk.smallTalk) {
    const key = normalize(line.tolk)
    if (seen.has(key)) duplicates.push([seen.get(key), line.tolk])
    else seen.set(key, line.tolk)
  }
  assert.deepEqual(duplicates, [], `TALK.smallTalk still repeats lines once punctuation is ignored: ${JSON.stringify(duplicates)}`)
  assert.ok(talk.smallTalk.length >= 90, 'deduplicating must not gut the small-talk pool')
})

function extractCall(source, needle) {
  const start = source.indexOf(needle)
  assert.notEqual(start, -1, `main.ts must register ${needle}`)
  let depth = 0
  let index = start + needle.length - 1
  for (; index < source.length; index++) {
    if (source[index] === '(') depth += 1
    else if (source[index] === ')') {
      depth -= 1
      if (depth === 0) {
        index += 1
        break
      }
    }
  }
  return source.slice(start, index)
}

const GUARD = /if\s*\(/

/** Start of the `if (` that encloses `index`, so an inline `if (!throttled(x)) return` is captured. */
function guardStartBefore(source, index) {
  const matches = [...source.slice(0, index + 1).matchAll(/if\s*\(/g)]
  return matches.length > 0 ? matches.at(-1).index : index
}

test('main.ts wires presence and clipboard through the shared throttles', () => {
  const source = sourceOf('../../src/renderer/main.ts')

  const presence = extractCall(source, 'window.qqpet.onPresence(')
  assert.match(presence, /takeWelcomeBack\s*\(/, 'onPresence must get its line from takeWelcomeBack (short absences and the cooldown live there)')
  assert.match(presence, /Date\.now\(\)|performance\.now\(\)|awayMs|awaySince|leftAt|goneAt/, 'onPresence receives only a boolean, so it must measure the away duration itself')
  const takenAt = presence.indexOf('takeWelcomeBack')
  const notedAt = presence.indexOf('note(', takenAt)
  assert.ok(notedAt > takenAt, 'the welcome-back line must be produced before the return is noted')
  assert.match(presence.slice(takenAt, notedAt), GUARD, 'a null welcome-back line must be guarded before note()/speak() so a five minute trip stays silent')
  assert.match(presence.slice(notedAt), /speak\s*\(/, 'the produced welcome-back line is what gets spoken')

  const clipboard = extractCall(source, 'window.qqpet.onClipboard(')
  assert.match(clipboard, /shouldRemarkClipboard\s*\(/, 'onClipboard must ask shouldRemarkClipboard before speaking')
  const checkedAt = clipboard.indexOf('shouldRemarkClipboard')
  const notedClipAt = clipboard.indexOf('note(', checkedAt)
  assert.ok(notedClipAt > checkedAt, 'the clipboard line must be produced before it is noted')
  assert.match(clipboard.slice(guardStartBefore(clipboard, checkedAt), notedClipAt), GUARD, 'a throttled clipboard copy must be guarded before note()/speak()')
})
