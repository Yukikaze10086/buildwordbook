// 面板独占通道（扫描 → 确认 → 任务书 → 导入）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-panel-pipeline

import fs from 'node:fs'
import path from 'node:path'
import { escapeCell, fmtBytes } from '../util/format.mjs'
import { VALID_ROLES, coercedRoleEntries, sourceKeyOf, sourcesFromEntries } from './manifest-sources.mjs'
import { REPO_INBOX_NAME, relativeToWorkspace } from '../workspace-layout.mjs'
import { discoverCorpus } from '../workspace-corpus.mjs'
import { groupOptions, createGroup, groupDirsOf } from '../core/groups.mjs'
import * as dao from '../store/dao.mjs'
import { bindSession } from '../core/subject.mjs'
import { wbError, CODES } from '../core/envelope.mjs'
import {
  HISTORY_FILE,
  HISTORY_MD_FILE,
  classifySelection,
  composePrompt,
  countEntryRefs,
  draftAdviceLine,
  effectiveWindows,
  findHistoryMatch,
  loadHistory,
  loadPanelSettings,
  mergeIntoHistory,
  profileFile,
  promptLibrary,
  renderHistoryMarkdown,
  saveHistory,
  scanDrafts,
  settingsContract,
  honestyContract,
  statusForPanel,
} from '../panel-settings.mjs'
import { estimateSources } from '../estimate.mjs'
import { ingestShare } from '../adapters/deepseek-share.mjs'
import { SHARE_URL_RE, findSplitFiles, writeShareSession } from '../share-split.mjs'

/** 状态文件名（都在 `工作日志/` 下）。 */
export const INVENTORY_FILE = '清单.json'
export const MANIFEST_FILE = '来源清单.json'
export const GROUP_MAP_FILE = '来源分组.json'
export const CHECKLIST_MD_FILE = '来源核对表.md'
/** W-09：勾选状态（刷新/确认之间保留；确认成功后清空）。 */
export const CHECKED_FILE = '清单勾选.json'
/** 合法的投料角色（与 src/source-roles.mjs 同一张表；这里是"能不能写进来源清单"的白名单）。 */
export { VALID_ROLES }
/** 链接的自定义名称（url → 用户起的名）。链接清单里只有 URL，名字放这里。 */
export const LINK_NAMES_FILE = '链接名称.json'

export function pipelinePaths(paths) {
  return {
    inventory: path.join(paths.logs, INVENTORY_FILE),
    manifest: path.join(paths.logs, MANIFEST_FILE),
    history: path.join(paths.logs, HISTORY_FILE),
    historyMd: path.join(paths.logs, HISTORY_MD_FILE),
    groupMap: path.join(paths.logs, GROUP_MAP_FILE),
    checklist: path.join(paths.logs, CHECKLIST_MD_FILE),
    linkNames: path.join(paths.logs, LINK_NAMES_FILE),
    checked: path.join(paths.logs, CHECKED_FILE),
    progress: path.join(paths.logs, '进度.json'),
    task: paths.task,
  }
}

/** 勾选的持久化键：文件用相对路径（改名后失配可以接受），链接用 URL。 */
export function checkedKeyOf(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.kind === 'url') return `url:${entry.url ?? ''}`
  if (entry.kind === 'file') return `file:${entry.relPath ?? entry.path ?? ''}`
  return entry.id ?? null
}

/** W-09：把勾选状态落盘（面板每次勾选变更都调一次）。 */
export function saveChecked(context, { checked = [] } = {}) {
  const paths = pipelinePaths(context.paths)
  const map = {}
  for (const key of Array.isArray(checked) ? checked : []) {
    if (typeof key === 'string' && key.trim()) map[key.trim()] = true
  }
  writeJson(paths.checked, map)
  return { ok: true, saved: Object.keys(map).length, file: relativeToWorkspace(context.paths, paths.checked) }
}

/* ------------------------------ 小工具 ------------------------------ */

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 原子写：先写临时文件再 rename，避免半截 JSON 把面板打挂。 */
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

// 对外保持 export function fmtBytes 的老形状（面板/测试都在用），内部实现收在 util/format.mjs
export { fmtBytes }

/** 比路径用小写 + 正斜杠：Windows 大小写不敏感，两侧口径必须一致。 */
function normKey(file) {
  return path.resolve(String(file ?? '')).replace(/\\/g, '/').toLowerCase()
}

/**
 * 把「映射文件里写的路径」统一成绝对再比。
 *
 * 为什么要这一步：映射文件里存的是**相对工作区**的路径（工作区可以整体搬走），
 * 而 `path.resolve()` 对相对路径用的是**宿主进程的 cwd**（profile / 插件目录），
 * 两边永远对不上 —— 症状就是"导入时分了组，生成清单却全落到默认组"。
 */
function absKeyOf(cwd, file) {
  const raw = String(file ?? '')
  return path.isAbsolute(raw) ? normKey(raw) : normKey(path.join(cwd, raw))
}

function relOf(cwd, file) {
  return path.relative(cwd, file).split(path.sep).join('/')
}

/**
 * 「来源清单条目」的身份键：文件按**绝对路径**归一，链接按小写 URL。
 * 实现在 `manifest-sources.mjs`（与 检测工具/repair-manifest.mjs 共用一份，别在这里再写一遍）。
 */
export { sourceKeyOf }

/* --------------------------- 分组映射文件 --------------------------- */

/**
 * `来源分组.json`：组名 ↔ 文件清单（用户 2026-11-25 的裁决）。
 *
 * 为什么要它：语料**扁平**放（不再按组分子目录），但一个工作区可能有多个任务批次（组）。
 * 于是「这份原料属于哪个组」必须有一份显式记录 —— 它就是生成待执行文件时的分组依据。
 *
 * 向后兼容：老工作区里已经存在的 `投递/<组目录>/` 仍然认（扫描时按所在子目录推组），
 * 读到就补进映射文件；用户手改映射文件也生效。
 */
export function loadGroupMap(file) {
  const parsed = readJson(file)
  const groups = parsed && typeof parsed.groups === 'object' && parsed.groups ? parsed.groups : {}
  return { version: 1, updatedAt: parsed?.updatedAt ?? null, groups }
}

export function saveGroupMap(file, map) {
  const next = { ...map, version: 1, updatedAt: new Date().toISOString() }
  writeJson(file, next)
  return next
}

/** 按「老式组子目录 → 映射文件 → 当前组」三级判定这份文件属于哪个组。 */
function groupOfFile(context, file, groupMap) {
  const rel = relOf(context.cwd, file).split('/')
  const inboxAt = rel.indexOf(REPO_INBOX_NAME)
  if (inboxAt >= 0 && rel.length > inboxAt + 2) {
    const sub = rel[inboxAt + 1]
    const hit = groupOptions(context.db).find((g) => g.dir && g.dir === sub)
    if (hit) return hit.gid
  }
  const key = normKey(file)
  for (const [gid, group] of Object.entries(groupMap.groups ?? {})) {
    if (Array.isArray(group?.files) && group.files.some((f) => absKeyOf(context.cwd, f) === key)) return gid
  }
  return context.groupId
}

/**
 * 链接属于哪个组（2026-11-25 用户指出的设计缺口）。
 *
 * 原先链接一律 `entry.gid = context.groupId`，而 `来源分组.json` 只记文件 ——
 * 于是"导入链接时选的分组"根本不存在，勾选时也看不出这条链接算进哪个组。
 * 现在与文件同一套口径：先查各组的 `urls`，查不到才归当前组；新链接在扫描时落盘。
 */
function groupOfUrl(context, url, groupMap) {
  const needle = String(url ?? '').trim()
  if (!needle) return context.groupId
  for (const [gid, group] of Object.entries(groupMap.groups ?? {})) {
    if (Array.isArray(group?.urls) && group.urls.some((item) => String(item ?? '').trim() === needle)) return gid
  }
  return context.groupId
}

/* ------------------------------ 扫描 ------------------------------ */

/**
 * 扫描语料 → 清单。
 *
 * 每条同时给两个「引用」数字（用户裁决：两个都显示）：
 *   · `times`      —— 台账累计次数（每次提交确认 +1；改名/移动靠内容指纹认亲，不重复计）
 *   · `refEntries` —— 现有 `设定条目/*.txt` 里「用户原文」定位符命中它的**篇数**
 *   · `refLocators`—— 命中次数（同一篇里出现两次算 2）
 */
