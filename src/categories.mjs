// 分类的兼容层。
//
// `shortdoc.mjs`（原样移植）是七分类的唯一真相；这里只多一件事：
// 把 v2.2 的旧分类 `detail` 读成 `other`。
// 为什么单独成文件：让 `render/html.mjs` 的改动**只有 import 两行**，
// 而不是去动 shortdoc 那个资产文件。
import { CATEGORIES, CATEGORY_IDS, categoryById } from './shortdoc.mjs'

export { CATEGORIES, CATEGORY_IDS, categoryById }

/** 只允许**读**的旧分类：v2.2 的 detail。 */
export const LEGACY_CATEGORY_IDS = Object.freeze(['detail'])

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
