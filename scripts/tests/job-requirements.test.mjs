import assert from 'node:assert/strict'
import test from 'node:test'

// Direct import of the pure module: it must stay free of runtime imports so it
// can be unit-tested under Node's type stripping without the renderer store.
import { unmetWorkReasons } from '../../src/renderer/pet/job-requirements.ts'

const SUBJECTS = ['chinese', 'mathematics', 'politics', 'music', 'art', 'manner', 'pe', 'labouring', 'wushu']
const SUBJECT_NAMES = {
  chinese: '语文',
  mathematics: '数学',
  politics: '政治',
  music: '音乐',
  art: '艺术',
  manner: '礼仪',
  pe: '体育',
  labouring: '劳技',
  wushu: '武术',
}

// Mirrors jobs.ts SCHOOLS: 0-9 no diploma, 10-30 小学, 31-71 中学, 72-167 大学, 168+ 研究生.
const SCHOOLS = [
  [9, ''],
  [30, '小学'],
  [71, '中学'],
  [167, '大学'],
  [Infinity, '研究生'],
]

const studyInfo = (overrides = {}) => ({
  ...Object.fromEntries(SUBJECTS.map((subject) => [subject, 0])),
  ...overrides,
})

const diplomaOf = (subject, value) => {
  const school = SCHOOLS.find(([max]) => value <= max)[1]
  return school === '' ? '' : school + SUBJECT_NAMES[subject]
}

// 歌手: level 12, intel 1000, strong 1000, charm 1500, 中学音乐.
const singer = {
  needLevel: 12,
  useArtt: { intel: 1000, strong: 1000, charm: 1500 },
  education: { music: 31 },
}
const metPet = { level: 12, charm: 1500, intel: 1000, strong: 1000 }

test('real singer data reports level, charm and strong but never education', () => {
  const reasons = unmetWorkReasons(
    singer,
    { level: 11, charm: 839, intel: 1030, strong: 377 },
    studyInfo({ music: 31 }),
    diplomaOf,
  )
  assert.deepEqual(reasons, [
    '等级不足（当前11级，需要12级）',
    '魅力不足（当前839，需要1500）',
    '武力不足（当前377，需要1000）',
  ])
  assert.equal(reasons.some((reason) => reason.includes('学历')), false, 'music=31 satisfies the 中学音乐 requirement')
})

test('education boundary: 30 is 小学音乐, 31 is 中学音乐', () => {
  assert.deepEqual(
    unmetWorkReasons(singer, metPet, studyInfo({ music: 30 }), diplomaOf),
    ['学历不足（当前小学音乐，需要中学音乐）'],
  )
  assert.deepEqual(unmetWorkReasons(singer, metPet, studyInfo({ music: 31 }), diplomaOf), [])
})

test('level requirement is inclusive (>=)', () => {
  const job = { needLevel: 12 }
  assert.deepEqual(unmetWorkReasons(job, { ...metPet, level: 12 }, studyInfo(), diplomaOf), [])
  assert.deepEqual(
    unmetWorkReasons(job, { ...metPet, level: 11 }, studyInfo(), diplomaOf),
    ['等级不足（当前11级，需要12级）'],
  )
})

test('stat requirements are inclusive and report only the low stat in charm/intel/strong order', () => {
  const job = { useArtt: { charm: 1500, intel: 1000, strong: 1000 } }
  const base = { level: 1, charm: 1500, intel: 1000, strong: 1000 }
  assert.deepEqual(unmetWorkReasons(job, base, studyInfo(), diplomaOf), [])
  assert.deepEqual(
    unmetWorkReasons(job, { ...base, charm: 1499 }, studyInfo(), diplomaOf),
    ['魅力不足（当前1499，需要1500）'],
  )
  assert.deepEqual(
    unmetWorkReasons(job, { ...base, intel: 999 }, studyInfo(), diplomaOf),
    ['智力不足（当前999，需要1000）'],
  )
  assert.deepEqual(
    unmetWorkReasons(job, { ...base, strong: 999 }, studyInfo(), diplomaOf),
    ['武力不足（当前999，需要1000）'],
  )
})

test('all satisfied returns [] and an unfinished school reads as 无学历', () => {
  assert.deepEqual(unmetWorkReasons(singer, metPet, studyInfo({ music: 31 }), diplomaOf), [])
  assert.deepEqual(
    unmetWorkReasons(singer, metPet, studyInfo({ music: 0 }), diplomaOf),
    ['学历不足（当前无学历，需要中学音乐）'],
  )
})

test('reasons are ordered level, stats, then education entries', () => {
  assert.deepEqual(
    unmetWorkReasons(
      { needLevel: 12, useArtt: { charm: 1500, intel: 1000, strong: 1000 }, education: { music: 31 } },
      { level: 11, charm: 0, intel: 0, strong: 0 },
      studyInfo({ music: 0 }),
      diplomaOf,
    ),
    [
      '等级不足（当前11级，需要12级）',
      '魅力不足（当前0，需要1500）',
      '智力不足（当前0，需要1000）',
      '武力不足（当前0，需要1000）',
      '学历不足（当前无学历，需要中学音乐）',
    ],
  )
  assert.deepEqual(
    unmetWorkReasons(
      { education: { music: 31, politics: 31 } },
      metPet,
      studyInfo({ music: 0, politics: 0 }),
      diplomaOf,
    ),
    [
      '学历不足（当前无学历，需要中学音乐）',
      '学历不足（当前无学历，需要中学政治）',
    ],
  )
})
