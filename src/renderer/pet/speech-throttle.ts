/**
 * Everything the pet volunteers on its own — the date, a holiday countdown, the weekend,
 * time-of-day greetings, welcome-back lines and clipboard remarks — is rate-limited here.
 * Markers live in localStorage so a restart on the same day stays quiet; every access is
 * best-effort, and a missing, blocked or corrupt store only means "not throttled".
 */

export const PRESENCE_MIN_AWAY_MS = 5 * 60_000
export const PRESENCE_COOLDOWN_MS = 2 * 60 * 60_000
export const PRESENCE_MAX_PER_DAY = 3
export const CLIPBOARD_COOLDOWN_MS = 30_000
export const CLIPBOARD_DEDUP_MS = 10 * 60_000
/** The dedup window keeps at most this many recent digests, so the marker never grows without bound. */
const CLIPBOARD_SEEN_MAX = 32

/** Warm lines for a host who really was away; the first one is the original welcome-back line. */
export const WELCOME_BACK_LINES: readonly string[] = [
  '[host]，你回来啦~',
  '[host]，刚刚还想着你呢，你就回来了！',
  '欢迎回来，[host]！我一直在等你哦~',
  '[host]回来啦，快摸摸我的头~',
  '你不在的时候我可乖了，[host]，快夸夸我~',
  '[host]，你终于回来啦，我都快数到一百颗星星了~',
]

const DATE_KEY = 'qqpet:date-throttle'
const PRESENCE_KEY = 'qqpet:presence-throttle'
const CLIPBOARD_KEY = 'qqpet:clipboard-throttle'

