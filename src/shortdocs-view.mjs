/**
 * 条目文档清单 → 面板目录树。
 *
 * 谁在用：面板「世界书 → 打开目录」要的是「大分类 → 子分类 → 条目」三级可点列表，
 * 而 `OPERATIONS.list_shortdocs()` 给的是一维数组。中间这一层分组/排序放在这里 ——
 * **纯函数**，不碰磁盘、不碰 React，所以能在测试里逐条钉死。
 *
 * 为什么不放在面板里：面板是浏览器半包（`client.js`），没有测试脚手架；
 * 而"分组排序"本身就是最容易出错的一段逻辑，必须能单独验。
 */
import { CATEGORY_NAMES, SEPARATOR } from './shortdoc.mjs'

/** 分类解析失败 / 不属于任何合法分类的条目，都归到这一类。 */
export const UNCLASSIFIED_ID = 'other'
export const UNCLASSIFIED_NAME = '其他'

/**
 * 与 `Array.prototype.sort()` 默认行为一致的字符串比较。
 *
 * ⚠️ **不要用 `localeCompare`**：它按语言排序规则排，而测试（以及面板里原有的
 * `.sort()` 调用）用的是**默认的 UTF-16 码元比较**。两者对中文的次序不一样，
 * 换个比较函数就会让"看起来一致的排序"在中文条目上分叉。
 */
function cmpStr(a, b) {
  const x = String(a ?? '')
  const y = String(b ?? '')
  return x < y ? -1 : x > y ? 1 : 0
}

/** 大分类的既定次序（`CATEGORY_NAMES` 的下标）。不在清单里的排最后。 */
const CATEGORY_RANK = new Map(CATEGORY_NAMES.map((n, i) => [n, i]))
const UNKNOWN_RANK = CATEGORY_NAMES.length

/**
 * 把 `list_shortdocs` 的 `items` 变成三级目录树。
 *
 * @param {Array<object>|undefined} items `list_shortdocs()` 返回的 items
 * @returns {{total: number, categories: Array<{
 *   categoryId: string|null, categoryName: string, count: number,
 *   sections: Array<{ sectionName: string, count: number, entries: object[] }>
 * }>}}
 */
export function buildShortdocTree(items) {
  const list = Array.isArray(items) ? items : []
  const total = list.length

  /** categoryKey → 分类桶 */
  const buckets = new Map()

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue

    /**
     * 解析失败的条目**不许丢**：它们进「其他」。
     * 面板要能看到"有这么个文件、但它名字不合法"，否则用户永远不知道它存在。
     */
    const unclassified = raw.ok === false
    const categoryId = unclassified ? UNCLASSIFIED_ID : (raw.categoryId ?? null)
    const categoryName = unclassified
      ? UNCLASSIFIED_NAME
      : (raw.categoryName ?? UNCLASSIFIED_NAME)

    const key = `${categoryId ?? ''}\u0000${categoryName}`

    // 子分类名**只取子分类那一段**（不是「大分类｜子分类」）；没有子分类就是空串
    const sectionPath = Array.isArray(raw.sectionPath) ? raw.sectionPath.filter((s) => s !== '') : []
    const sectionName = sectionPath.join(SEPARATOR)

    // 纯函数：条目对象**新建**一份，绝不改入参
    const entry = {
      ...raw,
      categoryId,
      categoryName,
      sectionPath,
      sectionName,
      ok: raw.ok !== false,
      error: raw.ok === false ? (raw.error ?? '文件名不合法') : null,
      entryName: raw.entryName ?? '',
    }

    let cat = buckets.get(key)
    if (!cat) {
      cat = { categoryId, categoryName, sections: new Map() }
      buckets.set(key, cat)
    }
    let sec = cat.sections.get(sectionName)
    if (!sec) {
      sec = { sectionName, entries: [] }
      cat.sections.set(sectionName, sec)
    }
    sec.entries.push(entry)
  }

  const categories = [...buckets.values()]
    .map((cat) => {
      const sections = [...cat.sections.values()]
        .map((sec) => ({
          sectionName: sec.sectionName,
          count: sec.entries.length,
          entries: sec.entries.slice().sort((a, b) => cmpStr(a.entryName, b.entryName)),
        }))
        .sort((a, b) => cmpStr(a.sectionName, b.sectionName))
      return {
        categoryId: cat.categoryId,
        categoryName: cat.categoryName,
        count: sections.reduce((n, s) => n + s.count, 0),
        sections,
      }
    })
    .sort((a, b) => {
      const ra = CATEGORY_RANK.get(a.categoryName) ?? UNKNOWN_RANK
      const rb = CATEGORY_RANK.get(b.categoryName) ?? UNKNOWN_RANK
      if (ra !== rb) return ra - rb
      // 同档（都是未知分类）时按名字，保证次序稳定
      return cmpStr(a.categoryName, b.categoryName)
    })

  return { total, categories }
}
