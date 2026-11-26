// panel-settings.mjs —— 由以下模块合并而成（2026-11-27 结构收敛）：
//   · src/panel/settings.mjs
//   · src/panel/prompt.mjs
//   · src/panel/history.mjs
//   · src/panel/refs.mjs
//   · src/panel/drafts.mjs
//   · src/panel/offpeak.mjs
//   · src/panel/inventory.mjs
//
// 只做物理合并，不改逻辑：各段用横幅注释分隔，按原名即可排查问题。

import { fileURLToPath } from 'node:url'
import { writeFeatures } from './core/features.mjs'
import { looksLikeLocator, parseBody, parseLocator } from './shortdoc.mjs'
import { estimateTokens } from './estimate.mjs'
import { createHash } from 'node:crypto'
import { detectMode, readTextFile } from './adapters/text-export.mjs'
import { readTextAuto } from './util/zstd-jsonl.mjs'
import { readZip } from './util/zip.mjs'
import { extractDocxText } from './adapters/docx.mjs'
import fs from 'node:fs'
import path from 'node:path'


/* ═══════════ 合并自 settings.mjs ═══════════ */
// 面板设置（与「功能开关」分开的两件事）。
//
// 分界：
//   · `工作日志/features.json`（`src/core/features.mjs`）= **能力开关**：关掉之后 agent 也调不到，
//     回 `FEATURE_DISABLED`。这是「高级功能」（思维导图 / 知识图谱 / 设定演变 …）。
//   · `工作日志/settings.json`（本文件）= **面板行为**：警告、工作日志、自动打开文件夹、
//     时段窗口。它只影响面板怎么提醒、怎么写日志，不影响工具能不能用。
//
// 为什么分开：把"要不要提醒你高峰"和"agent 能不能调 wb_mindmap"塞进同一个文件，
// 迟早会出现"我只是不想看警告，结果导图导出被关掉了"。





const SETTINGS_FILE = 'settings.json'

/**
 * **基础设置，默认全开**（用户 2026-11-25 的裁决）。
 *
 * `peakWindows` / `holidays` 留空 = 用内置的北京时间表（不是"没有高峰"）。
 */
const DEFAULT_PANEL_SETTINGS = Object.freeze({
  /* ── 面板行为 ── */
  /** 启用警告：高峰期提示 + 校验告警 + 升级提示 */
  warnings: true,
  /** 生成工作日志（引用历史.md / 来源核对表.md / 任务书.md） */
  logs: true,
  /** 成品生成后自动打开所在文件夹（2.0 是固定 3 秒后打开，这里做成可关） */
  autoOpen: true,
  /** 高峰窗口，形如 ['09:00-12:00', '14:00-18:00']；空数组 = 用内置表 */
  peakWindows: [],
  /** 法定节假日（该日整天低价），形如 ['2026-01-01']；空数组 = 用内置表 */
  holidays: [],

  /* ── 世界书提示词（注入任务书；空 = 用默认提示词 + 契约） ── */
  prompt: '',
  /** 用户保存的多份提示词：[{ id, name, text }]（2026-11-26：允许同时保存多份） */
  prompts: [],
  /** 当前选中的那份（空 = 正在编辑"临时"内容，未归属任何保存项） */
  activePromptId: '',
  promptTags: [],

  /* ── 基础设置（用户 2026-11-25：这四项决定"这本文书怎么长"） ── */
  /** 引用用户原文：条目里要不要写「用户原文：」定位符 */
  /** 引用总闸：关掉后「引用原文 / 引用拓展」两个子项整体失效（子项各自的选择保留） */
  citeEnabled: true,
  useUserSource: true,
  /** 引用 AI 拓展：要不要写「AI 补充：」 */
  useAiSupplement: true,
  /** 先拆解再生成：两段式（先草稿再融合）还是直接成文 */
  twoPhase: false,
  /** 链接拆解：true=识别到 AI 分享链接就自动拆成用户端/AI端；false=只本地保存 */
  splitLinks: true,
  /** 生成思维导图（同时开 features.mindmap，否则 agent 调不到） */
  mindmap: false,

  /* ── 高级设置 ── */
  /** 生成知识图谱（同时开 features.graph） */
  graph: false,
  /** 设定演变史（同时开 features.evolution） */
  evolution: false,
  /** 精确性校验（同时开 features.validate） */
  strictValidate: false,
  /** 放开限制：允许 agent 以任意形式操作工具与本地文件（风险项，勾选时面板会弹警告） */
  unrestricted: false,
})

const KNOWN = Object.freeze(Object.keys(DEFAULT_PANEL_SETTINGS))

const isBool = (v) => typeof v === 'boolean'
const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string')

const VALIDATORS = {
  warnings: isBool,
  logs: isBool,
  autoOpen: isBool,
  peakWindows: isStrArray,
  holidays: isStrArray,
  prompt: (v) => typeof v === 'string' && v.length <= 8000,
  prompts: (v) =>
    Array.isArray(v) &&
    v.length <= 30 &&
    v.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        item.id.length <= 40 &&
        typeof item.name === 'string' &&
        item.name.length > 0 &&
        item.name.length <= 60 &&
        typeof item.text === 'string' &&
        item.text.length <= 8000,
    ),
  activePromptId: (v) => typeof v === 'string' && v.length <= 40,
  promptTags: isStrArray,
  citeEnabled: isBool,
  useUserSource: isBool,
  useAiSupplement: isBool,
  twoPhase: isBool,
  splitLinks: (v) => typeof v === 'boolean' || v === 'force',
  mindmap: isBool,
  graph: isBool,
  evolution: isBool,
  strictValidate: isBool,
  unrestricted: isBool,
}

/** 这四项语义开关同时也是"能力开关"：任务书写了，工具那边也得开着。 */
const FEATURE_COUPLING = Object.freeze({
  mindmap: 'mindmap',
  graph: 'graph',
  evolution: 'evolution',
  strictValidate: 'validate',
  unrestricted: 'unrestricted',
})

/**
 * 面板设置**存哪**（2026-11-26 用户裁决：不再存进工作区）。
 *
 * 为什么改：设置是"这个面板怎么用"的偏好，不是"这本文书"的内容；放进工作区会带来
 * 两个真问题 —— ① 工作区还没建/指错目录时，改设置永远存不上（面板看起来"全无反应"）；
 * ② 换工作区就丢偏好，还得每个工作区各配一遍。
 *
 * 现在默认落在 <dataDir>/panel-settings.json（profile 级，一份）。旧的工作区
 * settings.json 会在第一次读取时**一次性搬过来**（见 adoptLegacySettings）。
 */
let SETTINGS_STORE = null

/** 由宿主在启动时指定落盘位置（dataDir）。传 null 回到"工作区里"的老行为（测试用）。 */
function setSettingsStore(file) {
  SETTINGS_STORE = file || null
}

function settingsPath(paths) {
  if (SETTINGS_STORE) return SETTINGS_STORE
  return path.join(paths.logs, SETTINGS_FILE)
}

