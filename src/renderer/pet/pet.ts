import { PetSwf } from '../swf/pet-swf'
import { setBackgroundPeeking } from '../ui/background'
import { openEmail } from '../ui/email'
import { floatMood } from '../ui/float'
import { say } from '../ui/talk'
import { windowView } from '../ui/window-view'
import type { OrderedEvent } from '../../shared/pet-runtime/events'
import { emitSaid } from './said'
import { DEAD, illOf } from './data/ills'
import { TALK, type Line } from './data/talk'
import { advanceTask, stopTask } from './activity'
import { chooseCare } from './care'
import { care, tickCustody } from './custody'
import { careTick, logCare, restock } from './sweetcare'
import { IDLE, rephrase } from './ai'
import { dateTalk, festival, greeting, loadCalendar } from './calendar'
import { pickWithoutRecent } from './speech-throttle'
import { listGoods, tickTimed } from './goods'
import { doctor, useItem, useItemQuietly } from './items'
import { deliverMails, readMails } from './mail'
import { Machine, type Pose } from './machine'
import { moodDecayPerMinute } from './mood'
import { activityCompletedCue, achievementCue, levelChangedCue, mailNoticeText, unreadMailNoticeText, unreadMailSummary } from './projection-feedback'
import { rand } from './rand'
import { lookUrl, restPlan, SINGLE_FRAME_HOLD, walkUrl } from './router'
import {
  activity,
  addInfo,
  applyEdge,
  busy,
  currentProjectionView,
  edgeSide,
  fatigue,
  growthPerMinute,
  info,
  mood,
  onInfoChange,
  onProjectionApplied,
  onStoreEvent,
  petSize,
  petStaged,
  playingDesk,
  refreshTray,
  runtimeProjectionMode,
  save,
  setActivity,
  setInfo,
  setTray,
  stage,
  syncLevel,
  update,
} from './store'
import { harvestNews } from './harvest'
import { resetSignIn, tickGift } from './signin'
import { resetTasks, rollDaily } from './tasks'
import { dayStart, newDay } from './vip'
import { uiCommands } from './command-map'
import { commandResultData, dispatchRuntimeCommand } from './runtime-command'
import { weatherNews, weatherStrain } from './weather'

let idleTimer = 0

/** The idle timer is presentation-only and runs in both authority modes. */
function scheduleIdle(): void {
  clearTimeout(idleTimer)
  idleTimer = window.setTimeout(idle, Math.trunc(Math.random() * 40000 + 20000))
}

const petSwf = new PetSwf(document.getElementById('pet')!)

/** Applies the 宠物音效 setting to the players already on screen; every load re-applies it too. */
export const applyPetSound = (): void => petSwf.applySound()

export const machine = new Machine(petSwf, (over, next) => {
  // Projection mode owns all gameplay timers and transitions, but speech and
  // animation callbacks are presentation-only and must still run locally.
  if (runtimeProjectionMode) {
    clearTimeout(idleTimer)
    // Anything else (drag, click, a queued action) ends the rest.
    if (next.a !== 'liedown' && next.a !== 'lying') endRest()
    over.e?.()
    next.s?.()
    if (next.a === 'normal' || next.a === 'hideleft' || next.a === 'hideright') scheduleIdle()
    const wasPeek = over.a === 'hideleft' || over.a === 'hideright'
    const nowPeek = next.a === 'hideleft' || next.a === 'hideright'
    if (wasPeek !== nowPeek) setBackgroundPeeking(nowPeek)
    return
  }
  clearTimeout(idleTimer)
  // Anything else (drag, click, a queued action) ends the rest.
  if (next.a !== 'liedown' && next.a !== 'lying') endRest()
  if (next.a === 'normal' || next.a === 'hideleft' || next.a === 'hideright') scheduleIdle()
  over.e?.()
  next.s?.()
  const wasPeek = over.a === 'hideleft' || over.a === 'hideright'
  const nowPeek = next.a === 'hideleft' || next.a === 'hideright'
  if (wasPeek !== nowPeek) setBackgroundPeeking(nowPeek)
})

