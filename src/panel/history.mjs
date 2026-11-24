/**
 * 引用台账：记录「上一次已经引用过哪些文件与链接」。
 *
 * 为什么需要它：世界书是**增量**长出来的。同一个设定文件往往被反复引用，
 * 而 agent 每次开工都要重新判断「这些都是什么、哪些是新的」。
 * 台账把这件事变成确定性的对比工作：
 *   · 面板上明确标出「历史引用 / 新增引用」；
 *   · 并写一份 `引用历史.md` 给 agent 读——它不必再靠猜。
 *
 * 2.1 的落点：`大肥鱼工作室/工作区/工作日志/`（不是语料目录，避免被自己的扫描当成语料）：
 *   <工作区/工作日志>/引用历史.json   —— 机器可读，插件自己维护
 *   <工作区/工作日志>/引用历史.md     —— 给人/agent 读
 *
 * 与 2.0 的唯一差别：**本模块不再解析「状态目录」**（2.1 删掉了 state-paths）。
 * 落点由调用方用 `layoutPaths().logs` 算好，两个函数都收**台账文件的绝对路径**。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 台账文件名（机器可读）。 */
export const HISTORY_FILE = '引用历史.json'
/** 台账文件名（人/agent 可读）。 */
export const HISTORY_MD_FILE = '引用历史.md'

/**
 * 读取台账；缺失或损坏时返回空台账（不抛错，保证面板可用）。
 *
 * @param {string} file 台账文件的**绝对路径**（如 `<cwd>/大肥鱼工作室/工作区/工作日志/引用历史.json`）
 */
export function loadHistory(file) {
  if (!file || !fs.existsSync(file)) return { version: 1, updatedAt: null, entries: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') throw new Error('bad shape')
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? null,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    }
  } catch {
    // 损坏就当作全新台账：备份一份便于排障
    try {
      // 只备份**文件**：传错成目录时不能把它 rename 走
      if (fs.statSync(file).isFile()) fs.renameSync(file, `${file}.bad`)
    } catch {
      /* 备份失败不影响主流程 */
    }
    return { version: 1, updatedAt: null, entries: [] }
  }
}

/**
 * 写台账（原子写：tmp + rename）。**一律写进 `大肥鱼工作室/工作区/工作日志/`**，
 * 但路径由调用方给足——这里是「文件落在哪」，不是「状态目录怎么找」。
 *
 * @param {string} file 台账文件的**绝对路径**
 * @param {object} history 台账对象
 * @returns {{path: string, history: object}}
 */
export function saveHistory(file, history) {
  if (!file) throw new Error('saveHistory 需要台账文件的绝对路径（2.1 不再接收 outDir 目录）')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const next = { ...history, version: 1, updatedAt: new Date().toISOString() }
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return { path: file, history: next }
}

/**
 * 条目的稳定身份：文件用绝对路径，链接用 URL 本身。
 *  导出是给 Host 侧复用的：面板要在清单里逐条标「已有 / 新增」，
 *  比对口径必须与这里**完全一致**，不能在别处重写一份。
 *
 * 但**绝对路径不是可靠身份**：用户把 `资料/` 改成 `大肥鱼仓库/`（本插件自己的「归位」
 * 就会这么干）之后，所有历史 key 立刻失效。所以真实匹配走 `findHistoryMatch()`
 * 的三级兜底（key → 内容指纹 → 文件名），`keyOf` 只负责第一级。
 */
export function keyOf(item) {
  return item.kind === 'url' ? `url:${item.url}` : `file:${path.resolve(item.path ?? item.label)}`
}

/**
 * 在台账里找这个来源的历史记录。三级匹配，从最可靠到最宽松：
 *   1. `key` —— 同一路径（也是唯一能用 `keyOf` 复算的一级）；
 *   2. `fingerprint` —— **路径变了、内容没变**（改名 / 移动 / 归位迁移）；
 *   3. `label` —— 同名同类型（链接或文件名），兜底认亲。
 *
 * 第 2 级是这条链路的重点：没有它，一次「检查工作区」就把全部历史引用变成「新增」。
 *
 * @returns {{entry: object|null, by: 'key'|'fingerprint'|'label'|null}}
 */