export function scanSources(context, input = {}) {
  const paths = pipelinePaths(context.paths)
  const discovery = discoverCorpus(context.cwd)
  const groupMap = loadGroupMap(paths.groupMap)
  const history = loadHistory(paths.history)
  const groups = groupOptions(context.db)

  const warnings = []
  const entries = []

  for (const file of discovery.corpus.files) {
    let profile
    try {
      profile = profileFile(file)
    } catch (error) {
      warnings.push(`画像失败（已跳过）：${relOf(context.cwd, file)} —— ${error.message}`)
      continue
    }
    const previous = findHistoryMatch(history, { kind: 'file', path: file, fingerprint: profile.fingerprint, label: profile.name })
    entries.push({
      id: `file:${file}`,
      kind: 'file',
      label: profile.name,
      path: file,
      relPath: relOf(context.cwd, file),
      bytes: profile.bytes,
      size: fmtBytes(profile.bytes),
      fingerprint: profile.fingerprint,
      role: profile.suspected,
      confidence: profile.confidence,
      reasons: profile.reasons ?? [],
      warnings: profile.warnings ?? [],
      /** 台账：历史 / 新增 */
      status: previous.entry ? 'history' : 'new',
      /** 靠哪一级认出来的：key（同路径）/ fingerprint（改过名）/ label（同名兜底） */
      matchedBy: previous.by,
      times: previous.entry?.times ?? 0,
      renamedFrom: previous.by === 'fingerprint' ? previous.entry?.path ?? null : null,
      checked: false,
      selectable: true,
    })
  }

  const linkNames = readJson(paths.linkNames) ?? {}
  for (const url of discovery.links.urls) {
    const displayName = typeof linkNames[url] === 'string' && linkNames[url].trim() ? linkNames[url].trim() : url
    const previous = findHistoryMatch(history, { kind: 'url', url, label: displayName })
    entries.push({
      id: `url:${url}`,
      kind: 'url',
      label: displayName,
      url,
      relPath: null,
      bytes: null,
      size: '（未抓取）',
      fingerprint: null,
      role: /chat\.deepseek\.com\/share\//.test(url) ? 'share' : 'web-page',
      confidence: 'high',
      reasons: ['链接来源：角色由来源类型确定，不参与入库判定'],
      warnings: [],
      status: previous.entry ? 'history' : 'new',
      matchedBy: previous.by,
      times: previous.entry?.times ?? 0,
      renamedFrom: null,
      checked: false,
      selectable: true,
    })
  }

  for (const line of discovery.links.invalid) {
    entries.push({
      id: `invalid:${line}`,
      kind: 'invalid',
      label: line,
      relPath: null,
      bytes: null,
      size: '—',
      fingerprint: null,
      role: 'unknown',
      confidence: 'low',
      reasons: [],
      warnings: ['这一行不是可识别的 http(s) 链接，已忽略'],
      status: 'new',
      matchedBy: null,
      times: 0,
      renamedFrom: null,
      checked: false,
      selectable: false,
    })
  }

  // 被现有条目引用了几篇（用户裁决：与台账次数并列显示）
  const refs = countEntryRefs({ docsDir: context.dirs.docs, files: discovery.corpus.files })
  warnings.push(...(refs.warnings ?? []))
  for (const entry of entries) {
    // 链接/无效行也要有这两个字段（面板统一渲染时不会出现 undefined）
    entry.refEntries = entry.refEntries ?? 0
    entry.refLocators = entry.refLocators ?? 0
    if (entry.kind !== 'file') continue
    const hit = refs.byPath?.get(normKey(entry.path))
    entry.refEntries = hit?.entries ?? 0
    entry.refLocators = hit?.locators ?? 0
  }

  // W-09：勾选状态从盘上回灌（刷新不丢；「提交确认」成功后清空）
  const checkedMap = readJson(paths.checked) ?? {}
  for (const entry of entries) entry.checked = checkedMap[checkedKeyOf(entry)] === true

  // 归组 + 把新发现的**文件与链接**补进映射文件（老的 per-group 子目录也在这条路里被吸收）
  // 链接从这一版起也有组：否则用户在清单里根本看不出它算进哪个组（2026-11-25 反馈）。
  /**
   * 同一条链接可以同时属于多个组（2026-11-28 用户裁决：各组的资料各存各的文件夹）。
   * 所以链接不写单一 `gid`，而是 `gids: []` —— 清单里它会出现在每一个组下面，
   * 但**仍然是一条记录、一个勾选状态**（它是同一个来源，不是两份）。
   */
  const gidsByUrl = new Map()
  for (const [gid, group] of Object.entries(groupMap.groups ?? {})) {
    for (const item of Array.isArray(group?.urls) ? group.urls : []) {
      const key = String(item ?? '').trim()
      if (!key) continue
      const owners = gidsByUrl.get(key) ?? []
      if (!owners.includes(gid)) owners.push(gid)
      gidsByUrl.set(key, owners)
    }
  }
  for (const entry of entries) {
    if (entry.kind === 'file') entry.gid = groupOfFile(context, entry.path, groupMap)
    else if (entry.kind === 'url') {
      const owners = gidsByUrl.get(String(entry.url ?? '').trim()) ?? []
      entry.gids = owners.length > 0 ? owners : [context.groupId]
      entry.gid = entry.gids[0]
    } else entry.gid = context.groupId
  }
  for (const entry of entries) {
    if (entry.kind !== 'file' && entry.kind !== 'url') continue
    const bucket = groupMap.groups[entry.gid] ?? { name: groupNameOf(groups, entry.gid), files: [], urls: [] }
    bucket.name = bucket.name || groupNameOf(groups, entry.gid)
    if (entry.kind === 'file') {
      const list = Array.isArray(bucket.files) ? bucket.files : []
      if (!list.some((f) => absKeyOf(context.cwd, f) === normKey(entry.path))) list.push(relOf(context.cwd, entry.path))
      bucket.files = list
    } else {
      const urls = Array.isArray(bucket.urls) ? bucket.urls : []
      const url = String(entry.url ?? '').trim()
      if (url && !urls.includes(url)) urls.push(url)
      bucket.urls = urls
    }
    groupMap.groups[entry.gid] = bucket
  }
  saveGroupMap(paths.groupMap, groupMap)

  const previousInventory = readJson(paths.inventory)
  const previousExtraGids = Array.isArray(previousInventory?.extraGids) ? previousInventory.extraGids : []
  const sections = buildGroupSections(entries, groups, context.groupId, previousExtraGids)
  for (const section of sections) {
    section.count = section.entries.length
    section.newCount = section.entries.filter((e) => e.status === 'new').length
    section.historyCount = section.entries.filter((e) => e.status === 'history').length
  }

  const inventory = {
    version: 1,
    generatedAt: new Date().toISOString(),
    cwd: context.cwd,
    corpusDir: relativeToWorkspace(context.paths, discovery.corpus.dir),
    linksFile: relativeToWorkspace(context.paths, discovery.links.file),
    counts: {
      files: discovery.corpus.files.length,
      urls: discovery.links.urls.length,
      invalid: discovery.links.invalid.length,
      fresh: entries.filter((e) => e.status === 'new').length,
      historical: entries.filter((e) => e.status === 'history').length,
    },
    skipped: discovery.corpus.skipped.map((f) => relOf(context.cwd, f)),
    groups: sections,
    entries,
    /** 建过但还空着的组：下次生成清单仍要列出来（否则用户建的组会凭空消失） */
    extraGids: previousExtraGids.filter((gid) => groups.some((g) => g.gid === gid)),
  }
  writeJson(paths.inventory, inventory)

  // 区域2 要的四组数：组 / 时段 / 价格 / 体量 · 文件状态。
  // 全部在「生成清单」这一步算好（用户要求：点生成清单就自动出数，不再单独点估算）。
  const settings = loadPanelSettings(context.paths).settings
  const windows = effectiveWindows(settings)
  // 整份清单（跨组）才是"待处理语料"：提交确认时可以一次勾多个组。
  const counted = entries.filter((e) => e.kind !== 'invalid')
  const allFiles = counted.filter((e) => e.kind === 'file').map((e) => e.path)
  const allUrls = counted.filter((e) => e.kind === 'url').map((e) => e.url)
  const estimate = estimateSources({ files: allFiles, urls: allUrls })
  const offpeak = statusForPanel({ peakWindows: windows.peakWindows, holidays: windows.holidays })
  const byGroup = sections.map((section) => ({
    gid: section.gid,
    name: section.name,
    total: section.entries.filter((e) => e.kind !== 'invalid').length,
    fresh: section.entries.filter((e) => e.kind !== 'invalid' && e.status === 'new').length,
    historical: section.entries.filter((e) => e.kind !== 'invalid' && e.status === 'history').length,
    bytes: section.entries.filter((e) => e.kind === 'file').reduce((n, e) => n + (e.bytes ?? 0), 0),
  }))
  const fileStatus = {
    total: counted.length,
    fresh: counted.filter((e) => e.status === 'new').length,
    historical: counted.filter((e) => e.status === 'history').length,
    files: allFiles.length,
    urls: allUrls.length,
    /** 当前组的条目数（面板拿它和总数并列显示） */
    currentGroupTotal: counted.filter((e) => e.gid === context.groupId).length,
    byGroup,
  }

  return {
    ok: true,
    estimate: { ...estimate, scope: 'all-groups' },
    offpeak,
    fileStatus,
    /**
     * 回**全量**设置（2026-11-27 修）。
     *
     * 以前这里只挑 `{ warnings, logs, autoOpen }` 三个键，而客户端的 `mergeResult()` 是
     * **按顶层键整键替换**（缺失键才继承旧值）：于是「生成清单」这一回包会把面板上已经
     * 生效的提示词 / 引用开关 / 高级功能全冲回默认，并与首屏 status 抢着写同一份 settings。
     * 这个函数上面已经 `loadPanelSettings()` 读过一次，直接复用那一份即可，不再二次读盘。
     */
    settings,
    // 面板按 2.0 的 `p.inventory.entries` 读（read 点不需要再改），
    // `groups` 是这一轮新加的「按组分节 + 可折叠」数据。
    inventory,
    inventoryPath: relativeToWorkspace(context.paths, paths.inventory),
    warnings,
    next:
      entries.length === 0
        ? `还没有可采集的来源：把资料放进「${relativeToWorkspace(context.paths, discovery.corpus.dir)}」，链接写进「${relativeToWorkspace(context.paths, discovery.links.file)}」。`
        : '逐条勾选要处理的来源，然后点同一个按钮「提交确认」。',
  }
}

