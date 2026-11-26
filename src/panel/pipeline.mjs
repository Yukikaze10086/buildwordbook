// 面板的「投料流水线」（用户 2026-11-25 要求把三步工作流接回来）。
//
// 边界（沿用 2.1 的裁决，不许越）：
//   · **只给面板用**，不注册成 `wb_*` 工具 —— 投料走面板 ≠ 工具（施工 §10）；
//   · 不自己写 SQL、不自己开库：组信息从 core 的 `groupOptions` 拿，条目计数也从 core 拿；
//   · 产物只落 `大肥鱼工作室/工作区/工作日志/` + `大肥鱼工作室/任务书.md`：
//     **绝不写 `设定条目/`**（会被下次对账当成内容）、**绝不写语料目录**（会被自己的扫描吃进去）、
//     也绝不再出现 `worldbook-out` 那种"相对进程 cwd"的目录。
//
// 三件事：
//   scanSources()    扫描 大肥鱼仓库/ → 清单（含「引用 N 次 / 被 M 条设定引用 / 新增·历史」）
//   confirmSelection() 逐条勾选 → 来源清单.json（判层用）+ 引用历史.json + 来源核对表.md + 来源分组.json
//   buildTask()      轻量 / 全量 / 增量 三种模式的待执行文件与可复制指令
import fs from 'node:fs'
import path from 'node:path'
import { REPO_INBOX_NAME, relativeToWorkspace } from '../workspace-layout.mjs'
import { discoverCorpus } from '../workspace-corpus.mjs'
import { groupOptions, createGroup, groupDirsOf } from '../core/groups.mjs'
import { bindSession } from '../core/subject.mjs'
import { wbError, CODES } from '../core/envelope.mjs'
import { profileFile } from '../panel-settings.mjs'
import {
  HISTORY_FILE,
  HISTORY_MD_FILE,
  loadHistory,
  saveHistory,
  classifySelection,
  mergeIntoHistory,
  renderHistoryMarkdown,
  findHistoryMatch,
} from '../panel-settings.mjs'
import { countEntryRefs } from '../panel-settings.mjs'
import { estimateSources } from '../estimate.mjs'
import { statusForPanel } from '../panel-settings.mjs'
import { loadPanelSettings, effectiveWindows } from '../panel-settings.mjs'
import { composePrompt, settingsContract, promptLibrary } from '../panel-settings.mjs'
import { ingestShare } from '../adapters/deepseek-share.mjs'
import { SHARE_URL_RE, findSplitFiles, writeShareSession } from '../share-split.mjs'
import { draftAdviceLine, scanDrafts } from '../panel-settings.mjs'

