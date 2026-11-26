import type { CalendarDay } from '../../shared/ipc'
import { findLast } from '../../shared/compat'
import { CRAZY_THURSDAY, festivalLingerLineForDayKey, festivalLineForDayKey } from '../../shared/pet-runtime/festival'
import { FESTIVAL, GREET, HOLIDAY } from './data/greet'
import type { Line } from './data/talk'
import { rand } from './rand'
import { createSpeechThrottle, localDayKey } from './speech-throttle'
import { save } from './store'

const WEEK = '日一二三四五六'

/** Today first; empty while offline. */
let days: CalendarDay[] = []

/** Refreshes the calendar; today's entry, or undefined while offline. */
export async function loadCalendar(): Promise<CalendarDay | undefined> {
  days = await window.qqpet.calendar()
  return days[0]
}

const pick = <T>(list: T[]): T => list[rand(0, list.length - 1)]

/** Date, countdown, weekend and greeting markers; one instance per module load, so every VM context uses its own localStorage. */
const throttle = createSpeechThrottle(((): Storage | null => {
  // A WebView with cookies/privacy mode blocked throws on the property access itself; markers just stay in memory-less mode.
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
})())

interface CalendarView {
  /** Index of today's entry, or -1 while the feed starts after today. */
  index: number
  today: CalendarDay | undefined
  tomorrow: CalendarDay | undefined
}

/** Today's entry by local wall clock (not days[0], which is yesterday before the 06:00 roll), plus the next one. */
function calendarView(): CalendarView {
  const index = days.findIndex((day) => day.date === localDayKey(Date.now()))
  const base = index >= 0 ? index : 0
  return { index, today: days[base], tomorrow: days[base + 1] }
}

/** Today's date as the pet would put it: weekday, lunar date, holiday or solar term. */
export function dayText(): string {
  const { today } = calendarView()
  const week = `星期${WEEK[new Date().getDay()]}`
  if (!today) return week
  return [week, `农历${today.lunar}`, today.holiday && (today.holiday.off ? `${today.holiday.name}放假` : `${today.holiday.name}调休上班`), today.term].filter(Boolean).join('，')
}

/** A launch greeting for the current time of day; once per time-of-day bucket and day. */
export function greeting(): Line | null {
  const now = new Date()
  const entry = findLast(GREET, ([from]) => now.getHours() >= from)
  if (!entry) return null
  // 23:00 and 00:00 share the late-night lines, so they also share one bucket.
  const bucketKey = entry[0] === 23 ? '0' : String(entry[0])
  if (!throttle.canGreetBucket(bucketKey, now.getTime())) return null
  throttle.markGreetBucket(bucketKey, now.getTime())
  return pick(entry[1])
}

/** Festival remarks: today's holiday, festival, make-up working day or solar term; only solar festivals while offline. */
// 节日提醒节流：没回应最多提 3 次，主人回应后只再提 1 次；计数与"已回应"落盘，重启不重置，跨天才清
const THROTTLE_KEY = 'qqpet:festival-throttle'
let festivalSaid = 0
let userAnswered = false
let lastLunar = ''

function saveThrottle(): void {
  try { localStorage.setItem(THROTTLE_KEY, JSON.stringify({ lastLunar, festivalSaid, userAnswered })) } catch { /* 忽略 */ }
}

/** 主人说了话（聊天/语音/点按钮）——节日提醒只再提一次就打住。 */
export function noteUserSpoke(): void {
  userAnswered = true
  saveThrottle()
}

/** 节日提醒是否已提满——供 AI 提示词用：提满后闲聊别再主动提节日，否则 AI 凭"农历九月初九"自己又编一堆重阳。 */
export function festivalExhausted(): boolean {
  return festivalSaid >= (userAnswered ? 2 : 3)
}

/** 疯狂星期四常客徽章：任务存档的可选字段，坏档静默视为未获得。 */
function festivalBadgeTitle(): string | null {
  try {
    const task: unknown = JSON.parse(save.saveJsonData.task || '{}')
    if (task === null || typeof task !== 'object') return null
    const badges = (task as { festivalBadges?: unknown }).festivalBadges
    if (badges === null || typeof badges !== 'object') return null
    const title = (badges as Record<string, unknown>)[CRAZY_THURSDAY.activityId]
    return typeof title === 'string' && title.length > 0 ? title : null
  } catch {
    return null
  }
}

interface Remark {
  line: string
  /** Spends one remark from the day's quota; only the remark a caller actually uses commits. */
  commit: () => void
}