/** Answering the pet's small talk cheers it up through the authority in projection mode. */
function cheer(): void {
  if (runtimeProjectionMode) {
    void dispatchRuntimeCommand(uiCommands.cheer()).then((result) => {
      const data = commandResultData<{ mood: number }>(result)
      if (data !== null) void floatMood(data.mood)
    })
    return
  }
  const v = rand(5, 15)
  void floatMood(v)
  setInfo('mood', Math.min(info.mood + v, 1000))
}

/** Official lead cooldown (`operatereffecttime="3600"`). Session-only; a restart may show it once. */
const LEAD_CD = 3600
let lastLead = 0
/** Sickness is serious: the pet brings it up far more often than hunger, with the doctor one tap away. */
const SICK_CD = 600
let lastSick = 0
let walkTick = 0
let walkDir: 'left' | 'right' = 'left'

const peeking = (): boolean => machine.pose.a === 'hideleft' || machine.pose.a === 'hideright'

/** Hungry / dirty / poor, same order as the official lead package. */
function leadOf(): 'hungry' | 'dirty' | 'poor' | null {
  if (info.hunger < 300) return 'hungry'
  if (info.clean < 300) return 'dirty'
  if (info.yb < 200) return 'poor'
  return null
}

/** Adult official pack only shipped poor; hungry/dirty fall back to a speak clip. */
function leadClip(kind: 'hungry' | 'dirty' | 'poor'): string {
  if (kind !== 'poor' && stage() === 'Adult') return 'speak'
  return kind
}

/** Cooldowns use game time in projection mode; legacy has no projection view and keeps wall time. */
function reminderNow(): number {
  const view = currentProjectionView()
  return runtimeProjectionMode && view !== null ? view.gameTimeMs / 1000 : Date.now() / 1000
}

/** A peeking pet only shows the bubble: the sick clip draws the full body and would walk it off the edge. */
function complain(): void {
  const ill = activity('ill')
  if (!ill) return
  lastSick = reminderNow()
  speak({ s: illOf(ill + info.health).tolk, b: '带你看病', now: true }, peeking() ? 'speak' : 'sick', { ok: doctor })
}

/** Checked every minute, so a peeking pet (no idle timer) still brings it up. */
function nag(): void {
  if (!info.health || info.health === 5 || busy() || save.settings.paused) return
  if (reminderNow() - lastSick < SICK_CD) return
  if (machine.pose.a === 'normal' || peeking()) complain()
}

/** Plays the official need animation (and the unused `state.eat` / `state.clean` lines). */
function maybeLead(): boolean {
  if (machine.pose.a !== 'normal' || busy() || info.health < 5 || save.settings.paused) return false
  if (reminderNow() - lastLead < LEAD_CD) return false
  const kind = leadOf()
  if (!kind) return false
  lastLead = reminderNow()
  const talk = kind === 'hungry' ? 'eat' : kind === 'dirty' ? 'clean' : 'poor'
  speak({ c: 'state', s: talk, now: true }, leadClip(kind))
  return true
}

function stopWalk(): void {
  clearInterval(walkTick)
  walkTick = 0
  if (machine.pose.a !== 'walk') return
  // walkstop is a 1-frame clip; the machine treats those as a hold, so it stuck on the same pose.
  // GG may look around first; holdMs ends that single-frame clip.
  const edge = applyEdge()
  const look = !edge && Math.random() < 0.5 ? lookUrl(info.sex, stage(), walkDir) : null
  machine.play(look ? { a: 'look', opt: { url: look, opt: { opt: { holdMs: SINGLE_FRAME_HOLD } } } } : { a: edge ?? 'normal' })
}

/** Move only after the walk pose is on screen. play() is async; starting the timer earlier suicides. */
function startWalkMove(speed: number, until: number): void {
  clearInterval(walkTick)
  walkTick = window.setInterval(() => {
    // 菜单舞台期间不继续走：舞台里的宠物是视觉层，位置必须停在打开菜单那一刻。
    if (petStaged()) {
      stopWalk()
      return
    }
    if (machine.pose.a !== 'walk') {
      clearInterval(walkTick)
      walkTick = 0
      return
    }
    const next = info.lastX + speed
    const max = innerWidth - petSize()
    if (Date.now() > until || next <= 0 || next >= max) {
      setInfo('lastX', Math.min(Math.max(next, 0), max))
      stopWalk()
      return
    }
    setInfo('lastX', next)
  }, 1000 / 12)
}