/**
 * 把老位置（工作区/工作日志/settings.json）的设置**一次性搬到新位置**。
 * 只在"新位置还没有文件、老位置有"时发生；搬完保留老文件不动（不删用户东西）。
 */
function adoptLegacySettings(paths) {
  if (!SETTINGS_STORE) return null
  try {
    if (fs.existsSync(SETTINGS_STORE)) return null
    /**
     * 老位置按优先级试三个：
     *   1. 插件代码同层（上一版把配置写在这儿）；
     *   2. 工作区/工作日志/settings.json（更早的做法）；
     *   3. 都没有 → 不搬。
     */
    const candidates = [
      // ① 插件代码同层（上一版的落点）：本文件在 <插件>/src/panel/ 下，往上两级就是插件根
      path.join(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), SETTINGS_FILE),
      // ② 工作区/工作日志/settings.json（更早的做法）
      paths?.logs ? path.join(paths.logs, SETTINGS_FILE) : null,
    ].filter(Boolean)
    const legacy = candidates.find((file) => fs.existsSync(file))
    if (!legacy) return null
    const text = fs.readFileSync(legacy, 'utf8')
    JSON.parse(text) // 坏文件不搬
    fs.mkdirSync(path.dirname(SETTINGS_STORE), { recursive: true })
    const tmp = `${SETTINGS_STORE}.tmp-${process.pid}`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, SETTINGS_STORE)
    return legacy
  } catch {
    return null
  }
}

/** 读设置：永远回字段齐全的对象（缺省即默认），坏文件当默认。 */
function loadPanelSettings(paths) {
  adoptLegacySettings(paths)
  const base = { ...DEFAULT_PANEL_SETTINGS }
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(settingsPath(paths), 'utf8'))
  } catch {
    return { settings: base, exists: false, broken: false }
  }
  if (!raw || typeof raw !== 'object') return { settings: base, exists: true, broken: true }
  for (const key of KNOWN) {
    if (VALIDATORS[key](raw[key])) base[key] = raw[key]
  }
  return { settings: base, exists: true, broken: false }
}

/**
 * 写设置（整包 patch）：只收认识的键与合法类型，不合法的进 `rejected`。
 *
 * 回执照实分三份（面板据此显示"改了哪些 / 哪些没生效"），不合并成一句"已保存"。
 */
function savePanelSettings(paths, patch = {}) {
  const before = loadPanelSettings(paths).settings
  const next = { ...before }
  const changed = []
  const rejected = []
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!KNOWN.includes(key) || !VALIDATORS[key](value)) {
      rejected.push(key)
      continue
    }
    if (before[key] !== value) changed.push(key)
    next[key] = value
  }
  const file = settingsPath(paths)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  // 语义开关 → 能力开关（否则任务书说"出导图"，agent 那边 wb_mindmap 却是关的）
  let features = null
  if (changed.some((key) => Object.prototype.hasOwnProperty.call(FEATURE_COUPLING, key))) {
    const patchFeatures = {}
    for (const [settingKey, featureKey] of Object.entries(FEATURE_COUPLING)) patchFeatures[featureKey] = next[settingKey] === true
    features = writeFeatures(paths.features, patchFeatures)
  }
  return { settings: next, changed, rejected, features, file }
}

/**
 * 面板判时段用的窗口表：设置的覆盖优先，留空回落内置表。
 * @returns {{peakWindows: Array<[number,number]>, holidays: string[], fromSettings: boolean}}
 */
function effectiveWindows(settings) {
  const fromSettings = Array.isArray(settings?.peakWindows) && settings.peakWindows.length > 0
  const peakWindows = fromSettings ? parseWindows(settings.peakWindows, DEFAULT_PEAK_WINDOWS) : DEFAULT_PEAK_WINDOWS
  const holidayFromSettings = Array.isArray(settings?.holidays) && settings.holidays.length > 0
  const holidays = holidayFromSettings ? parseHolidays(settings.holidays, DEFAULT_HOLIDAYS) : DEFAULT_HOLIDAYS
  return { peakWindows, holidays, fromSettings: fromSettings || holidayFromSettings }
}


/* ═══════════ 合并自 prompt.mjs ═══════════ */
// 「世界书提示词」与配套的默认契约。
//
// 用途（用户 2026-11-25 说明）：这段文字会被**注入到生成的任务书里**，
// 帮 agent 明白"用户想要什么样的世界书"。不填就用这里的默认提示词 + 契约。
//
// 为什么默认值放在服务端：任务书是服务端写的。面板只负责显示/编辑与四个"快速选项"，
// 那些片段的文字也从这里取（`promptLibrary()`），面板不抄一份 —— 抄了必然漂。

/**
 * 默认修饰提示词（用户不填时注入任务书的那段）。
 * 写得短、可执行、不空喊：它只回答"这本文书要什么风格与颗粒度"。
 */
const DEFAULT_TASK_PROMPT = [
  '这本文书是给**读者查阅**用的设定集，不是剧情小说。',
  '优先把规则、边界、代价写清楚：一条设定要能被另一条设定引用而不矛盾。',
  '专有名词一旦定下就统一口径（人名、地名、术语都不换写法）。',
  '没有来源支持的内容一律进「AI 补充」，不要混进「用户原文」。',
].join('\n')

/**
 * 四个快速选项：点一下就把对应那句话并进提示词（可叠加）。
 * key 会存进 settings.promptTags，任务书里按选中的顺序展开成句子。
 */
const PROMPT_TAGS = Object.freeze({
  detail: { label: '强调详细', text: '尽量写细：机制怎么运转、触发条件、代价与例外都要交代，宁可长一点。' },
  relation: { label: '强调关系', text: '多写条目之间的关系（从属、因果、对立、同源），让人能在设定之间走动。' },
  source: { label: '强调来源', text: '每条设定都要能指回来源；拿不准的就标「AI 补充：推理：」。' },
  concise: { label: '强调精简', text: '能一句说清就不写三句；去掉形容词与抒情，只留可核对的规则。' },
})

const PROMPT_TAG_ORDER = Object.freeze(Object.keys(PROMPT_TAGS))

/** 面板要的"提示词库"：默认值与四个选项的文案都从这里取。 */
function promptLibrary() {
  return {
    defaultPrompt: DEFAULT_TASK_PROMPT,
    tags: PROMPT_TAG_ORDER.map((key) => ({ key, label: PROMPT_TAGS[key].label, text: PROMPT_TAGS[key].text })),
  }
}

/**
 * 合成最终注入的提示词：
 *   用户文本（可空）+ 选中的四个句子里**用户文本没写过**的那些。
 * 两条都空 → 回默认提示词。
 */
