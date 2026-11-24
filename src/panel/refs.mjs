/**
 * 引用统计：数「这份语料文件被现有设定条目引用了多少篇」。
 *
 * 用途：面板要把投料清单按「有没有被写过」排序/标注 —— 一份稿子被 3 篇条目引用过，
 * 说明它已经消化了；一份 0 篇，说明还是生料。这只是**计数**，不做语义判断。
 *
 * 口径（确定性的部分）：
 *   · 递归读 `docsDir` 下所有 `.txt`（组子目录也读），每篇都用 `parseBody` 解析；
 *   · 只看每个条目（父 + 子条目）`用户原文：` 块里的**定位符**，`> ` 开头的引用原文不算；
 *   · 定位符 `大肥鱼仓库/投递/稿子.txt#12-20` 与 `大肥鱼仓库/投递/稿子.txt` **算同一个文件**
 *     （行区间只影响 locators 的一次命中，不影响认哪个文件）。
 *
 * 基准目录（定位符里的相对路径拼到哪）——按下面的顺序取，取不到就**明说**，不静默算 0：
 *   1. 显式参数 `cwd`；
 *   2. `files` 里任一路径的祖先中名为 `大肥鱼仓库` 的那一层 → 取它的**父目录**
 *      （工作区根，如 `D:/ws`）。优先用它：语料本来就躺在仓库里，仓库名是确定的锚点；
 *   3. `docsDir` 的祖先中名为 `大肥鱼工作室` 的那一层 → 取它的父目录
 *      （组子目录 `…/设定条目/第二卷` 也照样算得对，不必假设层级深度）；
 *   4. 都拿不到 → 往 `warnings` 里写原因，相对路径的引用一律不计（不猜）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseBody, parseLocator, looksLikeLocator } from '../shortdoc.mjs'

/** 仓库目录名：定位符里的相对路径通常以它开头。 */
const REPO_SEGMENT = '大肥鱼仓库'
/** 工作室目录名：`docsDir` 一定落在它下面。 */
const STUDIO_SEGMENT = '大肥鱼工作室'

/** 归一化后的路径身份：绝对路径、正斜杠、小写（Windows 大小写不敏感）。 */
function normKey(p) {
  return path.resolve(String(p ?? '')).replace(/\\/g, '/').toLowerCase()
}

/**
 * 在某个路径的**祖先**里找一个固定名字的目录，返回它的**父目录**（即工作区根）。
 * 找不到返回 null。
 */
function workspaceRootOf(target, segment) {
  const segs = path.resolve(String(target ?? '')).replace(/\\/g, '/').split('/')
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    if (segs[i] !== segment) continue
    const parent = segs.slice(0, i).join('/')
    if (parent === '' || /^[A-Za-z]:$/.test(parent)) return null // 根目录：没有「工作区」可言
    return path.resolve(parent)
  }
  return null
}

/** 递归列出目录下所有 `.txt`（跳过点文件与 Office 锁文件）。 */
function listTxt(dir) {
  const out = []
  const walk = (current) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (entry.isFile() && /\.txt$/i.test(entry.name)) out.push(full)
    }
  }
  walk(path.resolve(dir))
  return out.sort()
}

/** 一条定位符 → 可能对应的绝对路径 key（按可信度排）。 */
function candidateKeys(baseDir, locatorPath) {
  const raw = String(locatorPath ?? '')
    .trim()
    .replace(/\\/g, '/')
  if (raw === '') return []
  if (path.isAbsolute(raw)) return [normKey(raw)]
  const keys = [normKey(path.resolve(baseDir, raw))]
  // 写法省略仓库名的（`投递/稿子.txt`）再按仓库根试一次；只在目标是已知语料文件时才算命中
  if (!raw.startsWith(`${REPO_SEGMENT}/`)) keys.push(normKey(path.resolve(baseDir, REPO_SEGMENT, raw)))
  return keys
}