/** Local wall-clock day as `YYYY-MM-DD`; the boundary every daily throttle resets on. */
export function localDayKey(now: number | Date = Date.now()): string {
  const date = typeof now === 'number' ? new Date(now) : now
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * Picks from `items` while skipping the keys in `recent`; the caller owns `recent`.
 * Once every item was seen only the most recent key is avoided, and a one-item pool
 * always yields that item, so this can never loop or deadlock.
 */
export function pickWithoutRecent<T>(
  items: readonly T[],
  recent: string[],
  keyOf: (item: T) => string,
  pickFn: (pool: readonly T[]) => T,
): T | null {
  if (items.length === 0) return null
  let pool = items.filter((item) => recent.includes(keyOf(item)) === false)
  if (pool.length === 0 && items.length > 1 && recent.length > 0) {
    const last = recent[recent.length - 1]
    pool = items.filter((item) => keyOf(item) !== last)
  }
  return pickFn(pool.length > 0 ? pool : items)
}

export interface SpeechThrottle {
  canSayDate(now?: number): boolean
  markDateSaid(now?: number): void
  canSayCountdown(now?: number): boolean
  markCountdownSaid(now?: number): void
  canSayWeekend(now?: number): boolean
  markWeekendSaid(now?: number): void
  canGreetBucket(bucketKey: string, now?: number): boolean
  markGreetBucket(bucketKey: string, now?: number): void
  takeWelcomeBack(awayMs: number, nowMs?: number, pickIndex?: number): string | null
  shouldRemarkClipboard(text: string, nowMs?: number): boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object'

interface SafeStore {
  read(key: string): unknown
  write(key: string, value: unknown): void
}

/** Every storage failure (missing object, throwing method, corrupt JSON) reads as "no marker". */
function safeStore(storage: Storage | null | undefined): SafeStore {
  return {
    read(key: string): unknown {
      try {
        const raw = storage === null || storage === undefined ? null : storage.getItem(key)
        return raw === null || raw === '' ? null : JSON.parse(raw)
      } catch {
        return null
      }
    },
    write(key: string, value: unknown): void {
      try {
        if (storage === null || storage === undefined) return
        storage.setItem(key, JSON.stringify(value))
      } catch {
        // A blocked or full store must never break speech.
      }
    },
  }
}

interface DayState {
  day: string
  said: string[]
}

interface PresenceState {
  day: string
  count: number
  lastAt: number
  lastIdx: number
}

interface ClipboardState {
  lastAt: number
  /** Digests of recently remarked texts (never the texts themselves) and when they were remarked. */
  seen: [string, number][]
}

/**
 * FNV-1a 32-bit over UTF-16 code units, as hex, prefixed with the text length so two
 * different texts cannot pass for equal on a hash collision alone.
 */
function digestOf(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${value.length}:${(hash >>> 0).toString(16)}`
}

function presenceState(saved: unknown, day: string): PresenceState {
  if (isRecord(saved)) {
    const lastIdx = typeof saved.lastIdx === 'number' && saved.lastIdx >= 0 ? saved.lastIdx : -1
    if (saved.day === day && typeof saved.count === 'number' && typeof saved.lastAt === 'number') {
      return { day, count: saved.count, lastAt: saved.lastAt, lastIdx }
    }
    // A new day starts the daily count over but keeps the line rotation.
    return { day, count: 0, lastAt: 0, lastIdx }
  }
  return { day, count: 0, lastAt: 0, lastIdx: -1 }
}

function clipboardState(saved: unknown): ClipboardState {
  if (isRecord(saved) && typeof saved.lastAt === 'number' && Array.isArray(saved.seen)) {
    const seen: [string, number][] = []
    for (const entry of saved.seen) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number') {
        seen.push([entry[0], entry[1]])
      }
    }
    return { lastAt: saved.lastAt, seen }
  }
  return { lastAt: 0, seen: [] }
}

/** A random welcome-back index other than the previous one, so the same line never repeats. */
function welcomeBackIndex(lastIdx: number): number {
  const total = WELCOME_BACK_LINES.length
  if (total <= 1) return 0
  const candidates: number[] = []
  for (let index = 0; index < total; index++) {
    if (index !== lastIdx) candidates.push(index)
  }
  return candidates[Math.floor(Math.random() * candidates.length)]
}

export function createSpeechThrottle(storage?: Storage | null): SpeechThrottle {
  const store = safeStore(storage)

  const dayState = (now: number): DayState => {
    const day = localDayKey(now)
    const saved = store.read(DATE_KEY)
    if (isRecord(saved) && saved.day === day && Array.isArray(saved.said)) {
      return { day, said: saved.said.filter((item): item is string => typeof item === 'string') }
    }
    return { day, said: [] }
  }

  const canSay = (key: string, now: number): boolean => dayState(now).said.includes(key) === false

  const markSaid = (key: string, now: number): void => {
    const state = dayState(now)
    if (state.said.includes(key) === false) state.said.push(key)
    store.write(DATE_KEY, state)
  }

  return {
    canSayDate: (now = Date.now()) => canSay('date', now),
    markDateSaid: (now = Date.now()) => markSaid('date', now),
    canSayCountdown: (now = Date.now()) => canSay('countdown', now),
    markCountdownSaid: (now = Date.now()) => markSaid('countdown', now),
    canSayWeekend: (now = Date.now()) => canSay('weekend', now),
    markWeekendSaid: (now = Date.now()) => markSaid('weekend', now),
    canGreetBucket: (bucketKey, now = Date.now()) => canSay(`greet:${bucketKey}`, now),
    markGreetBucket: (bucketKey, now = Date.now()) => markSaid(`greet:${bucketKey}`, now),

    takeWelcomeBack(awayMs: number, nowMs = Date.now(), pickIndex?: number): string | null {
      if (!(awayMs >= PRESENCE_MIN_AWAY_MS)) return null
      const day = localDayKey(nowMs)
      const state = presenceState(store.read(PRESENCE_KEY), day)
      if (state.count >= PRESENCE_MAX_PER_DAY) return null
      // A wall-clock correction can move `now` backwards; a negative gap must not pin the cooldown forever.
      if (state.lastAt > 0 && nowMs >= state.lastAt && nowMs - state.lastAt < PRESENCE_COOLDOWN_MS) return null
      const total = WELCOME_BACK_LINES.length
      const explicit = typeof pickIndex === 'number' && Number.isInteger(pickIndex)
        && pickIndex >= 0 && pickIndex < total
      const index = explicit ? pickIndex : welcomeBackIndex(state.lastIdx)
      store.write(PRESENCE_KEY, { day, count: state.count + 1, lastAt: nowMs, lastIdx: index })
      return WELCOME_BACK_LINES[index]
    },

    shouldRemarkClipboard(text: string, nowMs = Date.now()): boolean {
      const value = text.trim()
      if (value === '') return false
      const digest = digestOf(value)
      // Never persist the copied text itself: only its digest, so a huge clipboard cannot fill the quota
      // and private content does not land in localStorage in plain text.
      const state = clipboardState(store.read(CLIPBOARD_KEY))
      // Same clock-rollback guard: a backwards jump reads as "no recent remark", never as a stuck cooldown.
      if (state.lastAt > 0 && nowMs >= state.lastAt && nowMs - state.lastAt < CLIPBOARD_COOLDOWN_MS) return false
      const seen = state.seen.filter((entry) => nowMs >= entry[1] && nowMs - entry[1] < CLIPBOARD_DEDUP_MS)
      if (seen.some((entry) => entry[0] === digest)) return false
      seen.push([digest, nowMs])
      store.write(CLIPBOARD_KEY, { lastAt: nowMs, seen: seen.slice(-CLIPBOARD_SEEN_MAX) })
      return true
    },
  }
}

const detectStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

let defaultThrottle: SpeechThrottle | null = null

/** The instance backed by the renderer's localStorage, created on first use. */
export function speechThrottle(): SpeechThrottle {
  if (defaultThrottle === null) defaultThrottle = createSpeechThrottle(detectStorage())
  return defaultThrottle
}

export const takeWelcomeBack = (awayMs: number, nowMs?: number): string | null =>
  speechThrottle().takeWelcomeBack(awayMs, nowMs)

export const shouldRemarkClipboard = (text: string, nowMs?: number): boolean =>
  speechThrottle().shouldRemarkClipboard(text, nowMs)