function composePrompt({ prompt = '', promptTags = [] } = {}) {
  const user = String(prompt ?? '').trim()
  const tags = Array.isArray(promptTags) ? promptTags.filter((key) => PROMPT_TAGS[key]) : []
  const lines = tags.map((key) => PROMPT_TAGS[key].text).filter((text) => !user.includes(text))
  if (user === '' && lines.length === 0) return { text: DEFAULT_TASK_PROMPT, source: 'default' }
  return { text: [user, ...lines].filter(Boolean).join('\n'), source: user === '' ? 'tags' : 'user' }
}

/** 任务书里那段「本次口径」：七个语义开关 → 一句句能照做的事。 */
function settingsContract(settings = {}) {
  const lines = []
  // 引用总闸关掉 → 两条引用要求一起失效（子项各自的开关保留，重新打开即恢复）
  const citing = settings.citeEnabled !== false
  lines.push(
    !citing || settings.useUserSource === false
      ? '本工作区**不要求**溯源：可以不写「用户原文：」。'
      : '本工作区**要求**溯源：每条设定的「用户原文：」里至少一个定位符（相对路径，可带 `#起-止`）。',
  )
  lines.push(
    !citing || settings.useAiSupplement === false
      ? '**不要**写「AI 补充：」；拿不准的内容不要进正文。'
      : 'AI 引入的内容一律写进「AI 补充：」，按 `整理 / 扩写 / 推理` 标明口径。',
  )
  lines.push(
    settings.twoPhase === true
      ? '**先拆解再生成**：先把来源拆成「一条设定一份草稿」，再逐条融合成条目文档；不要一步到位。'
      : '**直接生成**：按来源直接写条目文档；只有内容明显跨实体时才拆。',
  )
  lines.push(settings.mindmap === true ? '收尾跑 `wb_mindmap{format:"html"}` 出思维导图。' : '本次不出思维导图。')
  if (settings.graph === true) lines.push('收尾跑 `wb_graph{action:"link"}` 补关系，再 `wb_graph{action:"export"}` 出图谱。')
  if (settings.evolution === true) lines.push('有明确时间戳的条目，跑 `wb_evolution{sid}` 出演变时间线。')
  if (settings.strictValidate === true) lines.push('收尾跑 `wb_validate{scope:"chapter", strictness:"strict"}`，按 `workOrder` 修到 0 错。')
  if (settings.unrestricted === true)
    lines.push('**放开限制**：允许你以任何自己认为方便的形式操作 wb_* 工具与工作区文件（含直接读写 txt / 改台账），不必拘泥于默认流程；出错自负。')
  return lines
}


/* ═══════════ 合并自 history.mjs ═══════════ */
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


/** 台账文件名（机器可读）。 */
const HISTORY_FILE = '引用历史.json'
/** 台账文件名（人/agent 可读）。 */
const HISTORY_MD_FILE = '引用历史.md'

/**
 * 读取台账；缺失或损坏时返回空台账（不抛错，保证面板可用）。
 *
 * @param {string} file 台账文件的**绝对路径**（如 `<cwd>/大肥鱼工作室/工作区/工作日志/引用历史.json`）
 */