export function findHistoryMatch(history, item) {
  const entries = history?.entries ?? []
  const key = keyOf(item)
  const byKey = entries.find((e) => e.key === key)
  if (byKey) return { entry: byKey, by: 'key' }

  if (item.kind !== 'url' && item.fingerprint) {
    const byFp = entries.find((e) => e.kind === 'file' && e.fingerprint && e.fingerprint === item.fingerprint)
    if (byFp) return { entry: byFp, by: 'fingerprint' }
  }

  const label = String(item.label ?? '').trim()
  if (label !== '') {
    const sameKind = entries.filter((e) => e.kind === item.kind && String(e.label ?? '').trim() === label)
    if (sameKind.length === 1) return { entry: sameKind[0], by: 'label' }
  }

  return { entry: null, by: null }
}

/**
 * 对比当前勾选与台账，标出历史/新增。
 * @param {{ entries: Array<{id:string,kind:string,label:string,path?:string,url?:string}> }} inventory
 * @param {{ entries: Array<{key:string, label:string, kind:string, firstSeenAt:string, lastSeenAt:string, times:number}> }} history
 */
export function classifySelection(inventory, history) {
  const selected = (inventory?.entries ?? []).filter((e) => e.checked === true || e.selected === true)

  const items = selected.map((e) => {
    const key = keyOf(e)
    const { entry: previous, by } = findHistoryMatch(history, e)
    return {
      key,
      id: e.id,
      kind: e.kind,
      label: e.label,
      path: e.path ?? null,
      url: e.url ?? null,
      fingerprint: e.fingerprint ?? null,
      /** 历史引用 = 台账里已有；新增引用 = 第一次出现 */
      status: previous ? 'history' : 'new',
      /** 靠哪一级认出来的：key（同路径）/ fingerprint（改了名）/ label（同名兜底） */
      matchedBy: by,
      /** 路径变了但内容一致 → 疑似改名，值得提示用户 */
      renamed: by === 'fingerprint' && previous?.path && e.path && previous.path !== e.path ? { from: previous.path, to: e.path } : null,
      firstSeenAt: previous?.firstSeenAt ?? null,
      lastSeenAt: previous?.lastSeenAt ?? null,
      times: previous?.times ?? 0,
    }
  })

  return {
    items,
    historical: items.filter((i) => i.status === 'history'),
    fresh: items.filter((i) => i.status === 'new'),
    renamed: items.filter((i) => i.renamed).map((i) => ({ label: i.label, ...i.renamed })),
    counts: {
      total: items.length,
      historical: items.filter((i) => i.status === 'history').length,
      fresh: items.filter((i) => i.status === 'new').length,
      renamed: items.filter((i) => i.renamed).length,
      files: items.filter((i) => i.kind === 'file').length,
      urls: items.filter((i) => i.kind === 'url').length,
    },
  }
}

/**
 * 把本次勾选合并进台账（含时间戳与累计次数）。
 *
 * 关键：**匹配走 `findHistoryMatch` 的三级兜底**，所以文件改了名/被移动之后，
 * 累计次数与首次引用时间都能**接着算**，而不是从零开始。
 * 记下 `fingerprint`，供下一次改名时继续认亲。
 *
 * @param {{ entries: Array }} history
 * @param {ReturnType<typeof classifySelection>} classified
 */