/** In-place walk cycle; we move the box at the official 8 px / 12 fps, scaled to pet size. */
function walk(): boolean {
  if (!save.settings.roam || busy() || playingDesk() || info.health < 5) return false
  if (machine.pose.a !== 'normal' || edgeSide()) return false
  const s = petSize()
  const roomL = info.lastX
  const roomR = innerWidth - info.lastX - s
  if (roomL < 48 && roomR < 48) return false
  const dir: 'left' | 'right' = roomL < 80 ? 'right' : roomR < 80 ? 'left' : Math.random() < 0.5 ? 'left' : 'right'
  walkDir = dir
  const speed = 8 * (s / 144) * (dir === 'left' ? -1 : 1)
  machine.play({
    a: 'walk',
    opt: { url: walkUrl(info.sex, stage(), dir), opt: {} },
    s: () => startWalkMove(speed, Date.now() + rand(2000, 5000)),
  })
  return true
}

const REST_POSES = ['liedown', 'lying']
let restTimer = 0
const resting = (): boolean => REST_POSES.includes(machine.pose.a)

function endRest(): void {
  clearTimeout(restTimer)
  restTimer = 0
}

/** Lies down for 20-60 s (or until interrupted), then gets up. False when this pet cannot. */
export function rest(): boolean {
  if (busy() || playingDesk() || info.health < 5 || resting()) return false
  if (machine.pose.a !== 'normal' && machine.pose.a !== 'walk') return false
  const plan = restPlan(info.sex, stage())
  if (!plan) return false
  stopWalk()
  const lying: Pose = { a: 'lying', opt: { url: plan.lying.url, opt: { opt: { overCurrentFrame: plan.lying.freeze } } } }
  // play() clears the queue when it starts, so the lying pose is queued once lying down is on screen.
  if (plan.down) machine.play({ a: 'liedown', opt: { url: plan.down, opt: {} }, s: () => machine.add(lying) })
  else machine.play(lying)
  endRest()
  restTimer = window.setTimeout(() => {
    restTimer = 0
    if (!resting()) return
    machine.play(plan.up ? { a: 'getup', opt: { url: plan.up, opt: {} } } : { a: 'normal' })
  }, rand(20000, 60000))
  return true
}

/** After 20-60 s of standing: walk / play / talk, same timer. Walk only if roam is on. */
function idle(): void {
  // 舞台期间（手机菜单开着）宠物正被放大摆在菜单顶部：走/玩/说会跑到菜单外，必须先停。
  // 重新排下一次而不是让 idle 链断掉，菜单关闭后 20-60s 内自然恢复。
  if (petStaged()) {
    scheduleIdle()
    return
  }
  if (save.settings.hidden || window.__qqpetHostPaused || !save.havePet) return
  if (peeking() || playingDesk()) return
  if (maybeLead()) return
  if (Math.random() < 0.1 && rest()) return
  if (save.settings.roam) {
    const n = Math.trunc(Math.random() * 3)
    if (n === 0 && walk()) return
    if (n !== 2) return machine.add({ a: 'play' })
  } else if (Math.random() < 0.8) {
    return machine.add({ a: 'play' })
  }
  // 免打扰不是"小声说"：必须在询问日期/节日候选之前退出，否则免打扰期间会白白烧掉当天的限频配额
  if (save.settings.quiet) {
    // 和 petStaged() 一样重排下一次，免打扰关掉后 20-60s 内自然恢复 idle 链
    scheduleIdle()
    return
  }
  const date = Math.random() < 0.3 ? dateTalk() : null
  const talkAction = date && isCrazyThursdayLine(date) ? 'crazyThursday' : 'speak'
  speak(date ? { s: date } : { c: 'smallTalk', ai: IDLE }, talkAction, { ok: cheer, chatter: true })
}

/** Matches KFC Crazy Thursday festival/date lines so they trigger the dedicated action. */
function isCrazyThursdayLine(text: string): boolean {
  return /疯狂星期四|肯德基|V我50/i.test(text)
}

/** Recently spoken lines per talk category, so the pet does not repeat itself back to back. */
const recentByCategory = new Map<string, string[]>()