/**
 * 数「这些语料文件被 `docsDir` 下的设定条目引用了多少篇」。
 *
 * @param {{docsDir: string, files: string[], cwd?: string}} args
 *   docsDir = 设定条目目录（绝对路径）；files = 语料文件的绝对路径数组；
 *   cwd = 可选，工作区根（定位符相对路径的基准）。省略时按模块头注释的顺序推断。
 * @returns {{byPath: Map<string, {entries: number, locators: number}>, scanned: number, warnings: string[]}}
 *   byPath 的 key = 归一化后的**绝对路径小写**（正斜杠），例如
 *   `d:/ws/大肥鱼仓库/投递/稿子.txt`。`entries` = 命中的条目文件数（同一篇里出现两次只算 1），
 *   `locators` = 命中次数。传进来的每个文件都会有一条（没被引用就是 0）——
 *   这样面板拿 `byPath.get(key)` 永远拿得到数，不用区分「没这个词」和「0 次」。
 *   `scanned` = **解析成功并参与统计**的条目文档数（UNPARSABLE 的不算）；`warnings` 永远有这几类：
 *   目录缺失、条目读不出来 / UNPARSABLE、拿不到基准目录 —— 都是**非致命**的，计数照常返回。
 */
export function countEntryRefs({ docsDir, files, cwd } = {}) {
  const warnings = []
  const targetFiles = (Array.isArray(files) ? files : []).filter(Boolean)
  const byPath = new Map()
  for (const file of targetFiles) byPath.set(normKey(file), { entries: 0, locators: 0 })

  const result = { byPath, scanned: 0, warnings }

  if (!docsDir) {
    warnings.push('没有给 docsDir（设定条目目录）—— 没有可统计的条目。')
    return result
  }
  const dir = path.resolve(String(docsDir))
  if (!fs.existsSync(dir)) {
    warnings.push(`设定条目目录不存在：${dir}（还没写过条目？）—— 本次统计为空。`)
    return result
  }

  const baseDir = (() => {
    if (cwd) {
      const resolved = path.resolve(String(cwd))
      if (fs.existsSync(resolved)) return resolved
      warnings.push(`基准目录不存在：${resolved} —— 定位符算不成绝对路径，相对路径的引用按 0 计。`)
      return null
    }
    for (const file of targetFiles) {
      const root = workspaceRootOf(file, REPO_SEGMENT)
      if (root) return root
    }
    const fromDocs = workspaceRootOf(dir, STUDIO_SEGMENT)
    if (fromDocs) return fromDocs
    warnings.push(
      `拿不到基准目录：${targetFiles.length > 0 ? '语料文件都不在「大肥鱼仓库」里，' : '没有传 files，'}设定条目目录也不在「大肥鱼工作室」下 —— ` +
        '定位符的相对路径算不成绝对路径，这部分引用按 0 计（请用 cwd 参数指定工作区根）。',
    )
    return null
  })()

  for (const docFile of listTxt(dir)) {
    const name = path.basename(docFile)
    let text = ''
    try {
      text = fs.readFileSync(docFile, 'utf8')
    } catch (error) {
      warnings.push(`${name}：读取失败（${error.message}），已跳过。`)
      continue
    }
    const body = parseBody(text, { fileName: name })
    if (!body.ok || !body.head) {
      warnings.push(`${name}：UNPARSABLE（${body.errors[0] ?? '正文无法解析'}），已跳过。`)
      continue
    }
    result.scanned += 1

    // 先按「这一篇命中了几次」聚合：同一篇里出现两次，entries 仍只算 1 篇
    const hits = new Map()
    for (const block of [body.head, ...(body.head.children ?? [])]) {
      for (const rawLine of String(block.sourceBlock ?? '').split(/\r?\n/)) {
        const line = rawLine.trim()
        if (line === '' || /^>\s?/.test(line)) continue // `> ` 是引用原文，不是定位符
        if (!looksLikeLocator(line)) continue
        let locator
        try {
          locator = parseLocator(line)
        } catch {
          continue
        }
        if (!locator?.ok || !locator.path) continue // 链接不算「语料文件被引用」
        if (!baseDir) continue
        const key = candidateKeys(baseDir, locator.path).find((k) => byPath.has(k))
        if (!key) continue
        hits.set(key, (hits.get(key) ?? 0) + 1)
      }
    }
    for (const [key, times] of hits) {
      const stat = byPath.get(key)
      stat.entries += 1
      stat.locators += times
    }
  }

  return result
}