function groupNameOf(groups, gid) {
  return groups.find((g) => g.gid === gid)?.name ?? (gid === '00' ? '未分组' : gid)
}

/** 分组分节：**有文件的组 + 当前组**（当前组即使空也列出来，否则用户以为界面坏了）。 */
function buildGroupSections(entries, groups, currentGid, extraGids = []) {
  const byGid = new Map()
  for (const entry of entries) {
    // 链接可以同时挂在多个组（entry.gids）；文件与其它条目仍是单一 gid
    const owners = Array.isArray(entry.gids) && entry.gids.length > 0 ? entry.gids : [entry.gid]
    for (const gid of owners) {
      if (!byGid.has(gid)) byGid.set(gid, [])
      byGid.get(gid).push(entry)
    }
  }
  // extraGids：新建但还空着的组 —— 不列出来就没有拖拽落点（用户 2026-11-29）
  const gids = [...new Set([currentGid, ...extraGids, ...byGid.keys()])]
  const ordered = gids.sort((a, b) => (a === currentGid ? -1 : b === currentGid ? 1 : String(a).localeCompare(String(b))))
  return ordered.map((gid) => ({
    gid,
    name: groupNameOf(groups, gid),
    dir: groups.find((g) => g.gid === gid)?.dir ?? '',
    entries: byGid.get(gid) ?? [],
  }))
}

/* ------------------------------ 提交确认 ------------------------------ */

/**
 * 逐条勾选 → 写四份东西：
 *   `来源清单.json`（判层唯一依据，`shortdoc.buildRoleResolver` 读它）
 *   `引用历史.json`（累计次数与首次/最近引用时间）
 *   `来源核对表.md`（人可读、可手改）
 *   `来源分组.json`（组 ↔ 文件，供待执行文件用）
 *
 * **2026-12-02 语义修正（P1）**：这份清单是「**已确认来源的登记簿**」，不是「本轮任务的来源」。
 * 旧实现按"本次勾选 = 全部"覆盖写，增量运行时用户只勾新增 → 39 条历史来源被抹掉 →
 * 168 处 V9 → 导出被拒（见 交接-世界书插件2.3.md §10.3）。现在：
 *   · 默认**并集**：本次勾选 upsert 进旧清单，旧条目原样保留；
 *   · `replace: true` 才是整体替换（"我确实要撤销全部历史"）；
 *   · `revoke: [id]` 显式撤销 —— 有它才能让"取消勾选"不是空操作。
 */
export function confirmSelection(context, { selected = null, roles = {}, entries: incoming = null, replace = false, revoke = [] } = {}) {
  const paths = pipelinePaths(context.paths)
  const inventory = readJson(paths.inventory)
  if (!inventory || !Array.isArray(inventory.entries)) {
    throw wbError(CODES.INVALID_CONTENT, '还没有清单，先点「生成清单」。', {
      hint: '清单在 工作区/工作日志/清单.json；没有它就没得确认。',
    })
  }

  const wanted = Array.isArray(selected) ? new Set(selected) : null
  const useIncoming = Array.isArray(incoming) ? incoming : null
  const chosen = (useIncoming ?? inventory.entries).filter((entry) => {
    if (entry.selectable === false) return false
    if (wanted) return wanted.has(entry.id)
    // 面板没传 selected 时，看清单里自己记的勾选状态
    const fromInventory = inventory.entries.find((e) => e.id === entry.id)
    return entry.checked === true || fromInventory?.checked === true
  })

  const revokeIds = new Set((Array.isArray(revoke) ? revoke : []).map(String))
  if (chosen.length === 0 && revokeIds.size === 0) {
    throw wbError(CODES.INVALID_CONTENT, '一条都没勾选，没什么可确认的。', {
      hint: '在清单里勾上要处理的来源（至少一条）再点「提交确认」。',
    })
  }

  const selectedSources = sourcesFromEntries(chosen, { roles, groupId: context.groupId })
  // §7.2：角色兜底要能被说出口（unknown / share 兜底成 user-material = 权威层）。
  const coercedRoles = coercedRoleEntries(chosen, roles)

  // 撤销集：id → 身份键（只认本轮清单里出现过的 id；面板只会发它显示过的行）
  const revokedKeys = new Set(
    (useIncoming ?? inventory.entries)
      .filter((entry) => revokeIds.has(String(entry.id)))
      .map((entry) => sourceKeyOf(context.cwd, entry))
      .filter(Boolean),
  )

  // 并集：旧的铺底 → 本次覆盖（角色/分组可更新）→ 撤销的剔掉
  const previousManifest = replace === true ? null : readJson(paths.manifest)
  const previousSources = Array.isArray(previousManifest?.sources) ? previousManifest.sources : []
  const previousKeys = new Set(previousSources.map((source) => sourceKeyOf(context.cwd, source)).filter(Boolean))
  const byKey = new Map()
  for (const source of previousSources) {
    const key = sourceKeyOf(context.cwd, source)
    if (!key || revokedKeys.has(key)) continue
    byKey.set(key, source)
  }
  for (const source of selectedSources) {
    const key = sourceKeyOf(context.cwd, source)
    if (!key) continue
    byKey.set(key, source)
  }
  const sources = [...byKey.values()]
  if (sources.length === 0) {
    throw wbError(CODES.INVALID_CONTENT, '确认之后一条来源都不剩了。', {
      hint: '要清空来源清单请用 replace:true；只想撤掉某几条请用 revoke 并保留其余勾选。',
    })
  }
  const added = sources.filter((source) => !previousKeys.has(sourceKeyOf(context.cwd, source))).length
  const removed = previousSources.filter((source) => !byKey.has(sourceKeyOf(context.cwd, source))).length

  const manifest = { version: 1, generatedAt: new Date().toISOString(), cwd: context.cwd, sources }
  writeJson(paths.manifest, manifest)
  // 确认过的清单不再"待确认"：面板据此把下拉按钮置灰（清单本身留在盘上做审计）
  writeJson(paths.inventory, { ...inventory, confirmedAt: manifest.generatedAt })

  // 台账：classifySelection 要的是"带勾选的 inventory"，这里造一份最小的
  const history = loadHistory(paths.history)
  // 回执与核对表看的是"本轮勾选了什么"（历史/新增按台账判）
  const classified = classifySelection({ entries: chosen.map((e) => ({ ...e, checked: true })) }, history)
  // 但**写台账只认这次真正新进清单的**：并集之后重复确认不该把 times 一路推高
  const ledgerClassified = classifySelection(
    { entries: chosen.filter((e) => !previousKeys.has(sourceKeyOf(context.cwd, e))).map((e) => ({ ...e, checked: true })) },
    history,
  )
  const merged = mergeIntoHistory(history, ledgerClassified)
  saveHistory(paths.history, merged)
  writeText(paths.historyMd, renderHistoryMarkdown({ classified, history: merged, title: '世界书助手' }))

  /**
   * 分组映射：**在旧映射上 sync**，不是"用本次重建"。
   * 只记录本次确认的文件曾让 39 条历史文件从映射里消失（同一个"本次=全部"的误判），
   * 而完全重建又会把 `regroup` 建出来的空组抹掉 —— 所以保留所有已有组，只重填内容。
   */
  const groupMap = loadGroupMap(paths.groupMap)
  const nextGroups = {}
  for (const [gid, group] of Object.entries(groupMap.groups ?? {})) {
    nextGroups[gid] = { name: group?.name ?? groupNameOf(groupOptions(context.db), gid), files: [], urls: [] }
  }
  for (const source of sources) {
    const gid = source.group ?? context.groupId
    nextGroups[gid] = nextGroups[gid] ?? { name: groupNameOf(groupOptions(context.db), gid), files: [], urls: [] }
    nextGroups[gid].name = nextGroups[gid].name || groupNameOf(groupOptions(context.db), gid)
    if (source.kind === 'file') nextGroups[gid].files.push(source.path)
    else if (source.kind === 'url') {
      const url = String(source.url ?? source.path ?? '').trim()
      if (url) nextGroups[gid].urls.push(url)
    }
  }
  saveGroupMap(paths.groupMap, { ...groupMap, groups: nextGroups })

  writeText(
    paths.checklist,
    renderChecklist(manifest, context, {
      coercedKeys: new Set(
        coercedRoles
          .map((item) => {
            const entry = chosen.find((e) => e.id === item.id)
            return entry ? sourceKeyOf(context.cwd, entry) : ''
          })
          .filter(Boolean),
      ),
    }),
  )
  /**
   * W-09 反转（2026-12-02）：确认成功后**不再清空**勾选快照，而是写回"已确认集合"。
   * 旧行为让下一次扫描把 39 项历史全显示成未勾 —— 用户于是只勾新增，正好踩中 P1。
   * 现在"勾 = 已确认"：下次扫描历史项仍是勾着的，观感与登记簿语义一致。
   */
  const checkedMap = {}
  for (const source of sources) {
    const key = checkedKeyOf(source)
    if (key) checkedMap[key] = true
  }
  writeJson(paths.checked, checkedMap)

  return {
    ok: true,
    confirmed: chosen.length,
    total: sources.length,
    added,
    removed,
    counts: classified.counts,
    fresh: classified.fresh.map((i) => i.label),
    historical: classified.historical.map((i) => i.label),
    renamed: classified.renamed,
    /** 角色被兜底成 user-material 的来源（§7.2：让"角色未定"可见，不阻塞） */
    coercedRoles,
    confirmedGroups: Object.entries(nextGroups).map(([gid, g]) => ({ gid, name: g.name, files: g.files.length })),
    manifestPath: relativeToWorkspace(context.paths, paths.manifest),
    historyPath: relativeToWorkspace(context.paths, paths.history),
    groupMapPath: relativeToWorkspace(context.paths, paths.groupMap),
    next: '在右侧选一种运行方案（轻量 / 全量 / 增量），生成指令后交给 agent。',
  }
}