function loadHistory(file) {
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
function saveHistory(file, history) {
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
function keyOf(item) {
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
function findHistoryMatch(history, item) {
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
function classifySelection(inventory, history) {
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
function mergeIntoHistory(history, classified) {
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
function renderHistoryMarkdown({ classified, history, title = '世界书助手' }) {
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


/* ═══════════ 合并自 refs.mjs ═══════════ */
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
function countEntryRefs({ docsDir, files, cwd } = {}) {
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


/* ═══════════ 合并自 drafts.mjs ═══════════ */
// 草稿台账（W-10 最小版）：把 `工作区/草稿/` 变成**能看的一张表**，而不是只进不出。
//
// 2.0 有 `scan_temp_docs` / `plan_batches` 两件套；2.1 只做这两件的"能回答"部分：
//   ① 每份草稿的字节 / token / 是否超 50KB / 属于哪个实体；
//   ② 按实体汇总的总量，给一句**分批建议**（fast / suggest-two-phase / strongly-two-phase）。
// 阈值沿用 2.0：128k token 起"建议两段式"，300k 起"强烈建议"。
//
// 台账落 `草稿/台账.json`（只进 `草稿/`，绝不进 `设定条目/`——那边会被对账当成条目）。



const DRAFT_LEDGER_FILE = '台账.json'
const OVERSIZE_BYTES = 50 * 1024
const TWO_PHASE_SUGGEST_TOKENS = 128 * 1024
const TWO_PHASE_STRONG_TOKENS = 300 * 1024

const DRAFT_ADVICE_LABEL = Object.freeze({
  fast: '一次读完（体量小）',
  'suggest-two-phase': '建议分两段：先拆解再生成',
  'strongly-two-phase': '强烈建议分两段：语料太大，一次塞不进上下文',
})

const DRAFT_RE = /\.(txt|md|markdown)$/i

/** 实体名：正文首行 `# 标题` 优先，否则退回去掉扩展名的文件名。 */
function entityOf(fileName, text) {
  const first = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('# '))
  if (first) return first.replace(/^#\s+/, '').trim() || fileName
  return fileName.replace(DRAFT_RE, '')
}

/**
 * 扫 `草稿/`（只看顶层；`.已删/`/`拒收/`/`截断/` 这些子目录是证据，不参与分批）。
 * @returns {{generatedAt, dir, total, totalBytes, totalTokens, advice, adviceLabel, oversized, files, entities, warnings}}
 */
function scanDrafts(context) {
  const dir = context?.paths?.tempDocs ?? null
  const warnings = []
  const files = []
  if (dir && fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (entry.name === DRAFT_LEDGER_FILE) continue
      if (!DRAFT_RE.test(entry.name)) continue
      const abs = path.join(dir, entry.name)
      try {
        const stat = fs.statSync(abs)
        const text = fs.readFileSync(abs, 'utf8')
        files.push({
          file: entry.name,
          bytes: stat.size,
          chars: text.length,
          tokens: estimateTokens(text),
          mtime: new Date(Math.round(stat.mtimeMs)).toISOString(),
          oversized: stat.size > OVERSIZE_BYTES,
          entity: entityOf(entry.name, text),
        })
      } catch (error) {
        warnings.push(`读不了草稿「${entry.name}」：${error?.message ?? error}`)
      }
    }
  }

  const byEntity = new Map()
  for (const file of files) {
    const bucket = byEntity.get(file.entity) ?? { entity: file.entity, files: 0, bytes: 0, tokens: 0, oversized: 0 }
    bucket.files += 1
    bucket.bytes += file.bytes
    bucket.tokens += file.tokens
    if (file.oversized) bucket.oversized += 1
    byEntity.set(file.entity, bucket)
  }
  const entities = [...byEntity.values()].sort((a, b) => b.tokens - a.tokens)

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const totalTokens = files.reduce((sum, file) => sum + file.tokens, 0)
  const advice = totalTokens >= TWO_PHASE_STRONG_TOKENS ? 'strongly-two-phase' : totalTokens >= TWO_PHASE_SUGGEST_TOKENS ? 'suggest-two-phase' : 'fast'

  const ledger = {
    generatedAt: new Date().toISOString(),
    dir: dir ? path.basename(dir) : null,
    total: files.length,
    totalBytes,
    totalTokens,
    advice,
    adviceLabel: DRAFT_ADVICE_LABEL[advice],
    oversized: files.filter((file) => file.oversized).map((file) => file.file),
    files: files.sort((a, b) => b.bytes - a.bytes),
    entities,
    warnings,
  }

  if (dir && fs.existsSync(dir) && files.length > 0) {
    try {
      const target = path.join(dir, DRAFT_LEDGER_FILE)
      const tmp = `${target}.tmp-${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
      fs.renameSync(tmp, target)
    } catch (error) {
      warnings.push(`草稿台账没写成：${error?.message ?? error}`)
    }
  }
  return ledger
}

/** 一行摘要（写进任务书用）。没有草稿时返回空串。 */
function draftAdviceLine(ledger) {
  if (!ledger || ledger.total === 0) return ''
  const parts = [
    `- 草稿台账：${ledger.total} 份（合计约 ${ledger.totalTokens} token）→ 分批建议：${ledger.adviceLabel}`,
  ]
  if (ledger.oversized.length > 0) {
    parts.push(`  - 超 50KB（${ledger.oversized.length} 份，必须断面读）：${ledger.oversized.slice(0, 8).join('、')}${ledger.oversized.length > 8 ? ' …' : ''}`)
  }
  const heavy = ledger.entities.filter((entity) => entity.tokens >= TWO_PHASE_SUGGEST_TOKENS).slice(0, 5)
  if (heavy.length > 0) {
    parts.push(`  - 超 128k token 的实体（先拆再写）：${heavy.map((entity) => `${entity.entity}（${entity.tokens}）`).join('、')}`)
  }
  return parts.join('\n')
}


/* ═══════════ 合并自 offpeak.mjs ═══════════ */
/**
 * DeepSeek 峰谷时段判定。
 *
 * 依据（可核查，不是猜测）：
 *   · 官方 API 计费说明：「周一至周五（不含中国法定节假日）的 09:00-12:00 与
 *     14:00-18:00 为高峰时段，其余时段（含周末与中国法定节假日全天）为空闲时段」。
 *   · 本机权威落点：`dsh-whale-widget` 内嵌了同一张价目表（其 `PEAK_HOURS = [[9,12],[14,18]]`），
 *     随发布版本更新，可作为交叉验证。
 *
 * 全部按**北京时间**（UTC+8）判定；本模块不依赖运行机器的本地时区。
 *
 * 2.1 搬家说明：判定逻辑与 2.0 `src/offpeak.mjs` **逐行一致**，只做了两件事：
 *   ① 去掉对 2.0 `Config` / `configSchema` 的依赖 —— 2.1 没有那个 Config 对象了。
 *      窗口与节假日表改由面板设置提供（`大肥鱼工作室/工作区/工作日志/settings.json`
 *      的 `peakWindows` / `holidays`，见 `src/panel/settings.mjs`），解析好后以
 *      `opts = { peakWindows, holidays }` 传进来；不传就用本文件的内置表。
 *   ② 新增 `statusForPanel()`：面板区域2 直接吃的那一格
 *      （当前是不是高峰 / 还剩多久变价），在 `offpeakCountdown()` 之上再补
 *      「周末 / 法定节假日全天低价」这个更细的口径。
 */

/** 北京时间相对 UTC 的固定偏移（小时）。 */
const BEIJING_OFFSET_HOURS = 8

/**
 * 默认高峰窗口（北京时间，[start, end) 小时，可含小数）。
 * 其余时段即低价时段。
 */
const DEFAULT_PEAK_WINDOWS = [
  [9, 12],
  [14, 18],
]

/**
 * 默认「低价时段」对外呈现窗口（北京时间，[起, 止] 小时，可含小数）。
 *
 * ⚠️ 单位是**小时的小数**，不是「时:分」两个整数：00:30 → 0.5，08:30 → 8.5。
 * 曾经写成 `[0, 30]` 造成「0 点到 30 点」覆盖全天，让一致性自检误报并与高峰窗冲突。
 *
 * 真实的低价时段是「除高峰以外的一切时段」；这里给的是**便于安排的连续深夜窗**。
 *
 * ⚠️ 它**不参与 `isPeak` 判定** —— 判高峰只看 `peakWindows` + 周末 + 节假日。
 * 它只有两个用途：① 一致性自检（不许与高峰窗重叠）；② 面板显示"当前生效"的窗口。
 * （2.1 不排定时任务，所以它不参与任何调度计算。）
 */
const DEFAULT_OFFPEAK_WINDOW = [
  [0.5, 8.5], // 00:30 – 08:30
]

/** 默认法定节假日（北京日期，YYYY-MM-DD → 全天低价）。2026 年安排。 */
const DEFAULT_HOLIDAYS = [
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07',
]

/** 把 epoch 毫秒换算成北京时间的日历分量。 */
function toBeijing(epochMs) {
  const shifted = new Date(epochMs + BEIJING_OFFSET_HOURS * 3600 * 1000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    /** 0=周日 … 6=周六 */
    weekday: shifted.getUTCDay(),
    /** 小时（含小数，按分钟精度） */
    hour: shifted.getUTCHours() + shifted.getUTCMinutes() / 60,
    /** YYYY-MM-DD */
    date: shifted.toISOString().slice(0, 10),
    hhmm: `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`,
  }
}

function inWindows(hour, windows) {
  for (const [start, end] of windows) {
    if (hour >= start && hour < end) return true
  }
  return false
}

/**
 * 判定某一时刻是否处于高峰时段。
 * @param {number} epochMs epoch 毫秒
 * @param {{ peakWindows?: number[][], holidays?: string[], weekendIsOffpeak?: boolean }} [opts]
 */
function isPeak(epochMs, opts = {}) {
  const {
    peakWindows = DEFAULT_PEAK_WINDOWS,
    holidays = DEFAULT_HOLIDAYS,
    weekendIsOffpeak = true,
  } = opts
  const bj = toBeijing(epochMs)
  if (weekendIsOffpeak && (bj.weekday === 0 || bj.weekday === 6)) return false
  if (holidays.includes(bj.date)) return false
  return inWindows(bj.hour, peakWindows)
}

/**
 * 计算从 epochMs 起的**下一个低价时段起点**。
 *
 * 逐 30 分钟向后探测（上限 14 天），返回第一个处于低价的时刻。
 * 上限内找不到就返回 null，由调用方降级处理。
 * @param {number} epochMs 起点（通常为「现在」）
 * @param {object} [opts] 同 isPeak
 * @returns {{ at: number, bj: ReturnType<typeof toBeijing> } | null}
 */
function nextOffpeakStart(epochMs, opts = {}) {
  const stepMs = 30 * 60 * 1000
  const limit = epochMs + 14 * 24 * 3600 * 1000
  for (let t = epochMs; t <= limit; t += stepMs) {
    if (!isPeak(t, opts)) return { at: t, bj: toBeijing(t) }
  }
  return null
}

/**
 * 当前时段的完整结论，供面板直接展示。
 * @param {number} nowMs 「现在」
 * @param {{ offpeakWindow?: number[][], peakWindows?: number[][], holidays?: string[] }} [opts]
 */
function offpeakStatus(nowMs, opts = {}) {
  const peak = isPeak(nowMs, opts)
  const bj = toBeijing(nowMs)
  // 目标时刻：高峰时等下一个低价窗口开启；**已经在低价时不能返回 null**，
  // 否则「设置定时任务」会在低价时段无法安排（曾经的真缺陷）。
  // 已在低价时给一个留出操作余量的近期时刻（默认 30 分钟后）。
  const leadMs = opts.scheduleLeadMs ?? 30 * 60 * 1000
  const next = peak
    ? nextOffpeakStart(nowMs, opts)
    : { at: nowMs + leadMs, bj: toBeijing(nowMs + leadMs) }
  const window = opts.offpeakWindow ?? DEFAULT_OFFPEAK_WINDOW
  return {
    /** 判定所用时区说明（固定北京时间，不随机器时区变化）。 */
    timezone: 'Asia/Shanghai (UTC+8)',
    now: { epochMs: nowMs, beijing: bj.hhmm, date: bj.date, weekday: bj.weekday },
    isPeak: peak,
    isOffpeak: !peak,
    /** 高峰/低价的界线说明，直接给用户看。 */
    peakWindows: opts.peakWindows ?? DEFAULT_PEAK_WINDOWS,
    /** 建议的连续深夜低价窗（用于面板显示）。 */
    suggestedOffpeakWindow: window,
    /** 建议的执行时刻（高峰=下个窗口开启；低价=留出余量的近期时刻）。 */
    nextOffpeakAt: next ? { epochMs: next.at, beijing: next.bj.hhmm, date: next.bj.date, alreadyOffpeak: !peak } : null,
    /** 数据来源与可信度，明确写出来避免误信。 */
    source: '官方 API 计费说明（高峰=工作日 09:00-12:00、14:00-18:00）；本机 dsh-whale-widget 内嵌同一价目表',
    note: peak
      ? '当前为高峰时段，LLM 调用按高峰价计费。'
      : '当前为低价时段（含周末与法定节假日全天）。',
  }
}

/**
 * 把「低价窗起点」渲染成人类可读时刻。
 * @param {{ at: number }} next
 */
function describeOffpeakAt(next) {
  if (!next) return '（14 天内未找到低价时段）'
  const bj = toBeijing(next.at)
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${bj.date}（${names[bj.weekday]}）${bj.hhmm}`
}

/**
 * 解析窗口配置字符串：`"9-12,14-18"` → `[[9,12],[14,18]]`。
 * 用字符串而不是嵌套数组作为配置格式，是为了让设置文件
 * （`大肥鱼工作室/工作区/工作日志/settings.json`）只用到最基本的字段类型
 * （string/number），换校验或换测试替身都不会因为缺数组校验而崩。
 * @param {string | number[][] | undefined} raw
 * @param {number[][]} fallback
 * @returns {number[][]}
 */
function parseWindows(raw, fallback = DEFAULT_PEAK_WINDOWS) {
  /**
   * ⚠️ 数组里的**字符串也要解析**（v1.6.4 修）。
   *
   * 以前这里是 `if (Array.isArray(raw)) return raw.length ? raw : fallback` ——
   * 直接把数组原样返回，于是设置项里那种 `['09:00-12:00']`（2.1 `src/panel/settings.mjs`
   * 的默认值与面板文案都是这个格式）被塞进 `inWindows()`，`hour >= '09:00'` 恒为 false：
   * **用户改高峰窗一个字都不生效，还不报错**。
   *
   * 这个函数是设置与判定**共用的唯一解析口径**，所以两种写法都要收：
   *   · `'0.5-8.5'` / `'00:30-08:30'`（字符串，逗号分隔多个）
   *   · `['09:00-12:00', '14:00-18:00']`（数组，元素是上面那种字符串）
   *   · `[[9, 12], [14, 18]]`（已经是小时数对，原样通过）
   */
  if (Array.isArray(raw)) {
    const pairs = raw
      .map((item) => (Array.isArray(item) ? item.map(Number) : parseWindowPart(String(item))))
      .filter((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n)))
    return pairs.length ? pairs : fallback
  }
  if (typeof raw !== 'string' || raw.trim() === '') return fallback
  const out = raw
    .split(',')
    .map((part) => parseWindowPart(part))
    .filter(Boolean)
  return out.length ? out : fallback
}

/**
 * 解析**一段**窗口写法 → `[start, end]` 小时数对（解析不了返回 null）。
 *
 * 同时认两种人类写法，因为两种都已经在用了：
 *   · `'0.5-8.5'`（十进制小时，`settings.json` 的写法）
 *   · `'00:30-08:30'` / `'09:00-12:00'`（`HH:MM`，设置注释与面板文案的写法）
 * 以前只认前者，面板却提示后者 —— 用户照提示填就被静默丢掉。
 */
function parseWindowPart(part) {
  const s = String(part).trim()
  const decimal = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/.exec(s)
  if (decimal) {
    const [a, b] = [Number(decimal[1]), Number(decimal[2])]
    return a >= 0 && a <= 24 && b >= 0 && b <= 24 ? [a, b] : null
  }
  const hhmm = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(s)
  if (hhmm) {
    const h1 = Number(hhmm[1]) + Number(hhmm[2]) / 60
    const h2 = Number(hhmm[3]) + Number(hhmm[4]) / 60
    return h1 >= 0 && h1 <= 24 && h2 >= 0 && h2 <= 24 ? [h1, h2] : null
  }
  return null
}

/**
 * 解析法定节假日配置：`"2026-01-01,2026-02-15"`；留空则用内置表。
 * @param {string | string[] | undefined} raw
 * @param {string[]} fallback
 * @returns {string[]}
 */
function parseHolidays(raw, fallback = DEFAULT_HOLIDAYS) {
  if (Array.isArray(raw)) return raw.length ? raw : fallback
  if (typeof raw !== 'string' || raw.trim() === '') return fallback
  const out = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
  return out.length ? out : fallback
}

/**
 * 计算**下一个峰谷切换时刻**：从 now 起，下一个「高峰↔低价」的边界。
 *
 * 用逐分钟步进而非解析求交点：这样周末、法定节假日、自定义窗口都自动正确，
 * 不必为每种组合单独推导边界公式。
 *
 * @param {number} nowMs
 * @param {object} [opts] 同 isPeak
 * @returns {{ at: number, bj: ReturnType<typeof toBeijing>, becomesPeak: boolean } | null}
 */
function nextPeakChangeAt(nowMs, opts = {}) {
  const stepMs = 60 * 1000
  const limit = nowMs + 8 * 24 * 3600 * 1000
  const before = isPeak(nowMs, opts)
  for (let t = nowMs + stepMs; t <= limit; t += stepMs) {
    if (isPeak(t, opts) !== before) {
      const bj = toBeijing(t)
      return { at: t, bj, becomesPeak: !before }
    }
  }
  return null
}

const STATE_LABEL = { peak: '高峰', offpeak: '低价' }

/**
 * 当前时段的完整倒计时信息，直接给面板展示。
 * @param {number} nowMs
 * @param {object} [opts]
 */
function offpeakCountdown(nowMs, opts = {}) {
  const current = isPeak(nowMs, opts) ? 'peak' : 'offpeak'
  const change = nextPeakChangeAt(nowMs, opts)
  if (!change) {
    return {
      currentState: current,
      currentLabel: STATE_LABEL[current],
      changeAt: null,
      remainMs: null,
      remainText: '—',
      nextState: null,
      nextStateLabel: null,
    }
  }
  const nextState = change.becomesPeak ? 'peak' : 'offpeak'
  const remainMs = Math.max(0, change.at - nowMs)
  return {
    currentState: current,
    currentLabel: STATE_LABEL[current],
    changeAt: change.at,
    changeBeijing: change.bj.hhmm,
    changeDate: change.bj.date,
    /** 当前时段还剩多久 */
    remainMs,
    remainText: formatDuration(remainMs),
    /** 下一个时段是什么 */
    nextState,
    nextStateLabel: STATE_LABEL[nextState],
    /** 「下一个低价区还有多久」：只在当前是高峰时有意义 */
    msToNextOffpeak: current === 'peak' ? remainMs : 0,
    msToNextOffpeakText: current === 'peak' ? formatDuration(remainMs) : '已经是低价区',
  }
}

/**
 * 把毫秒渲染成「1 小时 23 分」这种人类可读文本。
 * @param {number | null} ms
 */
function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h > 0) return `${h} 小时 ${m} 分`
  if (m > 0) return `${m} 分`
  return '不到 1 分'
}

/**
 * 一致性自检：对外呈现的低价窗不得与高峰窗重叠。
 * 这是防止「低价窗显示在高峰上」的硬护栏。
 * @param {number[][]} offpeakWindow
 * @param {number[][]} peakWindows
 * @returns {{ ok: boolean, conflict: number | null }}
 */
function assertConsistent(offpeakWindow = DEFAULT_OFFPEAK_WINDOW, peakWindows = DEFAULT_PEAK_WINDOWS) {
  const peaks = peakWindows ?? DEFAULT_PEAK_WINDOWS
  // 用**整数分钟**扫描，避免 h += 1/60 的浮点累加误差造成假重叠。
  for (let minute = 0; minute < 24 * 60; minute += 1) {
    const h = minute / 60
    if (inWindows(h, offpeakWindow) && inWindows(h, peaks)) {
      return { ok: false, conflict: h }
    }
  }
  return { ok: true, conflict: null }
}

/* ────────────────────────────────────────────────────────────────────────────
 * 面板入口（2.1 新增）：区域2 要的那一格。
 * ──────────────────────────────────────────────────────────────────────────── */

/** 面板话术里的时段名（`STATE_LABEL` 是「高峰/低价」短名，界面上要「高峰期/低价时段」）。 */
const PANEL_STATE_LABEL = { peak: '高峰期', offpeak: '低价时段' }

const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** epoch 毫秒 → 带 `+08:00` 的北京 ISO 时刻（不带毫秒，避免面板显示抖尾数）。 */
function beijingIso(epochMs) {
  const shifted = new Date(epochMs + BEIJING_OFFSET_HOURS * 3600 * 1000)
  return `${shifted.toISOString().slice(0, 19)}+08:00`
}

/**
 * 面板区域2 要的那一格。全部时间按**北京时间**判，不依赖运行机器时区。
 *
 * 和 `offpeakCountdown()` 的分工：那个给「当前时段 + 下一段是什么」，
 * 这个给「界面上那一行字」。`tone` 比 `isPeak` 细一档 —— 周末与法定节假日
 * 整天都是低价，面板该说「今天是周末，全天低价」，而不是假装「下一段高峰」。
 *
 * @param {{nowMs?: number, peakWindows?: any, holidays?: any}} args
 * @returns {{
 *   isPeak: boolean, tone: 'peak'|'offpeak'|'holiday'|'weekend',
 *   nowIso: string, hhmm: string, weekdayLabel: string,
 *   remainMs: number|null, changeAt: number|null,
 *   remainLabel: string,          // 人类可读：「2 小时 13 分」；拿不到变价时刻给 '—'
 *   nextStateLabel: string,       // 「高峰期」「低价时段」
 *   headline: string,             // 如「高峰期，还剩 1 小时 20 分」/「低价时段（半价），还剩 5 小时 40 分」
 *   canWait: boolean             // 低价 → true（建议现在跑）；高峰 → false（建议等）
 * }}
 */
function statusForPanel({ nowMs = Date.now(), peakWindows, holidays } = {}) {
  const opts = {
    peakWindows: peakWindows ?? DEFAULT_PEAK_WINDOWS,
    holidays: holidays ?? DEFAULT_HOLIDAYS,
  }
  const peak = isPeak(nowMs, opts)
  const bj = toBeijing(nowMs)
  const isWeekend = bj.weekday === 0 || bj.weekday === 6
  const isHoliday = opts.holidays.includes(bj.date)
  // 顺序有意义：节假日优先于周末（长假首日常落在周末），两者都不是高峰。
  const tone = peak ? 'peak' : isHoliday ? 'holiday' : isWeekend ? 'weekend' : 'offpeak'

  const change = nextPeakChangeAt(nowMs, opts)
  const changeAt = change ? change.at : null
  // 拿不到变价时刻时一律给 null / '—'，绝不让 NaN 漏进界面。
  const remainMs = changeAt === null ? null : Math.max(0, changeAt - nowMs)
  const remainLabel = remainMs === null ? '—' : formatDuration(remainMs)
  const nextStateLabel = change ? PANEL_STATE_LABEL[change.becomesPeak ? 'peak' : 'offpeak'] : '—'
  const changeSuffix = change ? `（下次变价 ${change.bj.date} ${change.bj.hhmm}）` : ''

  let headline
  if (peak) headline = `高峰期，还剩 ${remainLabel}`
  else if (tone === 'holiday') headline = `今天是法定节假日，全天低价${changeSuffix}`
  else if (tone === 'weekend') headline = `今天是周末，全天低价${changeSuffix}`
  else headline = `低价时段（半价），还剩 ${remainLabel}`

  return {
    isPeak: peak,
    tone,
    nowIso: beijingIso(nowMs),
    hhmm: bj.hhmm,
    weekdayLabel: WEEKDAY_LABEL[bj.weekday],
    remainMs,
    changeAt,
    remainLabel,
    nextStateLabel,
    headline,
    canWait: !peak,
  }
}


/* ═══════════ 合并自 inventory.mjs ═══════════ */
/**
 * 采集清单（inventory）——用在正式入库**之前**。
 *
 * 目的：把「这个文件是什么、疑似属于哪一层、依据是什么」摆出来给人核对，
 * 而不是让适配器悄悄替用户决定角色。所有结论都标为「疑似」并附判据。
 *
 * 2.1 搬家说明：逻辑与 2.0 **逐行一致**，只把相对 import 从 `./…` 改成 `../…`
 * （2.1 把它放在 `src/panel/` 下）。
 */







/** 疑似角色 */
const SUSPECT = Object.freeze({
  USER_MATERIAL: 'user-material', // 用户手写/提供的资料 → 基准层
  ASSISTANT_RESTATE: 'assistant-restate', // AI 扩写/整理 → 基准候选层
  CONVERSATION: 'conversation', // 已是对话记录 → 走对话分离
  REFERENCE_PRODUCT: 'reference-product', // 疑似历史产物（如已生成的世界观网页）
  UNKNOWN: 'unknown',
})

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.html', '.htm', '.log'])
const SESSION_EXT = new Set(['.zstd', '.jsonl'])

/**
 * 内容指纹：**与路径无关的身份**。
 *
 * 为什么需要它：引用台账原先只用绝对路径做 key。用户一旦把资料改名或移动
 * （本插件的「归位」自己就会把 `资料/` 改名成 `大肥鱼仓库/`），
 * 所有历史 key 立刻失效，面板会把老材料全标成「新增引用」，累计次数也断档。
 * 有了指纹，路径变了而内容没变的东西仍然认得出是同一个人。
 *
 * 大文件只取前 `FINGERPRINT_LIMIT` 字节再拼上文件大小 ——
 * 台账不是做完整性校验，够用来认「这是同一份东西」即可，不能为了它把 2MB 的文件整个读进内存。
 */
const FINGERPRINT_LIMIT = 64 * 1024 * 1024

function fingerprintOf(filePath) {
  try {
    const abs = path.resolve(filePath)
    const stat = fs.statSync(abs)
    const hash = createHash('sha256')
    if (stat.size <= FINGERPRINT_LIMIT) {
      hash.update(fs.readFileSync(abs))
    } else {
      const fd = fs.openSync(abs, 'r')
      try {
        const buf = Buffer.alloc(FINGERPRINT_LIMIT)
        const read = fs.readSync(fd, buf, 0, FINGERPRINT_LIMIT, 0)
        hash.update(buf.subarray(0, read))
      } finally {
        fs.closeSync(fd)
      }
    }
    hash.update(`|${stat.size}`)
    return `sha256:${hash.digest('hex').slice(0, 32)}`
  } catch {
    return null
  }
}

/** 采集一个候选文件的画像 */
function profileFile(filePath) {
  const abs = path.resolve(filePath)
  const stat = fs.statSync(abs)
  const name = path.basename(abs)
  const ext = path.extname(abs).toLowerCase()
  const reasons = []
  const warnings = []

  const base = {
    path: abs,
    name,
    bytes: stat.size,
    /** 路径无关的身份，供引用台账在改名/移动后仍能认出同一个来源 */
    fingerprint: fingerprintOf(abs),
    ext,
    lines: null,
    chars: null,
    mode: 'unknown',
    suspected: SUSPECT.UNKNOWN,
    confidence: 'low',
    reasons,
    warnings,
  }

  if (SESSION_EXT.has(ext)) {
    const { text, frames } = readTextAuto(abs)
    base.mode = 'dsh-session'
    base.lines = text.split('\n').filter(Boolean).length
    base.chars = text.length
    base.suspected = SUSPECT.CONVERSATION
    base.confidence = 'high'
    reasons.push(`DSH 会话日志（${frames} 个 zstd 帧），事件结构自带角色字段`)
    return base
  }

  if (ext === '.zip') {
    const entries = readZip(fs.readFileSync(abs))
    const hasSession = entries.some((e) => /(^|\/)session\.v\d+\.jsonl$/.test(e.name))
    base.mode = 'dsh-export-zip'
    base.suspected = hasSession ? SUSPECT.CONVERSATION : SUSPECT.UNKNOWN
    base.confidence = hasSession ? 'high' : 'low'
    reasons.push(
      `ZIP 含 ${entries.length} 个条目` + (hasSession ? '，其中含 session.vN.jsonl（角色显式，可直接采集）' : '，但不见会话日志'),
    )
    if (!hasSession) warnings.push('压缩包内没有 session.vN.jsonl，可能不是 DSH 导出的会话日志')
    return base
  }

  if (ext === '.docx' || ext === '.doc') {
    if (ext === '.doc') {
      base.mode = 'doc'
      warnings.push('旧版 .doc 二进制格式不支持，请另存为 .docx')
      return base
    }
    base.mode = 'docx'
    try {
      const { text, paragraphs } = extractDocxText(abs)
      base.chars = text.length
      base.lines = paragraphs
      reasons.push(`原生抽取 Word 正文：${paragraphs} 块 / ${text.length} 字`)
    } catch (error) {
      warnings.push(`Word 正文抽取失败：${error.message}`)
    }
    base.suspected = SUSPECT.UNKNOWN
    base.confidence = 'low'
    warnings.push('Word 文档的角色不可判定；请在清单里声明 role（混合内容可用 segments 按行号切分）')
    return base
  }

  if (!TEXT_EXT.has(ext)) {
    base.mode = 'unsupported'
    warnings.push(`不支持的扩展名 ${ext}`)
    return base
  }

  const { text, encoding } = readTextFile(abs)
  const isHtml = ext === '.html' || ext === '.htm'
  const body = isHtml ? null : text
  base.lines = text.split('\n').length
  base.chars = text.length
  if (encoding !== 'utf-8') reasons.push(`编码 ${encoding}`)

  if (isHtml) {
    base.mode = 'html'
    base.suspected = SUSPECT.REFERENCE_PRODUCT
    base.confidence = 'medium'
    reasons.push('HTML 页面：通常是已生成的世界观产物，而非对话输入')
    return base
  }

  const mode = detectMode(body)
  base.mode = mode

  // 判据一：角色标记（确定性）
  if (mode === 'marked') {
    base.suspected = SUSPECT.CONVERSATION
    base.confidence = 'high'
    reasons.push('含 ▶ USER / ▶ ASSISTANT 角色标记，角色可确定性判定')
    return base
  }

  /**
   * 判据一之二：**本插件自己的分享拆解产物**（2026-11-27 修）。
   *
   * 拆解器会把每一轮写成 `## #turn N [用户]` / `[AI]`，并在首行写
   * `# 分享链接（用户轮）` / `# 分享链接附件（AI 正文与推理）`。
   * 这些结构是**我们生成的**，不是"AI 写作风格"——旧判据三只看 Markdown 密度，
   * 于是把用户轮文件（15 个标题、0 个列表，密度 3.7）判成了 assistant-restate（AI 侧），
   * 用户确认后导出被权威性门禁挡住（真机上就是这么暴露的）。
   * 现在先认这两个标记，命中即 high 置信度返回，不再走密度推断。
   */
  if (/^#\s*分享链接（用户轮）/m.test(body) || /^##\s*#turn\s+\d+\s*\[用户\]/m.test(body)) {
    base.suspected = SUSPECT.USER_MATERIAL
    base.confidence = 'high'
    reasons.push('本插件的分享拆解产物（用户轮）：首行/轮次标记为「用户轮」或 [用户]')
    return base
  }
  if (/^#\s*分享链接附件/m.test(body) || /^##\s*#turn\s+\d+\s*\[AI\]/m.test(body)) {
    base.suspected = SUSPECT.ASSISTANT_RESTATE
    base.confidence = 'high'
    reasons.push('本插件的分享拆解产物（AI 侧）：首行/轮次标记为「分享链接附件」或 [AI]')
    return base
  }

  // 判据二：命名约定（待用户确认）
  if (/-附件(\.|$)/.test(name)) {
    base.suspected = SUSPECT.ASSISTANT_RESTATE
    base.confidence = 'medium'
    reasons.push('文件名以「-附件」结尾，按命名约定疑似 AI 扩写产物')
  }

  // 判据三：Markdown 结构密度（AI 生成文本的弱特征）。
  // 阈值从 3 提到 8：3/100 行几乎等于"正常分段的文章"，旧阈值把大量人工素材判成了 AI。
  const mdHeadings = (body.match(/^#{1,6}\s+\S/gm) ?? []).length
  const mdBullets = (body.match(/^\s*[-*]\s+\S/gm) ?? []).length
  const lineCount = base.lines || 1
  const mdDensity = ((mdHeadings + mdBullets) / lineCount) * 100
  if (mdDensity > 8) {
    reasons.push(`Markdown 结构密度 ${mdDensity.toFixed(1)}/100 行（${mdHeadings} 标题 + ${mdBullets} 列表项），偏 AI 生成特征`)
    if (base.suspected === SUSPECT.UNKNOWN) {
      base.suspected = SUSPECT.ASSISTANT_RESTATE
      base.confidence = 'low'
    } else if (base.suspected === SUSPECT.ASSISTANT_RESTATE) {
      base.confidence = 'medium-high'
    }
  }

  // 判据四：口语化/第一人称特征（用户手写素材的典型特征）
  const proseSignals = ['我们', '你可以', '如果', '是否', '那么', '比如说', '例如我', '我想']
  const proseHits = proseSignals.reduce((n, s) => n + countOccurrences(body.slice(0, 8000), s), 0)
  if (proseHits >= 5 && mdDensity <= 3) {
    reasons.push(`前 8000 字出现 ${proseHits} 处口语/设问表达，且几乎无 Markdown 结构，偏用户手写特征`)
    base.suspected = SUSPECT.USER_MATERIAL
    base.confidence = base.confidence === 'low' ? 'medium' : base.confidence
  }

  if (mode === 'share-copy') {
    base.warnings.push('分享页整页复制：角色边界需 agent/人工判定')
    base.confidence = 'low'
  }
  if (base.suspected === SUSPECT.UNKNOWN) {
    base.warnings.push('判据不足，需人工/agent 判定角色')
  }
  return base
}

function countOccurrences(haystack, needle) {
  let n = 0
  let i = 0
  for (;;) {
    const at = haystack.indexOf(needle, i)
    if (at < 0) break
    n += 1
    i = at + needle.length
  }
  return n
}

/** 采集清单：把候选来源逐个画像（目录自动展开成它下一层的文件） */
function inventorize(paths) {
  const files = paths.flatMap((p) => {
    const abs = path.resolve(p)
    const stat = fs.statSync(abs)
    if (!stat.isDirectory()) return [abs]
    return fs.readdirSync(abs).map((n) => path.join(abs, n)).filter((f) => fs.statSync(f).isFile())
  })
  return files.map(profileFile)
}

/** 渲染成 markdown 表，便于人核对与批注 */
function renderInventoryMarkdown(items, { title = '采集清单' } = {}) {
  const lines = [`# ${title}`, '', '> 结论均为**疑似**，请核对「疑似角色」列后再决定是否入库。', '']
  lines.push('| # | 文件 | 大小 | 行数 | 字符 | 形态 | 疑似角色 | 置信度 | 判据 |')
  lines.push('|---|---|---|---|---|---|---|---|---|')
  items.forEach((it, i) => {
    const reasons = it.reasons.concat(it.warnings.map((w) => `⚠ ${w}`)).join('；').replace(/\|/g, '\\|')
    lines.push(
      `| ${i + 1} | ${escapeCell(it.name)} | ${fmtBytes(it.bytes)} | ${it.lines ?? '-'} | ${it.chars ?? '-'} | ${it.mode} | ${it.suspected} | ${it.confidence} | ${reasons || '-'} |`,
    )
  })
  lines.push('')
  lines.push('## 汇总')
  const bySuspect = {}
  for (const it of items) bySuspect[it.suspected] = (bySuspect[it.suspected] ?? 0) + 1
  for (const [k, v] of Object.entries(bySuspect)) lines.push(`- ${k}: ${v}`)
  return lines.join('\n')
}

function escapeCell(s) {
  return String(s).replace(/\|/g, '\\|')
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}


export { BEIJING_OFFSET_HOURS, DEFAULT_HOLIDAYS, DEFAULT_OFFPEAK_WINDOW, DEFAULT_PANEL_SETTINGS, DEFAULT_PEAK_WINDOWS, DEFAULT_TASK_PROMPT, DRAFT_ADVICE_LABEL, DRAFT_LEDGER_FILE, FEATURE_COUPLING, HISTORY_FILE, HISTORY_MD_FILE, OVERSIZE_BYTES, PROMPT_TAGS, PROMPT_TAG_ORDER, SETTINGS_FILE, SUSPECT, TWO_PHASE_STRONG_TOKENS, TWO_PHASE_SUGGEST_TOKENS, assertConsistent, classifySelection, composePrompt, countEntryRefs, describeOffpeakAt, draftAdviceLine, effectiveWindows, findHistoryMatch, fingerprintOf, formatDuration, inventorize, isPeak, keyOf, loadHistory, loadPanelSettings, mergeIntoHistory, nextOffpeakStart, nextPeakChangeAt, offpeakCountdown, offpeakStatus, parseHolidays, parseWindows, profileFile, promptLibrary, renderHistoryMarkdown, renderInventoryMarkdown, saveHistory, savePanelSettings, scanDrafts, setSettingsStore, settingsContract, settingsPath, statusForPanel, toBeijing }