/** 状态文件名（都在 `工作日志/` 下）。 */
export const INVENTORY_FILE = '清单.json'
export const MANIFEST_FILE = '来源清单.json'
export const GROUP_MAP_FILE = '来源分组.json'
export const CHECKLIST_MD_FILE = '来源核对表.md'
/** W-09：勾选状态（刷新/确认之间保留；确认成功后清空）。 */
export const CHECKED_FILE = '清单勾选.json'
/** 合法的投料角色（与 src/source-roles.mjs 同一张表；这里是"能不能写进来源清单"的白名单）。 */
export const VALID_ROLES = Object.freeze(["user-material","assistant-restate","assistant-output","assistant-reasoning","conversation","exclude"])
const VALID_ROLE_SET = new Set(VALID_ROLES)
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

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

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
  for (const entry of entries) {
    if (entry.kind === 'file') entry.gid = groupOfFile(context, entry.path, groupMap)
    else if (entry.kind === 'url') entry.gid = groupOfUrl(context, entry.url, groupMap)
    else entry.gid = context.groupId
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

  const sections = buildGroupSections(entries, groups, context.groupId)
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
    settings: { warnings: settings.warnings, logs: settings.logs, autoOpen: settings.autoOpen },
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
function buildGroupSections(entries, groups, currentGid) {
  const byGid = new Map()
  for (const entry of entries) {
    if (!byGid.has(entry.gid)) byGid.set(entry.gid, [])
    byGid.get(entry.gid).push(entry)
  }
  const gids = [...new Set([currentGid, ...byGid.keys()])]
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
 */
export function confirmSelection(context, { selected = null, roles = {}, entries: incoming = null } = {}) {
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

  if (chosen.length === 0) {
    throw wbError(CODES.INVALID_CONTENT, '一条都没勾选，没什么可确认的。', {
      hint: '在清单里勾上要处理的来源（至少一条）再点「提交确认」。',
    })
  }

  const sources = chosen.map((entry) => ({
    path: entry.relPath ?? entry.path ?? entry.url,
    // 疑似角色（unknown / share / web-page）不是合法 role —— 兜底成 user-material，判层才有结论
    role: VALID_ROLE_SET.has(roles[entry.id]) ? roles[entry.id] : VALID_ROLE_SET.has(entry.role) ? entry.role : 'user-material',
    confirmed: true,
    group: entry.gid ?? context.groupId,
    kind: entry.kind,
    fingerprint: entry.fingerprint ?? null,
    label: entry.label,
    url: entry.url ?? null,
  }))

  const manifest = { version: 1, generatedAt: new Date().toISOString(), cwd: context.cwd, sources }
  writeJson(paths.manifest, manifest)
  // 确认过的清单不再"待确认"：面板据此把下拉按钮置灰（清单本身留在盘上做审计）
  writeJson(paths.inventory, { ...inventory, confirmedAt: manifest.generatedAt })

  // 台账：classifySelection 要的是"带勾选的 inventory"，这里造一份最小的
  const classified = classifySelection({ entries: chosen.map((e) => ({ ...e, checked: true })) }, loadHistory(paths.history))
  const merged = mergeIntoHistory(loadHistory(paths.history), classified)
  saveHistory(paths.history, merged)
  writeText(paths.historyMd, renderHistoryMarkdown({ classified, history: merged, title: '世界书助手' }))

  // 分组映射：只记录**这次确认的**文件，避免把上次的残留当成本次任务
  const groupMap = loadGroupMap(paths.groupMap)
  const nextGroups = {}
  for (const source of sources) {
    const gid = source.group ?? context.groupId
    // 链接也要留在分组映射里：否则确认之后「这个链接属于哪个组」就丢了（2026-11-25 反馈）
    if (source.kind !== 'file' && source.kind !== 'url') continue
    nextGroups[gid] = nextGroups[gid] ?? { name: groupNameOf(groupOptions(context.db), gid), files: [], urls: [] }
    if (source.kind === 'file') nextGroups[gid].files.push(source.path)
    else {
      nextGroups[gid].urls = nextGroups[gid].urls ?? []
      const url = String(source.url ?? source.path ?? '').trim()
      if (url) nextGroups[gid].urls.push(url)
    }
  }
  saveGroupMap(paths.groupMap, { ...groupMap, groups: nextGroups })

  writeText(paths.checklist, renderChecklist(manifest, context))
  // W-09：确认成功后清掉勾选快照 —— 已入库的来源不该下次还勾着
  writeJson(paths.checked, {})

  return {
    ok: true,
    confirmed: sources.length,
    counts: classified.counts,
    fresh: classified.fresh.map((i) => i.label),
    historical: classified.historical.map((i) => i.label),
    renamed: classified.renamed,
    confirmedGroups: Object.entries(nextGroups).map(([gid, g]) => ({ gid, name: g.name, files: g.files.length })),
    manifestPath: relativeToWorkspace(context.paths, paths.manifest),
    historyPath: relativeToWorkspace(context.paths, paths.history),
    groupMapPath: relativeToWorkspace(context.paths, paths.groupMap),
    next: '在右侧选一种运行方案（轻量 / 全量 / 增量），生成指令后交给 agent。',
  }
}

function renderChecklist(manifest, context) {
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
    lines.push(`| ${i + 1} | ${escapeCell(source.path)} | ${source.group ?? context.groupId} | ${source.role} | ${source.fingerprint ? '有' : '—'} |`)
  })
  lines.push('', '> 想改角色就直接改这张表的 `role` 列，然后让 agent 按它写条目；', '> 面板下次「提交确认」会以勾选时选的角色为准覆盖本表。', '')
  return lines.join('\n')
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|')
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
  const fullInstruction = draftLine ? `${instruction}\n\n## 草稿与分批\n${draftLine}\n` : instruction
  writeText(paths.task, fullInstruction)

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
    taskPath: relativeToWorkspace(context.paths, paths.task),
    instruction: fullInstruction,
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

function countEntries(db, gid) {
  if (!db) return 0
  try {
    return db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NULL').get(gid).n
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
  if (settings.graph === true) advancedSteps.push('建关系并出图谱（`wb_graph{action:"link"}` → `wb_graph{action:"export"}`）')
  if (settings.evolution === true) advancedSteps.push('出演变时间线（`wb_evolution{sid}`）')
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
      '4. 出成品：`wb_export{format:"html", outDir:"大肥鱼工作室/成品"}`（导图 / 图谱 / 时间线要不要出，看上面「本次口径」）。',
      doneLine,
    )
  } else {
    head.push(
      '1. 先比对：把上面清单里标「新增」的来源，与现有条目一一对照，找出**没被任何条目覆盖**的部分。',
      '2. 只改受影响的条目：`wb_write{action:"update", baseRev, markdown, reason:"增量：<哪个来源的哪一段>"}`；',
      '3. 不要重写已经写好的条目正文，除非来源变了（来源没变就跳过）。',
      '4. 收尾同全量：`wb_validate` → `wb_export`（导图 / 图谱要不要出，看「本次口径」）。',
      '',
      '> 增量只改**当前组**的世界书与设定文件；不要动别的组。',
    )
  }

  head.push(
    '',
    '## 边界',
    '- 不要用写文件的方式绕过工具改 `设定条目/`（会缺台账）。',
    '- 不要读成品 HTML/JSON（十万级 token，读了等于抄自己）。',
    '- 改名/换分类用 `wb_write{action:"move"}`，不要 create 重写一遍。',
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
    // 面板传的是 **gid**（下拉的 value 就是 gid），名字是兼容"用户手填组名"的老口径
    const byGid = options.find((g) => g.gid === clean)
    if (byGid) return byGid.gid
    const existing = options.find((g) => g.name === clean)
    if (existing) return existing.gid
    const created = createGroup({ db: context.db, name: clean })
    createdGroups.push(created)
    return created.gid
  }

  /** 一份文件落盘 + 记进分组映射。 */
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
    const name = uniqueName(inbox, safeImportName(file?.name))
    const abs = path.join(inbox, name)
    fs.writeFileSync(abs, bytes)
    imported.push({ name, relPath: relOf(context.cwd, abs), bytes: bytes.length, gid })
    const bucket = groupMap.groups[gid] ?? { name: groupNameOf(groupOptions(context.db), gid), files: [] }
    bucket.files = Array.isArray(bucket.files) ? bucket.files : []
    bucket.files.push(relOf(context.cwd, abs))
    groupMap.groups[gid] = bucket
  }

  // 1) 分组导入（面板「填入文件」页的每一块拖入区）
  const groups = Array.isArray(input.groups) ? input.groups : []
  for (const group of groups) {
    const gid = gidForGroup(group?.name)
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
    const linkGid = link?.group ? gidForGroup(link.group) : flatGid
    const isDuplicate = existingUrls.has(url)
    /**
     * 2026-11-26 自查修正：**重复的链接不再往"另一个组"里塞**。
     * 早先这里无条件 `linkBucket.urls.push(url)`，于是把已属于第一组的链接再导入第二组时，
     * 它同时出现在两个组里；而 `groupOfUrl()` 取第一个命中的组 —— 用户以为改到了第二组，实际没变。
     * 现在的语义：重复就是重复（回执里单列），已有归属**不覆盖**。
     */
    if (!isDuplicate) {
      importedLinks.push({ url, name: display || url, gid: linkGid })
      const linkBucket = groupMap.groups[linkGid] ?? { name: groupNameOf(groupOptions(context.db), linkGid), files: [], urls: [] }
      linkBucket.urls = Array.isArray(linkBucket.urls) ? linkBucket.urls : []
      if (!linkBucket.urls.includes(url)) linkBucket.urls.push(url)
      groupMap.groups[linkGid] = linkBucket
      appended.push(url)
      existingUrls.add(url)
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
  // 注意：这里要带上**链接自己的组**（2026-11-26 自查修正）——
  // 早先所有拆分文件都写进 flatGid（当前组），于是"导入到第二卷的分享链接"，
  // 拆出来的两个 txt 却落在别的组里，清单上看起来像凭空多出两份来源。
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
export const PROGRESS_FILE = '进度.json'

function countRevisions(db, gid) {
  if (!db) return { total: 0, lastAt: null }
  try {
    const row = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS at FROM revisions WHERE group_id=?').get(gid)
    return { total: row?.n ?? 0, lastAt: row?.at ?? null }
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

  const reported = Array.isArray(readJson(paths.progress)?.events) ? readJson(paths.progress).events.slice(-8) : []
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
    inventory: inventory ?? null,
    /** agent 主动上报的事件（没有就是空数组；面板不该因为它缺而报错） */
    reported,
    progressPath: relativeToWorkspace(context.paths, paths.progress),
  }
}