export function mergeIntoHistory(history, classified) {
  const now = new Date().toISOString()
  const byKey = new Map((history.entries ?? []).map((e) => [e.key, { ...e }]))

  // 先按「旧 key → 新 key」把改名前的记录合并掉，避免留一条孤儿
  for (const item of classified.items) {
    if (!item.renamed) continue
    const oldKey = `file:${item.renamed.from}`
    const old = byKey.get(oldKey)
    if (old && oldKey !== item.key) {
      byKey.delete(oldKey)
      byKey.set(item.key, { ...old, key: item.key })
    }
  }

  for (const item of classified.items) {
    const previous = byKey.get(item.key) ?? findHistoryMatch({ entries: [...byKey.values()] }, item).entry
    byKey.set(item.key, {
      key: item.key,
      kind: item.kind,
      label: item.label,
      path: item.path,
      url: item.url,
      /** 路径无关的身份：下一次改名靠它认亲 */
      fingerprint: item.fingerprint ?? previous?.fingerprint ?? null,
      firstSeenAt: previous?.firstSeenAt ?? now,
      lastSeenAt: now,
      times: (previous?.times ?? 0) + 1,
      /** 若这次是靠指纹认出来的，留一条痕迹便于事后核对 */
      ...(item.renamed ? { renamedFrom: item.renamed.from, renamedAt: now } : {}),
    })
  }
  return {
    ...history,
    entries: [...byKey.values()].sort((a, b) => String(a.firstSeenAt).localeCompare(String(b.firstSeenAt))),
  }
}

/** 渲染给 agent 读的 `引用历史.md`。 */
export function renderHistoryMarkdown({ classified, history, title = '世界书助手' }) {
  const lines = [
    `# ${title} · 引用历史`,
    '',
    `生成时间：${new Date().toISOString()}`,
    `本次勾选：共 ${classified.counts.total} 项（文件 ${classified.counts.files} / 链接 ${classified.counts.urls}）`,
    `其中：**历史引用 ${classified.counts.historical} 项**，**新增引用 ${classified.counts.fresh} 项**`,
    '',
    '> 这份文件是给 agent 的：它说明哪些材料以前已经用过、哪些是这次新加的，',
    '> 以便增量更新世界书，而不是把旧内容当新料重写一遍。',
    '',
  ]

  const section = (name, items) => {
    if (items.length === 0) return
    lines.push(`## ${name}（${items.length}）`, '')
    for (const it of items) {
      const kind = it.kind === 'url' ? '链接' : '文件'
      const seen = it.firstSeenAt ? `首次 ${it.firstSeenAt.slice(0, 10)}` : ''
      const times = it.times ? `累计引用 ${it.times} 次` : ''
      const meta = [kind, seen, times].filter(Boolean).join(' · ')
      lines.push(`- **${it.label}**`, `  - ${meta}`)
      if (it.url) lines.push(`  - \`${it.url}\``)
      else if (it.path) lines.push(`  - \`${it.path}\``)
    }
    lines.push('')
  }

  section('新增引用（本次第一次出现）', classified.fresh)
  section('历史引用（以前已经用过）', classified.historical)

  // 改名/移动过的来源：内容没变，只是换了位置。**必须写出来**——
  // 否则 agent 会以为是新料，或者把同一份东西当成两份引用。
  const renamed = classified.renamed ?? []
  if (renamed.length > 0) {
    lines.push(`## 改名 / 移动过的来源（${renamed.length}）`, '')
    lines.push('这些材料**以前引用过，内容没变**，只是路径变了（例如工作区归位把 `资料/` 改名成 `大肥鱼仓库/`）。')
    lines.push('它们**不是新料**，请按已有设定处理，不要当新内容重写。', '')
    for (const r of renamed) {
      lines.push(`- **${r.label}**`, `  - 原路径：\`${r.from}\``, `  - 现路径：\`${r.to}\``)
    }
    lines.push('')
  }

  const untouched = (history.entries ?? []).filter((e) => !classified.items.some((i) => i.key === e.key))
  if (untouched.length > 0) {
    lines.push(`## 台账中未被本次勾选的材料（${untouched.length}）`, '')
    lines.push('这些以前引用过，但本次没有勾选——如果你发现世界书里缺少相关内容，可以提示用户重新勾选。', '')
    for (const e of untouched.slice(0, 50)) {
      lines.push(`- ${e.label}（累计引用 ${e.times} 次，最近 ${String(e.lastSeenAt ?? '').slice(0, 10)}）`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