function line(c: string, s?: string): Line | null {
  let lines = TALK[c] ?? []
  if (s && !Array.isArray(lines)) lines = lines[s] ?? []
  if (!Array.isArray(lines) || lines.length === 0) return null
  const category = s ? `${c}.${s}` : c
  let recent = recentByCategory.get(category)
  if (!recent) {
    recent = []
    recentByCategory.set(category, recent)
  }
  const picked = pickWithoutRecent(lines, recent, (item) => item.tolk, (pool) => pool[rand(0, pool.length - 1)])
  if (!picked) return null
  recent.push(picked.tolk)
  const keep = Math.min(16, Math.max(1, Math.floor(lines.length / 2)))
  if (recent.length > keep) recent.splice(0, recent.length - keep)
  return picked
}

interface Say {
  /** Dialog category in TALK, with `s` as sub key; otherwise `s` is the literal text. */
  c?: string
  s?: string
  /** Button label. */
  b?: string
  /** Preempt the current animation instead of queueing. */
  now?: boolean
  /**
   * While AI is on: a prompt to rewrite the line (shown first, then replaced),
   * `IDLE` waits for the model (the stock line is only a hint), `false` keeps the text.
   */
  ai?: string | false
}

/** Shows a bubble, optionally together with an action that it waits for. Do-not-disturb drops only the bubble, never one whose button the caller waits for. */
/** How long a pinned bubble (`wait`) stays up. */
const WAIT_MS = 180_000

export function speak(t: Say, action?: string, hooks: { start?: () => void; end?: () => void; ok?: () => void; wait?: boolean; chatter?: boolean } = {}): void {
  let text = t.s ?? ''
  let button = t.b ?? '好的'
  if (t.c) {
    const l = line(t.c, t.s)
    text = l?.tolk ?? `${t.c}-${t.s}聊天数据丢失，请联系管理员处理`
    button = l?.submitText ?? '好的'
  }
  text = text.replace(/\[host]/g, info.host)
  const onOk = hooks.ok ? [hooks.ok] : []
  const show = (): void => {
    // 免打扰只挡闲聊；带确认回调的气泡（如升学考试「我要考试」）是唯一入口，必须显示 (#106)
    if (!save.settings.quiet || (hooks.ok && !hooks.chatter)) {
      // 「台词润色」关 = 原版台词原样念；开 = 等 AI 生成/润色完再开口（动作已先播，只有气泡等）
      const polish = save.settings.polish && t.ai !== false
      const blurt = (s: string): void => {
        // 入账的是它真正说出口的那句
        emitSaid(s)
        // 钉住的气泡（如「我要考试」）是唯一入口：留 3 分钟、不被别的气泡顶掉，直到被点掉
        void say(s, [button], onOk, hooks.wait ? WAIT_MS : undefined, hooks.wait)
      }
      if (!polish) blurt(text)
      else void rephrase(text, t.ai || undefined).then((s) => blurt(s ?? text))
    }
    hooks.start?.()
  }
  if (!action || (!info.health && action !== 'bury')) return show()
  // Peek is a sliver SWF; speak/play/crazyThursday would draw the full body and walk it off the edge.
  if ((action === 'speak' || action === 'play' || action === 'crazyThursday') && (machine.pose.a === 'hideleft' || machine.pose.a === 'hideright')) return show()
  const pose: Pose = { a: action, s: show, e: hooks.end }
  if (t.now) machine.play(pose)
  else machine.add(pose)
}

/** Triggers the KFC Crazy Thursday exclusive pose from idle/walk; auto-returns to idle (normal) on finish. */
export function crazyThursday(): boolean {
  if (busy() || playingDesk() || info.health < 5 || resting() || peeking()) return false
  if (machine.pose.a !== 'normal' && machine.pose.a !== 'walk') return false
  stopWalk()
  machine.play({ a: 'crazyThursday' })
  return true
}

let reviving = false
export function revive(done?: () => void): void {
  if (reviving) return
  reviving = true
  machine.play({
    a: 'revival',
    e: () => {
      speak({ s: '[host]，再次见到你很高兴~~ ', b: '我也很高兴~' })
      setInfo('health', 5)
      done?.()
      reviving = false
      burying = false
    },
  })
}

