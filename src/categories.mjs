// 分类的兼容层。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-categories

import { CATEGORIES, CATEGORY_IDS, categoryById } from './shortdoc.mjs'

export { CATEGORIES, CATEGORY_IDS, categoryById }

/** 旧的 detail 分类 → other（只读映射，渲染与统计用；不写回文件）。 */
const LEGACY_TO_OTHER = Object.freeze({ detail: 'other' })

/** 旧分类 id → 现分类 id（渲染与统计用；不写回文件）。 */
export function migrateCategoryId(id) {
  return LEGACY_TO_OTHER[id] ?? id
}

/** 分类 id 或中文名 → 规范 id；认不出回 null。 */
export function normalizeCategory(value) {
  if (!value) return null
  const raw = String(value).trim()
  if (!raw) return null
  if (CATEGORY_IDS.includes(raw)) return raw
  const migrated = migrateCategoryId(raw)
  if (CATEGORY_IDS.includes(migrated)) return migrated
  const byName = CATEGORIES.find((c) => c.name === raw)
  return byName ? byName.id : null
}