/* ------------------------------ 初次安装引导 ------------------------------ */

/**
 * 新手引导的"看过没有"（2026-11-29）。
 *
 * 落在 **profile 级**（`dataDir/onboarding.json`）而不是工作区：引导讲的是"这个插件怎么用"，
 * 换个工作区不该再讲一遍；同一台机器上换人/换浏览器则由客户端 localStorage 兜底。
 */
export const ONBOARDING_FILE = 'onboarding.json'

function onboardingFile(context) {
  const dataDir = context.config?.dataDir
  return dataDir ? path.join(path.resolve(dataDir), ONBOARDING_FILE) : path.join(context.paths.logs, ONBOARDING_FILE)
}

export function readOnboarding(context) {
  try {
    const parsed = JSON.parse(fs.readFileSync(onboardingFile(context), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : { seen: false }
  } catch {
    return { seen: false }
  }
}

/** 标记已看过（`seen:false` 可以把引导放回来，便于重看/测试）。 */
export function saveOnboarding(context, { seen = true } = {}) {
  const file = onboardingFile(context)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const next = { version: 1, seen: Boolean(seen), at: new Date().toISOString() }
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  return { ...next, file: relativeToWorkspace(context.paths, file) }
}

/* ------------------------------ 清单内重组 ------------------------------ */

/**
 * 清单内重组（2026-11-29）：在「待确认清单」里建组 + 把来源挪进组。
 *
 * 只动三份**工作日志**，不动仓库里的文件：
 *   `清单.json`（待确认清单里每条的 gid）
 *   `来源清单.json`（已确认来源的 group —— 判层 / 任务书都按它）
 *   `来源分组.json`（组 ↔ 文件，任务书按它分节）
 *
 * 为什么允许在"待确认"阶段就改：语料一多，用户在生成清单之前根本记不住哪份该进哪个组；
 * 等到「提交确认」再排序已经太晚（确认完清单就锁了）。建一个空组、再把条目拖进去，
 * 是这一步最自然的动作。
 */
export function regroupSources(context, { createGroup: createName = null, moves = [] } = {}) {
  const paths = pipelinePaths(context.paths)
  const inventory = readJson(paths.inventory)
  if (!inventory || !Array.isArray(inventory.entries)) {
    throw wbError(CODES.INVALID_CONTENT, '还没有待确认清单，先点「生成清单」。', {
      hint: '清单在 工作区/工作日志/清单.json；没有它就没有可重组的条目。',
    })
  }

  const created = []
  if (createName !== null && createName !== undefined && String(createName).trim() !== '') {
    const row = createGroup({ db: context.db, name: String(createName).trim() })
    created.push({ gid: row.gid, name: row.name, dir: row.dir })
  }

  const wanted = new Map()
  for (const move of Array.isArray(moves) ? moves : []) {
    if (!move || move.id === undefined || move.id === null) continue
    const gid = String(move.gid ?? '').trim()
    if (!gid) continue
    wanted.set(String(move.id), gid)
  }

  let moved = 0
  const entries = inventory.entries.map((entry) => {
    const gid = wanted.get(String(entry.id))
    if (!gid || gid === entry.gid) return entry
    moved += 1
    // 链接可以同时挂多个组（entry.gids）；被拖进某个组时按"单一归属"处理，避免两份账
    return { ...entry, gid, ...(Array.isArray(entry.gids) ? { gids: [gid] } : {}) }
  })

  const groups = groupOptions(context.db)
  const known = new Set(groups.map((g) => g.gid))
  const extraGids = [
    ...new Set([...(Array.isArray(inventory.extraGids) ? inventory.extraGids : []), ...created.map((c) => c.gid)]),
  ].filter((gid) => known.has(gid))

  const sections = buildGroupSections(entries, groups, context.groupId, extraGids)
  for (const section of sections) {
    section.count = section.entries.length
    section.newCount = section.entries.filter((e) => e.status === 'new').length
    section.historyCount = section.entries.filter((e) => e.status === 'history').length
  }

  const nextInventory = {
    ...inventory,
    entries,
    groups: sections,
    extraGids,
    regroupedAt: new Date().toISOString(),
  }
  writeJson(paths.inventory, nextInventory)

  // 已确认过的来源清单：把 group 同步过去（判层与任务书都读这一份）
  const manifest = readJson(paths.manifest)
  if (manifest && Array.isArray(manifest.sources) && manifest.sources.length > 0) {
    const gidByKey = new Map()
    for (const entry of inventory.entries) {
      const gid = wanted.get(String(entry.id))
      if (!gid) continue
      const relPath = String(entry.relPath ?? entry.path ?? '').replace(/[\\/]+/g, '/')
      const url = String(entry.url ?? '').trim()
      if (entry.kind === 'url' && url) gidByKey.set(`url:${url}`, gid)
      else if (relPath) gidByKey.set(`file:${relPath}`, gid)
    }
    const nextSources = manifest.sources.map((source) => {
      const gid =
        gidByKey.get(`file:${String(source.path ?? '').replace(/[\\/]+/g, '/')}`) ??
        gidByKey.get(`url:${String(source.url ?? '').trim()}`)
      return gid ? { ...source, group: gid } : source
    })
    writeJson(paths.manifest, { ...manifest, sources: nextSources })
    // 分组映射跟着重建：只记录这次清单里还有的来源
    const groupMap = loadGroupMap(paths.groupMap)
    const nextGroups = {}
    for (const source of nextSources) {
      const gid = source.group ?? context.groupId
      if (source.kind !== 'file' && source.kind !== 'url') continue
      nextGroups[gid] = nextGroups[gid] ?? { name: groupNameOf(groups, gid), files: [], urls: [] }
      if (source.kind === 'file') nextGroups[gid].files.push(source.path)
      else {
        nextGroups[gid].urls = nextGroups[gid].urls ?? []
        const url = String(source.url ?? source.path ?? '').trim()
        if (url) nextGroups[gid].urls.push(url)
      }
    }
    saveGroupMap(paths.groupMap, { ...groupMap, groups: nextGroups })
  }

  return {
    ok: true,
    created,
    moved,
    groups: groups.map((g) => ({ gid: g.gid, name: g.name, dir: g.dir })),
    inventory: nextInventory,
    inventoryPath: relativeToWorkspace(context.paths, paths.inventory),
    next: created.length
      ? `已建组 ${created.map((c) => `${c.gid} · ${c.name}`).join('、')}；把条目拖到这个组上，或勾选后点组头的「全选」。`
      : moved
        ? '已按拖拽结果重新分组；确认无误就点「提交确认」。'
        : '没有变化。',
  }
}

function renderChecklist(manifest, context, { coercedKeys = new Set() } = {}) {
  const lines = [
    '# 来源核对表',
    '',
    `生成时间：${manifest.generatedAt}`,
    `共确认 ${manifest.sources.length} 项来源。**role 决定「用户原文」能不能用它**：`,
    '`user-material` / `conversation` 属用户侧，`assistant-output` / `assistant-restate` / `assistant-reasoning` 属 AI 侧，`exclude` 直接排除。',
    '',
    '| # | 来源 | 组 | role | 指纹 |',
    '|---|---|---|---|---|',
  ]
  manifest.sources.forEach((source, i) => {
    // ⚠ = 角色是兜底出来的（unknown / share / web-page → user-material）：不是人定的，别当既成事实
    const mark = coercedKeys.has(sourceKeyOf(context.cwd, source)) ? ' ⚠' : ''
    lines.push(`| ${i + 1} | ${escapeCell(source.path)} | ${source.group ?? context.groupId} | ${source.role}${mark} | ${source.fingerprint ? '有' : '—'} |`)
  })
  if (coercedKeys.size > 0) {
    lines.push(
      '',
      `> ⚠ ${coercedKeys.size} 项来源的 role 不是人定的（原值 unknown / share / web-page），已按 \`user-material\` 记账。`,
      '> 这意味着它们的引用会被判成「用户原文」层 —— 若其中有 AI 转述，请手动把 role 改成 `assistant-restate` / `assistant-output`。',
    )
  }
  lines.push('', '> 想改角色就直接改这张表的 `role` 列，然后让 agent 按它写条目；', '> 面板下次「提交确认」会以勾选时选的角色为准覆盖本表。', '')
  return lines.join('\n')
}

/* --------------------------- 三种运行模式 --------------------------- */

export const RUN_MODES = Object.freeze(['light', 'full', 'incremental'])

export const MODE_LABEL = Object.freeze({
  light: '轻量运行',
  full: '全量运行',
  incremental: '增量运行',
})

/**
 * 生成待执行文件 + 可复制指令（用户裁决的三种模式）。
 *
 * 面板**唤不醒 agent**（2.0/2.1 一致），所以这里的产出是：一份写进工作区的任务书 + 一段指令。
 *
 * - 轻量：不生成来源归纳（不溯源分层），不承诺可靠性 —— 最省 token
 * - 全量：按设计意图走完全部步骤（含已开启的高级功能：图谱 / 演变时间线）
 * - 增量：只更新受影响条目；**本地没有对应产物时自动按全量执行**（当场判定并在回执里写明）
 */
/**
 * 面板设置**以浏览器为准**（2026-11-26 用户裁决）：面板把 localStorage 里那份随请求带上来，
 * 这里把它叠加在服务端默认值之上。只认字面量类型，坏数据一律忽略（不让面板把它搞崩）。
 */
export function applySettingsOverride(base, override) {
  if (!override || typeof override !== 'object') return base
  const out = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (typeof value === 'boolean' || typeof value === 'string' || Array.isArray(value)) out[key] = value
  }
  return out
}

export function buildTask(context, { mode = 'full', group = null, settingsOverride = null } = {}) {
  const normalized = String(mode ?? 'full')
  if (!RUN_MODES.includes(normalized)) {
    throw wbError(CODES.INVALID_CONTENT, `mode 只能是 light / full / incremental，收到：${normalized}`, {
      hint: '轻量=light，全量=full，增量=incremental。',
    })
  }
  const paths = pipelinePaths(context.paths)
  const panelSettings = applySettingsOverride(loadPanelSettings(context.paths).settings, settingsOverride)
  const manifest = readJson(paths.manifest)
  if (!manifest || !Array.isArray(manifest.sources) || manifest.sources.length === 0) {
    throw wbError(CODES.INVALID_CONTENT, '还没有确认过的来源清单，先点「生成清单 → 提交确认」。', {
      hint: '任务书要按「已确认来源」写；没有来源清单时生成等于让 agent 凭空发挥。',
    })
  }

  /**
   * **目标组**（用户 2026-11-25 第 4 条）：
   *   如果确认的来源都属于某一个组，就按那个组出任务书 —— 并且把**会话绑到该组**，
   *   这样 agent 后续 wb_write 写出来的条目才会落进 `设定条目/<组目录>/`、成品落进 `成品/<组目录>/`。
   *   否则（跨组或多组）退回显式传入的 group，再退回当前组。
   */
  const groupIds = [...new Set((manifest.sources ?? []).map((s) => s.group).filter(Boolean))]
  const requested = typeof group === 'string' && group ? group : null
  const targetGid = requested ?? (groupIds.length === 1 ? groupIds[0] : context.groupId)
  if (requested && groupIds.length > 0 && !groupIds.includes(requested)) {
    throw wbError(CODES.INVALID_CONTENT, `组 ${requested} 里没有已确认的来源，没法出任务书。`, {
      hint: `已确认的来源属于：${groupIds.join('、')}。先在 ① 里切到那个组，或重新勾选。`,
    })
  }
  const targetGroup = groupOptions(context.db).find((g) => g.gid === targetGid) ?? context.group
  const targetDirs = groupDirsOf(context.paths, targetGroup)
  // 绑组：产物落点由组决定（D-25 面板是唯一写绑定表的地方）
  if (context.sessionId && context.sessionId !== null && targetGid !== context.groupId) {
    bindSession(context.config.dataDir, context.sessionId, targetGid)
  }
  const entries = countEntries(context.db, targetGid)
  const hasProducts = fs.existsSync(path.join(targetDirs.results, '世界书.html'))
  const degraded = normalized === 'incremental' && (entries === 0 || !hasProducts)
  const effectiveMode = degraded ? 'full' : normalized
  const groupMap = loadGroupMap(paths.groupMap)

  const groupSources = (manifest.sources ?? []).filter((s) => !s.group || s.group === targetGid)
  const scopedManifest = { ...manifest, sources: groupSources }
  const instruction = renderInstruction({
    context,
    mode: effectiveMode,
    manifest: scopedManifest,
    groupMap,
    entries,
    hasProducts,
    degraded,
    group: targetGroup,
    dirs: targetDirs,
    settings: panelSettings,
  })
  // W-10：草稿台账最小版 —— 有草稿就把「总量 / 分批建议 / 超 50KB 的」写进任务书
  const drafts = scanDrafts(context)
  const draftLine = draftAdviceLine(drafts)
  const taskBook = draftLine ? `${instruction}\n\n## 草稿与分批\n${draftLine}\n` : instruction
  writeText(paths.task, taskBook)
  const taskRel = relativeToWorkspace(context.paths, paths.task)

  return {
    ok: true,
    mode: normalized,
    effectiveMode,
    degraded,
    group: { gid: targetGid, name: targetGroup?.name ?? '' },
    dirs: {
      docs: relativeToWorkspace(context.paths, targetDirs.docs),
      results: relativeToWorkspace(context.paths, targetDirs.results),
    },
    modeLabel: MODE_LABEL[normalized],
    effectiveLabel: MODE_LABEL[effectiveMode],
    taskPath: taskRel,
    /**
     * 给用户复制的**那一小段**：只说"读哪份任务书、按它做"。
     *
     * 为什么不再整份回传：任务书里有 39 项来源清单、口径、诚实纪律、执行步骤——那是给
     * agent 读的文件，不是给人复制的对话框文本。全塞进 instruction 的结果是用户每次都要
     * 复制几百行，而且一旦断章取义就只剩半套规则。
     */
    instruction: clipboardInstruction({ taskRel, label: MODE_LABEL[effectiveMode] }),
    taskChars: taskBook.length,
    drafts: {
      total: drafts.total,
      totalTokens: drafts.totalTokens,
      advice: drafts.advice,
      adviceLabel: drafts.adviceLabel,
      oversized: drafts.oversized,
      entities: drafts.entities,
    },
    counts: { sources: groupSources.length, entries, hasProducts },
    taskGroups: Object.entries(groupMap.groups ?? {}).map(([gid, g]) => ({ gid, name: g.name ?? '', files: g.files?.length ?? 0 })),
  }
}

/**
 * 用户复制到对话里的指令（保持清爽）。
 * 只做三件事：指路、压一句纪律、给一条退路。所有细节都在任务书文件里。
 */
export function clipboardInstruction({ taskRel = '', label = '' } = {}) {
  const path = String(taskRel || '').trim()
  const mode = String(label || '').trim()
  const head = path ? `按 \`${path}\` 执行${mode ? `（${mode}）` : ''}。` : '按工作区里的任务书执行。'
  return [head, '先读任务书：来源清单、本次口径、诚实纪律都在里面。处理不了就停下说明原因，不要改写用户原文。'].join('\n')
}

/** 顶层条目数。库可能没打开（面板首次进入），所以这里容错回 0 —— 计数口径本身在 dao。 */
function countEntries(db, gid) {
  if (!db) return 0
  try {
    return dao.countTopEntries(db, { groupId: gid })
  } catch {
    return 0
  }
}

function renderInstruction({ context, mode, manifest, groupMap, entries, hasProducts, degraded, group = null, dirs = null, settings = {} }) {
  const groupLines = Object.entries(groupMap.groups ?? {}).map(
    ([gid, group]) => `- 组 ${gid}（${group.name ?? ''}）：${(group.files ?? []).length} 份来源`,
  )
  /**
   * 「全量」第 5 步只写**真正开着**的高级能力（2026-11-26）。
   * 以前这里是一句无条件的"高级功能开着的话…"，于是关了图谱/演变史，任务书里照样出现
   * wb_graph —— 面板上关了、agent 照做，口径自相矛盾。
   */
  const advancedSteps = []
  // 工具在 2.1 拆成了两件：建边归 `wb_graph_link`，出图归 `wb_export_graph`。
  // 任务书是给 agent 照着敲的，写旧名 `wb_graph{...}` 等于让它先撞一次 INVALID_CONTENT。
  if (settings.graph === true) advancedSteps.push('建关系并出图谱（`wb_graph_link{action:"link"}` → `wb_export_graph{action:"export"}`）')
  if (settings.evolution === true) advancedSteps.push('出演变时间线（`wb_lineage{sid}`）')
  if (settings.strictValidate === true) advancedSteps.push('严格校验并按工单修到 0 错（`wb_validate{scope:"chapter"}`）')
  const doneLine = advancedSteps.length
    ? `5. 本次开启的高级能力：${advancedSteps.join('；')}。`
    : '5. 本次没有开启任何高级功能（图谱 / 演变史 / 精确校验都关着），做完第 4 步就结束。'

  const head = [
    `# 世界书任务书 · ${MODE_LABEL[mode]}`,
    '',
    `生成时间：${new Date().toISOString()}`,
    `工作区：${context.cwd}`,
    `已确认来源：${manifest.sources.length} 项（清单：工作区/工作日志/来源清单.json）`,
    `现有条目：${entries} 篇`,
    group ? `目标组：${group.gid} · ${group.name ?? ''}` : '',
    dirs ? `条目写入：${relativeToWorkspace(context.paths, dirs.docs)}/` : '',
    dirs ? `成品输出：${relativeToWorkspace(context.paths, dirs.results)}/` : '',
    degraded ? '⚠ 本地没有可增量的产物（条目为 0 或成品不存在）→ **本次按全量执行**。' : '',
    '',
    '## 分组',
    ...(groupLines.length ? groupLines : ['- （无）']),
    '',
    '## 来源清单',
    ...manifest.sources.map((s) => `- [${s.role}] ${s.path}${s.group ? `（组 ${s.group}）` : ''}`),
    '',
    '## 本次口径（用户在面板设置里选的）',
    ...settingsContract(settings).map((line) => `- ${line}`),
    '',
    '## 诚实与工具纪律（插件侧的硬约束，不需要用户记住）',
    ...honestyContract().map((line) => `- ${line}`),
    '',
    '## 用户对这本书的要求（提示词）',
    composePrompt({ prompt: settings.prompt, promptTags: settings.promptTags }).text
      .split('\n')
      .filter(Boolean)
      .map((line) => `- ${line}`)
      .join('\n'),
    '',
    '## 怎么做',
  ].filter(Boolean)

  if (mode === 'light') {
    head.push(
      '1. 只读上面这份清单里的来源，按最快路径直接写条目：`wb_write{action:"create", target:{category,name}, markdown, reason}`。',
      '2. **不做来源归纳**：不用管「用户原文」的溯源分层，`AI 补充` 可省略；不跑校验、不导出。',
      '3. 目标是"先有东西可看"。**这一档不提供可靠性保证** —— 想要可交付的成品，改用全量运行。',
    )
  } else if (mode === 'full') {
    head.push(
      '1. 先看全景：`wb_search{mode:"index"}`；已有条目用 `wb_read{detail:"full", sid}` 拿 `rev`。',
      '2. 逐条写：新条目 `wb_write{action:"create"}`；改既有条目必须带 `baseRev`；每条都要写人话 `reason`。',
      '3. 写到 0 错：`wb_validate{scope:"chapter", strictness:"strict"}`，按 `workOrder` 逐条修。',
      '4. 出成品：`wb_export_book{format:"html", outDir:"大肥鱼工作室/成品"}`（导图 / 图谱 / 时间线要不要出，看上面「本次口径」）。',
      doneLine,
    )
  } else {
    head.push(
      '1. 先比对：把上面清单里标「新增」的来源，与现有条目一一对照，找出**没被任何条目覆盖**的部分。',
      '2. 只改受影响的条目：`wb_write{action:"update", baseRev, markdown, reason:"增量：<哪个来源的哪一段>"}`；',
      '3. 不要重写已经写好的条目正文，除非来源变了（来源没变就跳过）。',
      '4. 收尾同全量：`wb_validate` → `wb_export_book`（导图 / 图谱要不要出，看「本次口径」）。',
      '',
      '> 增量只改**当前组**的世界书与设定文件；不要动别的组。',
    )
  }

  head.push(
    '',
    '## 边界',
    '- 不要用写文件的方式绕过工具改 `设定条目/`（会缺台账）。',
    '- 不要读成品 HTML/JSON（十万级 token，读了等于抄自己）。',
    // `wb_write` 明确拒绝 move（它只写内容）：改名/换分类/合并归 `wb_move`。
    // 任务书里指错工具，agent 会先吃一个 INVALID_CONTENT 再自己猜。
    '- 改名/换分类用 `wb_move{action:"move"}`，不要 create 重写一遍。',
    '',
  )
  return head.join('\n')
}

/** 面板区域 2 的「信息栏」：一次给全，省得面板连打几个请求。 */
export function pipelineStatus(context) {
  const paths = pipelinePaths(context.paths)
  const manifest = readJson(paths.manifest)
  const inventory = readJson(paths.inventory)
  const history = loadHistory(paths.history)
  const entries = countEntries(context.db, context.groupId)
  const hasProducts = fs.existsSync(path.join(context.dirs.results, '世界书.html'))
  const confirmed = Array.isArray(manifest?.sources) ? manifest.sources.length : 0
  const fresh = Array.isArray(inventory?.entries)
    ? inventory.entries.filter((e) => e.kind !== 'invalid' && e.status === 'new').length
    : 0
  const historical = Array.isArray(inventory?.entries)
    ? inventory.entries.filter((e) => e.kind !== 'invalid' && e.status === 'history').length
    : 0
  const settings = loadPanelSettings(context.paths).settings
  const windows = effectiveWindows(settings)
  return {
    ok: true,
    group: { gid: context.groupId, name: context.group?.name ?? '' },
    offpeak: statusForPanel({ peakWindows: windows.peakWindows, holidays: windows.holidays }),
    settings,
    promptLibrary: promptLibrary(),
    entries,
    hasProducts,
    confirmed,
    fresh,
    historical,
    ledger: (history.entries ?? []).length,
    hasInventory: Boolean(inventory) && !inventory?.confirmedAt,
    /** 新手引导：profile 级标记；面板据此在首次安装时弹出引导页 */
    onboarding: { seen: Boolean(readOnboarding(context).seen) },
    inventory: inventory ?? null,
    hasManifest: confirmed > 0,
    inventoryAt: inventory?.generatedAt ?? null,
    manifestAt: manifest?.generatedAt ?? null,
    mapGroups: Object.entries(loadGroupMap(paths.groupMap).groups ?? {}).map(([gid, g]) => ({
      gid,
      name: g.name ?? '',
      files: g.files?.length ?? 0,
    })),
    paths: {
      inventory: relativeToWorkspace(context.paths, paths.inventory),
      manifest: relativeToWorkspace(context.paths, paths.manifest),
      history: relativeToWorkspace(context.paths, paths.history),
      task: relativeToWorkspace(context.paths, paths.task),
    },
  }
}

export { normKey, relOf }

/* --------------------------- 导入（拖文件 / 填链接） --------------------------- */

const MAX_IMPORT_BYTES = 12 * 1024 * 1024

/** 收一个用户给的文件名：只留安全字符，保留扩展名，超长截断。 */
export function safeImportName(raw, fallback = '语料.txt') {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[\u0000-\u001f:<>"|?*]/g, '')
    .replace(/\uFF5C/g, '')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .trim()
  const name = cleaned || fallback
  if (name.length <= 120) return name
  const ext = path.extname(name).slice(0, 16)
  return name.slice(0, Math.max(1, 120 - ext.length)) + ext
}

/** 同名不覆盖：`稿子.txt` → `稿子-2.txt`。 */
function uniqueName(dir, name) {
  const ext = path.extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  let candidate = name
  let n = 2
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${stem}-${n}${ext}`
    n += 1
    if (n > 999) throw wbError(CODES.INVALID_NAME, `同名文件太多：${name}`)
  }
  return candidate
}

/**
 * 面板的「智能导入」：把用户拖进来的语料与链接落到工作区。
 *
 * 用户裁决（2026-11-25）：语料**扁平**放 `大肥鱼仓库/投递/`，分组只体现在
 * `工作日志/来源分组.json` 里 —— 所以这里不做"按组分子目录"。
 *
 * @param {{files?: Array<{name?: string, data?: string, group?: string|null}>, links?: Array<{url?: string, name?: string, group?: string|null}>, createGroup?: string|null}} input
 */
export async function importSources(context, input = {}) {
  const paths = pipelinePaths(context.paths)
  const inbox = context.paths.repoInbox
  fs.mkdirSync(inbox, { recursive: true })

  const imported = []
  const skipped = []
  const importedLinks = []
  const createdGroups = []
  const groupMap = loadGroupMap(paths.groupMap)

  /** 组名（或 gid）→ gid（同名复用，不重复建）。 */
  const gidForGroup = (name) => {
    const clean = String(name ?? '').trim()
    if (!clean) return context.groupId
    const options = groupOptions(context.db)
    // 面板 2026-11-28 起传的是**组名**（组块就是个容器，没有组下拉了）；
    // 老口径的 gid 也照收，两种都认。
    const byGid = options.find((g) => g.gid === clean)
    if (byGid) return byGid.gid
    const existing = options.find((g) => g.name === clean)
    if (existing) return existing.gid
    const created = createGroup({ db: context.db, name: clean })
    createdGroups.push(created)
    return created.gid
  }

  /**
   * 一份文件落盘 + 记进分组映射。
   *
   * **按组落到各自的投递子目录**（2026-11-28 用户裁决）：组是容器，组之间互不影响，
   * 所以同一个文件名在两个组里可以各存一份（`大肥鱼仓库/投递/<组目录>/`），
   * 不再靠"全库重命名去重"（那会让第二组拿到 `x-2.txt`，用户看着像被改过）。
   * 组 00（dir 为空）仍然落在 `投递/` 根下，与老工作区兼容。
   */
  const writeOne = (file, gid) => {
    const rawData = String(file?.data ?? '')
    if (!rawData) {
      skipped.push({ name: file?.name ?? '（未命名）', reason: '没有内容' })
      return
    }
    const bytes = Buffer.from(rawData, 'base64')
    if (bytes.length === 0) {
      skipped.push({ name: file?.name ?? '（未命名）', reason: '内容为空' })
      return
    }
    if (bytes.length > MAX_IMPORT_BYTES) {
      skipped.push({ name: file?.name ?? '（未命名）', reason: `超过 ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)}MB 上限` })
      return
    }
    const groupRow = groupOptions(context.db).find((g) => g.gid === gid) ?? null
    const targetDir = groupDirsOf(context.paths, groupRow ?? { gid, dir: '' }).inbox
    fs.mkdirSync(targetDir, { recursive: true })
    const name = uniqueName(targetDir, safeImportName(file?.name))
    const abs = path.join(targetDir, name)
    fs.writeFileSync(abs, bytes)
    imported.push({ name, relPath: relOf(context.cwd, abs), bytes: bytes.length, gid })
    const bucket = groupMap.groups[gid] ?? { name: groupNameOf(groupOptions(context.db), gid), files: [] }
    bucket.files = Array.isArray(bucket.files) ? bucket.files : []
    bucket.files.push(relOf(context.cwd, abs))
    groupMap.groups[gid] = bucket
  }

  // 1) 分组导入（面板每个组块：组名 + 文件；链接在下面第 3 步按同一个组名归组）
  const groups = Array.isArray(input.groups) ? input.groups : []
  for (const group of groups) {
    /**
     * 一个组块失败**不能拖垮整批**（2026-11-28）：
     * 最典型的是"同名组已归档" —— `groupOptions` 默认不含归档组，于是这里会去 `createGroup`，
     * 而 `createGroup` 只按 name 查重（不看 archived_at）→ 抛 DUPLICATE_NAME。
     * 以前这个异常会冒到最外层，整批文件一条都落不了地、面板只显示"未知原因"。
     * 现在按块降级：出问题的块记一条 skipped（带真原因），其余块照常导入。
     */
    let gid
    try {
      gid = gidForGroup(group?.name)
    } catch (error) {
      skipped.push({ name: group?.name ?? '（未命名组）', reason: `建组失败：${error?.message ?? error}` })
      continue
    }
    for (const file of Array.isArray(group?.files) ? group.files : []) writeOne(file, gid)
  }
  // 2) 不分组（或直接给 group gid）的文件
  const flatGid = typeof input.group === 'string' && input.group ? input.group : context.groupId
  for (const file of Array.isArray(input.files) ? input.files : []) writeOne(file, flatGid)

  // 3) 链接：写进 链接清单.txt（去重）+ 名字进 链接名称.json
  const linksFile = context.paths.linksFile
  const existingText = fs.existsSync(linksFile) ? fs.readFileSync(linksFile, 'utf8') : ''
  const existingUrls = new Set(
    existingText
      .split(/\r?\n/)
      .map((line) => /https?:\/\/[^\s<>"'）)】]+/.exec(line)?.[0])
      .filter(Boolean),
  )
  const linkNames = readJson(paths.linkNames) ?? {}
  const appended = []
  const duplicateLinks = []
  for (const link of Array.isArray(input.links) ? input.links : []) {
    const url = String(link?.url ?? '').trim()
    if (!/^https?:\/\/[^\s<>"']+$/.test(url)) {
      skipped.push({ name: link?.name ?? url ?? '（未命名链接）', reason: '不是合法的 http(s) 链接' })
      continue
    }
    const display = String(link?.name ?? '').trim()
    // W-19(26e)：名称里的 `|` 会和文件名分隔符混在一起，直接拒收并说清原因
    if (display.includes('|') || display.includes('｜')) {
      skipped.push({ name: display, reason: '名称里不能有竖线 | / ｜（会和条目文件名的分隔符混在一起）' })
      continue
    }
    if (display) linkNames[url] = display
    // 链接也能选组（与文件同一套：组名 → gid；没给就落到当前组）
    let linkGid = flatGid
    if (link?.group) {
      try {
        linkGid = gidForGroup(link.group)
      } catch (error) {
        // 同"组块失败不拖垮整批"：这条链接记 skipped，其余照常
        skipped.push({ name: display || url, reason: `归组失败（${link.group}）：${error?.message ?? error}` })
        continue
      }
    }
    /**
     * 重复判定按**组**算（2026-11-28 用户裁决）：组是容器、各存各的文件夹，
     * 所以同一条链接出现在 A 组与 B 组是合法的两件事，不该互相拦。
     * 只有"这一组里已经有它"才算重复。
     *
     * `链接清单.txt` 仍是**全局唯一**的一张清单（它只是给人看的链接表），
     * 重复的 URL 不会再追加第二行；归属关系记在各组的 `urls` 里。
     */
    const linkBucket = groupMap.groups[linkGid] ?? { name: groupNameOf(groupOptions(context.db), linkGid), files: [], urls: [] }
    linkBucket.urls = Array.isArray(linkBucket.urls) ? linkBucket.urls : []
    const inThisGroup = linkBucket.urls.includes(url)
    if (!inThisGroup) {
      linkBucket.urls.push(url)
      groupMap.groups[linkGid] = linkBucket
      importedLinks.push({ url, name: display || url, gid: linkGid })
      if (!existingUrls.has(url)) {
        appended.push(url)
        existingUrls.add(url)
      }
    } else {
      duplicateLinks.push(url)
    }
  }
  if (appended.length > 0) {
    const nextText = `${existingText}${existingText && !existingText.endsWith('\n') ? '\n' : ''}${appended.join('\n')}\n`
    fs.writeFileSync(linksFile, nextText, 'utf8')
  }
  if (Object.keys(linkNames).length > 0) writeJson(paths.linkNames, linkNames)
  saveGroupMap(paths.groupMap, groupMap)

  // 4) W-05：分享链接 → 两个 txt（用户轮 / -附件）。
  //    抓取失败**不阻断**：URL 仍然登记着，回执里写明"未生成文件"。
  const split = { created: [], existing: [], failed: [], skipped: false }
  const shareLinks = importedLinks.filter((link) => SHARE_URL_RE.test(link.url))
  if (shareLinks.length > 0) {
    // 面板本地设置优先（用户裁决：设置以浏览器为准）；服务端文件只作兜底
    const panelSettings = applySettingsOverride(loadPanelSettings(context.paths).settings, input?.settingsOverride)
    const splitLinks = panelSettings?.splitLinks
    if (splitLinks === false) {
      split.skipped = true
    } else {
      for (const link of shareLinks) {
        const url = link.url
        const targetGid = link.gid ?? flatGid
        try {
          // findSplitFiles 回的是 { user, ai }（两张文件的绝对路径），不是数组
          const found = splitLinks === 'force' ? null : findSplitFiles({ outDir: inbox, url })
          const already = found ? Object.values(found).filter(Boolean) : []
          if (already.length > 0) {
            split.existing.push({ url, files: already.map((item) => relOf(context.cwd, item)) })
            continue
          }
          const session = await ingestShare(url)
          const written = writeShareSession({ session, outDir: inbox, sourceLabel: url })
          split.created.push({
            url,
            name: written.name,
            gid: targetGid,
            files: (written.written ?? []).map((item) => relOf(context.cwd, item.path)),
          })
          // 拆出来的文件进**链接所在的那个组**，否则生成清单时会落到别的组
          for (const item of written.written ?? []) {
            const bucket = groupMap.groups[targetGid] ?? { name: groupNameOf(groupOptions(context.db), targetGid), files: [] }
            bucket.files = Array.isArray(bucket.files) ? bucket.files : []
            const rel = relOf(context.cwd, item.path)
            if (!bucket.files.includes(rel)) bucket.files.push(rel)
            groupMap.groups[targetGid] = bucket
          }
        } catch (error) {
          split.failed.push({ url, reason: String(error?.message ?? error).slice(0, 200) })
        }
      }
      if (split.created.length > 0) saveGroupMap(paths.groupMap, groupMap)
    }
  }

  return {
    ok: true,
    imported,
    links: importedLinks,
    duplicates: duplicateLinks,
    split,
    skipped,
    createdGroups,
    counts: {
      files: imported.length,
      links: importedLinks.length,
      added: appended.length,
      duplicates: duplicateLinks.length,
      skipped: skipped.length,
      groups: createdGroups.length,
    },
    next:
      imported.length + importedLinks.length === 0
        ? '没有导入任何东西：把文件拖进虚线区，或在「填入链接」里粘贴链接。'
        : '导入完成。点「生成清单」把这些语料列成可勾选的清单。',
  }
}

/* --------------------------- 进度（区域2 的状态区） --------------------------- */

/** agent 可以主动上报进度：把事件写进 `工作日志/进度.json`（面板只读，不依赖它）。 */
function countRevisions(db, gid) {
  if (!db) return { total: 0, lastAt: null }
  try {
    const stats = dao.revisionStats(db, { groupId: gid })
    return { total: stats.count, lastAt: stats.latestAt }
  } catch {
    return { total: 0, lastAt: null }
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return null
  }
}

/**
 * 区域2 的「执行概览」要的那份状态。
 *
 * 两路来源：
 *   ① **推断**（零配合，永远有）：清单有没有、来源确认了没、台账里最近一次写入、
 *      成品 mtime —— 足以说清"现在卡在哪一步、agent 是不是正在写"；
 *   ② **上报**（可选）：agent 把 `{at,label,detail}` 事件写进 `工作日志/进度.json`，
 *      面板原样显示。没有这份文件也不影响推断。
 *
 * 注意：这里**不猜时间之外的东西**。超过 90 秒没有写入就不再显示"正在写条目"，
 * 免得用户盯着一个早就停了的进度条。
 */
export function progressOf(context) {
  const paths = pipelinePaths(context.paths)
  const inventory = readJson(paths.inventory)
  const manifest = readJson(paths.manifest)
  const entries = countEntries(context.db, context.groupId)
  const revs = countRevisions(context.db, context.groupId)
  const now = Date.now()

  const productAt = Math.max(
    mtimeOf(path.join(context.dirs.results, '世界书.html')) ?? 0,
    mtimeOf(path.join(context.dirs.results, '世界书.json')) ?? 0,
    mtimeOf(path.join(context.dirs.results, '世界书思维导图.html')) ?? 0,
  ) || null
  const lastWriteAt = revs.lastAt ? Date.parse(revs.lastAt) : null
  const FRESH_MS = 90_000
  const writing = Number.isFinite(lastWriteAt) && now - lastWriteAt < FRESH_MS

  // 同一份进度文件读一次就够了：这行以前把 `readJson(paths.progress)` 写了两遍，
  // 而 progressOf() 是每 3 秒被面板拉一次的心跳 —— 白多一次同步读盘 + JSON.parse。
  const progressFile = readJson(paths.progress)
  const reported = Array.isArray(progressFile?.events) ? progressFile.events.slice(-8) : []
  const confirmed = Array.isArray(manifest?.sources) ? manifest.sources.length : 0
  // 时段必须"随北京时间实时"：面板每 3 秒拉一次这里，拿到 nowMs 与下一次变价时刻，
  // 中间的秒数由面板用本地时钟倒数；跨过 changeAt 时面板会立刻再拉一次。
  const settings = loadPanelSettings(context.paths).settings
  const windows = effectiveWindows(settings)
  const offpeak = statusForPanel({ peakWindows: windows.peakWindows, holidays: windows.holidays })

  /** 里程碑：state 只三种 —— done / active / pending */
  const milestones = []
  milestones.push({ key: 'workspace', label: '工作区就绪', state: 'done' })
  milestones.push({
    key: 'inventory',
    label: inventory ? `清单已生成（${inventory.entries?.length ?? 0} 项）` : '生成清单',
    state: inventory ? 'done' : 'pending',
  })
  milestones.push({
    key: 'confirm',
    label: confirmed > 0 ? `来源已确认（${confirmed} 项）` : '提交确认',
    state: confirmed > 0 ? 'done' : inventory ? 'pending' : 'pending',
  })
  milestones.push({
    key: 'write',
    label: entries > 0 ? `条目 ${entries} 篇` : 'agent 写条目',
    state: writing ? 'active' : entries > 0 ? 'done' : confirmed > 0 ? 'pending' : 'pending',
  })
  if (writing) {
    const seconds = Math.max(1, Math.round((now - lastWriteAt) / 1000))
    milestones.push({ key: 'write-now', label: `agent 正在写条目（${seconds} 秒前还在写）`, state: 'active' })
  }
  milestones.push({
    key: 'export',
    label: productAt ? `成品已导出` : '导出成品',
    state: productAt && (!lastWriteAt || productAt >= lastWriteAt) ? 'done' : 'pending',
  })

  /** 一句状态：面板自己的 busy 由客户端补在最前面 */
  let headline = '等待生成清单'
  if (writing) headline = 'agent 正在写条目'
  else if (entries > 0 && productAt && productAt >= (lastWriteAt ?? 0)) headline = '成品已导出，可继续增量或收工'
  else if (entries > 0) headline = '已有条目，等待继续'
  else if (confirmed > 0) headline = '来源已确认，等待 agent 开始写'
  else if (inventory) headline = '清单已生成，等待提交确认'
  else if (!inventory) headline = '等待生成清单'

  return {
    ok: true,
    headline,
    nowMs: now,
    offpeak,
    milestones,
    counts: { entries, revisions: revs.total },
    lastWriteAt: lastWriteAt ? new Date(lastWriteAt).toISOString() : null,
    productAt: productAt ? new Date(productAt).toISOString() : null,
    writing,
    confirmed,
    hasInventory: Boolean(inventory) && !inventory?.confirmedAt,
    /** 新手引导：profile 级标记；面板据此在首次安装时弹出引导页 */
    onboarding: { seen: Boolean(readOnboarding(context).seen) },
    inventory: inventory ?? null,
    /** agent 主动上报的事件（没有就是空数组；面板不该因为它缺而报错） */
    reported,
    progressPath: relativeToWorkspace(context.paths, paths.progress),
  }
}