let burying = false
export function bury(done?: () => void): void {
  if (runtimeProjectionMode) {
    void dispatchRuntimeCommand(uiCommands.bury())
    return
  }
  if (burying) return
  burying = true
  update('isBury', true)
  setTray('bury')
  speak({ c: 'state', s: 'bury' }, 'bury', { start: done })
}

let projectionMailTimer = 0
let projectionMailTitle = ''
let lastPresentedLevel = 0
let projectionNeedsPrimed = false
const projectionActivityMailIds = new Set<string>()
const announcedMailIds = new Set<string>()
const MAIL_ANNOUNCED_KEY = 'qqpet:mail-announced'

function announcedMailThrough(): number {
  try {
    const value = Number(localStorage.getItem(MAIL_ANNOUNCED_KEY))
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function markMailAnnounced(latest: number): void {
  try {
    localStorage.setItem(MAIL_ANNOUNCED_KEY, String(latest))
  } catch {
    // Presentation-only marker; a blocked localStorage must not break startup.
  }
}

/** Startup catch-up for mail that arrived before this renderer connected. */
function announceStartupMail(): void {
  if (save.settings.hidden || window.__qqpetHostPaused) return
  let mails: ReturnType<typeof readMails>
  try {
    mails = readMails()
  } catch {
    return
  }
  const summary = unreadMailSummary(mails, announcedMailThrough())
  if (summary === null) return
  if (announcedMailIds.has(summary.mailId)) {
    markMailAnnounced(summary.latest)
    return
  }
  announcedMailIds.add(summary.mailId)
  markMailAnnounced(summary.latest)
  speak({ s: unreadMailNoticeText(summary), b: '这就去' }, 'speak', { ok: openEmail })
}

function presentLevel(level: number, previous: number): void {
  const cue = levelChangedCue({ previousLevel: previous, level })
  if (cue !== null) speak({ c: cue.c, now: true }, cue.action)
}

/** A snapshot without events (long offline/replay fallback) can still raise the visible level once. */
function presentProjectionLevel(level: number): void {
  if (Number.isFinite(level) === false || level <= 0) return
  if (lastPresentedLevel === 0) {
    lastPresentedLevel = level
    return
  }
  if (level > lastPresentedLevel) presentLevel(level, lastPresentedLevel)
  lastPresentedLevel = level
}

/** Coalesce a boundary batch's mail arrivals into one bubble. */
function queueProjectionMail(title: string): void {
  if (title.length > 0) projectionMailTitle = title
  if (projectionMailTimer) return
  projectionMailTimer = window.setTimeout(() => {
    projectionMailTimer = 0
    const text = mailNoticeText(projectionMailTitle)
    projectionMailTitle = ''
    speak({ s: text, b: '这就去' }, 'speak', { ok: openEmail })
  }, 250)
}

/** Domain events are presentation material in projection mode; canonical state is already in the projection. */
function handleProjectionEvent(event: OrderedEvent): void {
  const payload = event.payload as Record<string, unknown>
  switch (event.type) {
    case 'pet.died':
      setTray('dead')
      machine.play(save.isBury ? { a: 'bury' } : { a: 'dying', s: () => machine.add({ a: 'die' }) })
      return
    case 'activity.completed': {
      if (typeof payload.mailId === 'string') projectionActivityMailIds.add(payload.mailId)
      const cue = activityCompletedCue(payload)
      if (cue !== null) speak({ c: cue.c, s: cue.s, now: true }, cue.action)
      return
    }
    case 'mail.arrived': {
      const mailId = typeof payload.mailId === 'string' ? payload.mailId : ''
      if (mailId.length > 0) {
        const partOfActivity = projectionActivityMailIds.delete(mailId)
        if (partOfActivity || announcedMailIds.has(mailId)) {
          announcedMailIds.add(mailId)
          return
        }
        announcedMailIds.add(mailId)
      }
      queueProjectionMail(typeof payload.title === 'string' ? payload.title : '')
      return
    }
    case 'pet.levelChanged': {
      const previous = Number(payload.previousLevel)
      const level = Number(payload.level)
      if (Number.isFinite(previous) && Number.isFinite(level) && level > previous && level > lastPresentedLevel) {
        presentLevel(level, previous)
        lastPresentedLevel = level
      }
      return
    }
    case 'achievement.unlocked': {
      const cue = achievementCue(payload)
      if (cue !== null) windowView({ title: cue.title, msg: cue.msg, goods: [{ url: cue.src, name: cue.name }] })
      return
    }
    case 'task.progress':
      if (payload.dailyReset === true && !save.settings.hidden && !window.__qqpetHostPaused) void daily()
      return
    case 'pet.illnessChanged': {
      // A command's own medicine/diagnosis presentation is handled by items.ts.
      if (event.commandSeq !== undefined) return
      const health = Number(payload.health)
      if (Number.isFinite(health) && health > 0 && health < 5 && activity('ill') &&
        (machine.pose.a === 'normal' || machine.pose.a === 'hideleft' || machine.pose.a === 'hideright')) complain()
      return
    }
  }
}

if (runtimeProjectionMode === false) {
  let lastMood = mood()
  onInfoChange((key, prev) => {
    if (key === 'growth') {
      const before = syncLevel()
      const now = save.petComputedlInfo.level
      if (now === before) return
      const first = (now === 5 && before === 4) || (now === 10 && before === 9)
      speak({ c: first ? `first${now === 5 ? 1 : 2}` : 'levUp', now: true }, first ? 'first' : 'levUp')
    } else if (key === 'health') {
      healthChanged(prev as number)
    } else if (key === 'mood' && mood() !== lastMood) {
      lastMood = mood()
      if (stage() === 'Adult') speak({ c: 'mood', s: lastMood, now: true }, 'speak')
    } else if (key === 'hunger' || key === 'clean' || key === 'yb') {
      maybeLead()
    }
  })
} else {
  // Projection mode owns death/revival and all canonical mutations; this layer
  // only turns ordered events into local animation/speech.
  onStoreEvent(handleProjectionEvent)
  onProjectionApplied((projection, events) => {
    presentProjectionLevel(projection.save.petComputedlInfo.level)
    // The first projection establishes the reminder baseline; don't greet a
    // reconnect with a stale hunger/sickness complaint.
    if (!projectionNeedsPrimed) {
      projectionNeedsPrimed = true
      return
    }
    // Command deliveries already have their own action feedback; evaluating
    // reminders here would talk over the item/medicine line.
    if (events.length === 0 || events.some(event => event.commandSeq !== undefined)) return
    if (projection.save.settings.paused || projection.save.isBury || projection.save.petInfo.health === 0) return
    // One evaluation per projection, never per catch-up event.
    nag()
    maybeLead()
  })
  onInfoChange((key, previous) => {
    if (key === 'health' && previous === 0 && info.health > 0) machine.play({ a: 'revival' })
  })
}

function healthChanged(prev: number): void {
  const h = info.health
  if (h < 0 || Number.isNaN(h)) return setInfo('health', 0)
  if (h > 5) return setInfo('health', 5)
  if (h === 5) {
    if (prev === 0) revive()
    setActivity('ill', null)
    return setTray('normal')
  }
  if (h === 0) {
    if (save.settings.undying) return setInfo('health', 5)
    speak({ s: DEAD.tolk, now: true }, 'dying', { start: () => machine.add({ a: 'die' }) })
    return setTray('dead')
  }
  if (!activity('ill')) setActivity('ill', `${rand(0, 2)}-`)
  complain()
  setTray('ill')
}

/** Last accounted time; null makes the next tick only start the clock (start-up, or after a pause). */
let lastTick: number | null = null

/** 作弊: stats don't decay. */
export const frozen = (): boolean => save.saveJsonData.freeze === '1'
export const setFrozen = (on: boolean): void => update('saveJsonData', { freeze: on ? '1' : '0' })

/** 作弊: lets `minutes` of growth time pass at once (activities, decay, 贴心宝贝 included). */
export function skipTime(minutes: number): void {
  if (lastTick === null) return
  lastTick -= Math.max(0, Math.min(minutes, 2880)) * 60
  tick()
}

const MOOD_OUT = { work: 'stopWorkFoMood0', study: 'stopStudyFoMood0', trip: 'overTripUpFoMood0' }

/** Per-minute accounting: online time, stat decay and growth for the elapsed minutes. */
function tick(): void {
  const now = Math.floor(Date.now() / 1000)
  const today = dayStart(now)
  if (save.nowTimeLine <= today) {
    setInfo('onlineDataTime', 0)
    newDay(today)
    resetTasks()
    resetSignIn()
    void daily()
  }
  if (lastTick !== null) {
    const minutes = +((now - lastTick) / 60).toFixed(5)
    addInfo('onlineDataTime', minutes)
    addInfo('onLineTime', minutes)
    tickGift(minutes)
    // A long gap (locked screen, sleep) is replayed in minute steps so a sweetheart pet keeps tending itself meanwhile.
    const steps = info.sweetHeart ? Math.min(Math.max(Math.ceil(minutes), 1), 2880) : 1
    const dt = minutes / steps
    let grown = 0
    for (let i = 0; i < steps; i++) {
      // Work, study and travel wear the pet out faster.
      const extra = busy() ? 1 : 0
      const moodRate = moodDecayPerMinute(Boolean(extra))
      // Growth only counts the minutes the mood lasted; an activity stops when it runs out.
      const g = Math.min(dt, info.mood / moodRate)
      if (g < dt) {
        const stopped = stopTask()
        if (stopped) speak({ c: 'state', s: MOOD_OUT[stopped], now: true }, 'speak')
      }
      // 作弊「冻结状态」: hunger, cleanliness and mood stay put.
      if (!frozen()) {
        setInfo('mood', Math.max(info.mood - moodRate * dt, 0))
        setInfo('hunger', Math.max(info.hunger - (rand(2, 3) + extra) * dt, 0))
        setInfo('clean', Math.max(info.clean - (rand(2, 3) + extra) * dt, 0))
      }
      addInfo('growth', +(growthPerMinute() * g).toFixed(8))
      grown += g
      if (info.sweetHeart) selfCare(i < steps - 1)
    }
    for (const type of tickTimed(grown)) speak({ c: 'state', s: `${type}Over`, now: true }, 'speak')
    advanceTask(grown)
    tickCustody()
    careTick()
  }
  lastTick = now
  update('nowTimeLine', now)
}

/** The first need under 60% (food before cleaning before play), with the words the pet says. */
const NEEDS = [
  { stat: 'hunger', type: 'food', act: '吃东西' },
  { stat: 'clean', type: 'clean', act: '洗白白' },
  { stat: 'mood', type: 'toy', act: '玩玩具' },
] as const

/** Sweetheart: the pet tends its first low need it has a good for, with the good that wastes least (#40). */
function selfCare(quiet = false): void {
  const cfg = care()
  if (!cfg.on) return
  for (const need of NEEDS) {
    const max = save.petComputedlInfo[`${need.stat}Max`]
    if (info[need.stat] / max >= cfg[need.stat] / 100) continue
    const chosen = { food: cfg.food, clean: cfg.cleanGood, toy: cfg.toy }[need.type]
    const g = chooseCare(listGoods(need.type, 1, Number.MAX_SAFE_INTEGER).list, need.stat, max - info[need.stat], chosen) ?? restock(need.type, need.stat)
    if (!g) continue
    logCare(`自己${need.act}：${g.name}`, false)
    if (quiet) useItemQuietly(g)
    else useItem(g, false, `[host]，我可以自己${need.act}哦！~~使用了：${g.name}`)
    return
  }
}

/**
 * Per minute, by fatigue squared: a well-kept pet never falls ill, a badly neglected one (fatigue 7) in about a day and
 * a half; each point of harsh weather adds the base chance once more. The original fell ill within about 2 hours at fatigue 1.
 */
const ILL_RATE = 1 / 100_000

/** Illness for a run-down pet, and further health loss once ill. */
function healthRoll(): void {
  const f = fatigue()
  if (!f) return
  if (info.health !== 5) {
    // 8x slower than the original: at its rate an unattended Lv1 pet died within one night (median ~9.5 h).
    if (rand(0, (700 - f * 50) * 8) < 5) setInfo('health', info.health - 1)
    return
  }
  const harsh = weatherStrain()
  if (Math.random() < f * f * (1 + harsh) * ILL_RATE) {
    // Weather brings a cold; neglect any of the three.
    setActivity('ill', `${harsh ? 1 : rand(0, 2)}-`)
    setInfo('health', 4)
  }
}

/** A dead or paused pet does not age; the minutes in between are never accounted. */
function grow(): void {
  if (info.health <= 0 || save.settings.paused) {
    lastTick = null
    // 贴心宝贝 still watches over a dead pet: its revive lives in careTick, which tick() no longer reaches.
    if (info.health <= 0 && !save.settings.paused) careTick()
    return
  }
  tick()
  refreshTray()
  healthRoll()
  nag()
  void harvestNews().then((n) => n && speak({ s: n.s, b: '去看看' }, 'speak', { ok: n.ok }))
}

/** At start-up and at 06:00: the day's tasks, the holiday greeting and the day's mail. */
const weatherTalk = (launch: boolean): Promise<void> => weatherNews(launch).then((s) => void (s && speak({ s }, 'speak')))

/** Day daily() last ran for; a launch on a new day reaches it from both startPet and tick. */
let dailyDay = 0

async function daily(): Promise<void> {
  if (dailyDay === dayStart()) return
  dailyDay = dayStart()
  const today = await loadCalendar()
  rollDaily(today)
  // 免打扰期间不开口，也不悄悄烧掉当天的节日提醒配额
  const f = save.settings.quiet ? null : festival()
  if (f) speak({ s: f }, isCrazyThursdayLine(f) ? 'crazyThursday' : 'speak')
  void weatherTalk(true)
  if (deliverMails(today)) speak({ s: '[host]，邮箱里来了新邮件，快去看看吧~', b: '这就去' }, 'speak', { ok: openEmail })
}


let projectionStarted = false

/**
 * Projection startup is presentation-only: no renderer tick, no canonical
 * growth write. Enter/first, the greeting, daily calendar/weather/festival and
 * the idle timer are all local; gameplay values remain projection-fed.
 */
export function startProjectionPet(first = false): void {
  if (projectionStarted) return
  projectionStarted = true
  refreshTray()
  if (save.isBury) {
    speak({ c: 'state', s: 'bury' })
    return
  }
  if (info.health === 0) {
    speak({ s: DEAD.tolk, b: '别走~' })
    return
  }
  if (info.health < 5) setTray('ill')
  const action = first || info.growth === 0 ? 'first' : 'enter'
  const greetingLine = action === 'enter' && !save.settings.quiet && Math.random() < 0.5 ? greeting() : null
  machine.play({
    a: action,
    s: () => {
      speak(greetingLine ? { s: greetingLine.tolk, b: greetingLine.submitText } : { c: action })
      // Wait for the entrance pose to own the machine before queueing daily
      // lines; otherwise Machine.play clears the queue when it starts enter.
      void daily()
      announceStartupMail()
    },
  })
  setInterval(() => {
    if (!save.settings.hidden && !window.__qqpetHostPaused) void weatherTalk(false)
  }, 3600_000)
}

let growthTimer: ReturnType<typeof setInterval> | null = null

function startGrowth(): void {
  if (growthTimer !== null) return
  grow()
  // A task resumed after a restart may be due already.
  advanceTask(0)
  growthTimer = setInterval(grow, 60_000)
}

export function startPet(): void {
  refreshTray()
  if (save.isBury) {
    bury()
    setTray('dead')
  } else if (info.health === 0) {
    speak({ s: DEAD.tolk, b: '别走~' })
    machine.play({ a: 'dying', s: () => machine.add({ a: 'die' }) })
    setTray('dead')
  } else {
    if (info.health < 5) setTray('ill')
    const a = info.growth === 0 ? 'first' : 'enter'
    // Half the launches greet by the time of day instead of the original enter lines.
    const g = a === 'enter' && !save.settings.quiet && Math.random() < 0.5 ? greeting() : null
    machine.play({ a, s: () => speak(g ? { s: g.tolk, b: g.submitText } : { c: a }) })
    if (info.growth === 0) addInfo('growth', 1)
    void daily()
    // Bad weather can turn up later in the day.
    setInterval(() => void weatherTalk(false), 3600_000)
  }
  // Visual poses can be replaced before they run, especially when a mobile
  // host resumes. Accounting must not depend on an animation's exit callback.
  if (!save.isBury) startGrowth()
  machine.start()
}
