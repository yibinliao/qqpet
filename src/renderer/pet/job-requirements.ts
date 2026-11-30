import type { StudyInfo } from '../../shared/save'
import type { Good } from './data/goods'

/** Attribute checks in the order the server evaluates and the UI lists them. */
const ATTRIBUTES = [
  { key: 'charm', label: '魅力' },
  { key: 'intel', label: '智力' },
  { key: 'strong', label: '武力' },
] as const

/**
 * The unmet work requirements in the work panel's order (level,
 * charm/intel/strong, education); empty when the pet qualifies. Mirrors the
 * `>=` checks in src/shared/pet-runtime/handlers-c.ts so the caller can
 * explain a `not_available` rejection without guessing.
 */
export function unmetWorkReasons(
  job: Pick<Good, 'needLevel' | 'useArtt' | 'education'>,
  pet: { level: number; charm: number; intel: number; strong: number },
  studyInfo: StudyInfo,
  diplomaOf: (subject: keyof StudyInfo, value: number) => string,
): string[] {
  const reasons: string[] = []
  const needLevel = job.needLevel ?? 0
  if (needLevel > pet.level) reasons.push(`等级不足（当前${pet.level}级，需要${needLevel}级）`)
  for (const { key, label } of ATTRIBUTES) {
    const required = job.useArtt?.[key] ?? 0
    if (required > pet[key]) reasons.push(`${label}不足（当前${pet[key]}，需要${required}）`)
  }
  for (const [subject, required] of Object.entries(job.education ?? {}) as [keyof StudyInfo, number][]) {
    const current = studyInfo[subject] ?? 0
    if (required > current) {
      reasons.push(`学历不足（当前${diplomaOf(subject, current) || '无学历'}，需要${diplomaOf(subject, required)}）`)
    }
  }
  return reasons
}