/** The festival remark due right now, without spending the quota: callers collect candidates first. */
function peekFestival(now: Date): Remark | null {
  const { today: d, tomorrow } = calendarView()
  const solar = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  // 节流键按农历日（无则公历日）：跨天自动重置
  const key = d?.lunar ?? solar
  if (key !== lastLunar) {
    // 跨天/重启：先恢复同一天的持久化计数，避免重启后重复提醒
    lastLunar = key
    festivalSaid = 0
    userAnswered = false
    try {
      const saved = JSON.parse(localStorage.getItem(THROTTLE_KEY) ?? 'null')
      if (saved && saved.lastLunar === key) {
        festivalSaid = saved.festivalSaid
        userAnswered = saved.userAnswered
      }
    } catch { /* 忽略 */ }
  }
  // 没回应最多提 3 次，回应后只再提 1 次——所有调用方（daily 问候、dateTalk 闲聊）共用此限
  const cap = userAnswered ? 2 : 3
  if (festivalSaid >= cap) return null
  const commit = (): void => { festivalSaid++; saveThrottle() }
  // 候选构建只是"偷看"，真正被选中的那条才 commit，否则随便挑日期就把节日名额烧掉了
  const said = (line: string): Remark => ({ line, commit })
  // 疯狂星期四：周三预告/周四当日/周五余韵优先于普通节日文案；拿到四周常客徽章后换一句自我介绍。
  const dayKey = d?.date ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const festivalLine = festivalLineForDayKey(dayKey) ?? festivalLingerLineForDayKey(dayKey)
  if (festivalLine) {
    const badge = festivalBadgeTitle()
    return said(badge ? `[host]，我可是「${badge}」，这周的疯狂星期四餐盒可别忘了留给我哦，V我50！~` : festivalLine)
  }
  const holiday = tomorrow?.lunar === '正月初一' ? '除夕' : d?.holiday?.off ? d.holiday.name : null
  const lines = (holiday && HOLIDAY[holiday]) || FESTIVAL[solar] || (d && FESTIVAL[d.lunar])
  if (lines) return said(pick(lines))
  if (holiday) return said(`[host]，今天是${holiday}，放假啦！祝你${holiday}快乐，今天要好好玩哦~`)
  if (d?.holiday) return said(`[host]，今天${d.holiday.name}调休要上班，辛苦啦，我给你加油！`)
  if (d?.term) return said(`[host]，今天是${d.term}，换季了要注意身体哦~`)
  return null
}

/** True once the date line was used today; the AI prompt uses it to stop volunteering dates. */
export function dateExhausted(): boolean {
  return !throttle.canSayDate(Date.now())
}

/** What the pet says about today's holiday, festival, make-up working day or solar term; spends one remark. */
export function festival(): string | null {
  const remark = peekFestival(new Date())
  if (!remark) return null
  remark.commit()
  return remark.line
}

/** A small-talk line about the date, countdown, weekend or festival; null when nothing new is due. */
export function dateTalk(): string | null {
  const now = new Date()
  const nowMs = now.getTime()
  const { index, today } = calendarView()
  const candidates: Remark[] = []
  if (today && throttle.canSayDate(nowMs)) {
    candidates.push({
      line: `[host]，今天是农历${today.lunar}，星期${WEEK[now.getDay()]}~`,
      commit: () => throttle.markDateSaid(nowMs),
    })
  }
  const base = index >= 0 ? index : 0
  if (throttle.canSayCountdown(nowMs)) {
    for (let at = base + 1; at <= Math.min(days.length - 1, base + 7); at++) {
      const holiday = days[at].holiday
      if (!holiday || !holiday.off || holiday.name === today?.holiday?.name) continue
      candidates.push({
        line: `[host]，再过${at - base}天就是${holiday.name}啦，放假有什么计划吗？`,
        commit: () => throttle.markCountdownSaid(nowMs),
      })
      break
    }
  }
  if (today && (now.getDay() === 0 || now.getDay() === 6) && !today.holiday && throttle.canSayWeekend(nowMs)) {
    candidates.push({ line: '周末啦，[host]今天好好休息一下吧~', commit: () => throttle.markWeekendSaid(nowMs) })
  }
  const festive = peekFestival(now)
  if (festive) candidates.push(festive)
  if (candidates.length === 0) return null
  const chosen = pick(candidates)
  chosen.commit()
  return chosen.line
}
