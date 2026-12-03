// panel-settings.mjs —— 由以下模块合并而成（2026-11-27 结构收敛）：
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-panel-settings


import { fileURLToPath } from 'node:url'
import { writeFeatures } from './core/features.mjs'
import { assertDataDirSafe } from './core/control-plane.mjs'
import { looksLikeLocator, parseBody, parseLocator } from './shortdoc.mjs'
import { estimateTokens } from './estimate.mjs'
import { createHash } from 'node:crypto'
import { detectMode, extractDocxText, readTextFile } from './adapters/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { escapeCell, fmtBytes, readTextAuto, readZip } from './util/index.mjs'
import { BEIJING_OFFSET_HOURS, DEFAULT_HOLIDAYS, DEFAULT_OFFPEAK_WINDOW, DEFAULT_PEAK_WINDOWS, PANEL_STATE_LABEL, STATE_LABEL, WEEKDAY_LABEL, assertConsistent, beijingIso, describeOffpeakAt, formatDuration, inWindows, isPeak, nextOffpeakStart, nextPeakChangeAt, offpeakCountdown, offpeakStatus, parseHolidays, parseWindowPart, parseWindows, statusForPanel, toBeijing } from './panel/offpeak.mjs'

/* ═══════════ 合并自 settings.mjs ═══════════ */
// 面板设置（与「功能开关」分开的两件事）。
//
// 分界：
//   · `工作日志/features.json`（`src/core/features.mjs`）= **能力开关**：关掉之后 agent 也调不到，
//     回 `FEATURE_DISABLED`。这是「高级功能」（思维导图 / 知识图谱 / 设定演变 …）。
//   · `工作日志/settings.json`（本文件）= **面板行为**：警告、工作日志、自动打开文件夹、
//     时段窗口。它只影响面板怎么提醒、怎么写日志，不影响工具能不能用。
//
// 为什么分开：把"要不要提醒你高峰"和"agent 能不能调 wb_export_mindmap"塞进同一个文件，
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
  /**
   * 生成工作日志（引用历史.md / 来源核对表.md / 任务书.md）
   *
   * ⚠️ **预留，未接线**（2026-11-27 核对全仓）：这个键存得下、也回得出去，但没有任何
   * 消费者 —— 那三份文件是投料流水线（`confirmSelection` / `buildTask`）**无条件**写出的
   * 审计与交付物，不是"可关的日志"；面板里也还没有一块「工作日志」渲染区可供它开关。
   * 所以在接上之前，用户改它不会看到任何效果（不是 bug，是还没接）。
   * 保留键本身仍有意义：2.0 的面板配置整份搬过来时，丢掉键等于把用户的设置清空。
   */
  logs: true,
  /**
   * 成品生成后自动打开所在文件夹（2.0 是固定 3 秒后打开，这里做成可关）
   *
   * 消费者：`client.js` 的 `openFolderSoon()` —— 关掉时只提示"已生成"，不弹资源管理器。
   */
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
  twoPhase: true,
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
  if (SETTINGS_STORE) {
    // C7（2026-12-03）：设置文件同样不能落在工作区 —— 里面有开关，还会联动写 features.json
    if (paths?.cwd) {
      assertDataDirSafe({ dataDir: path.dirname(SETTINGS_STORE), roots: [paths.cwd], label: '面板设置（panel-settings.json）' })
    }
    return SETTINGS_STORE
  }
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
  const coupled = changed.filter((key) => Object.prototype.hasOwnProperty.call(FEATURE_COUPLING, key))
  let features = null
  if (coupled.length > 0) {
    const patchFeatures = {}
    for (const settingKey of coupled) patchFeatures[FEATURE_COUPLING[settingKey]] = next[settingKey] === true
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

/**
 * 默认修饰提示词（用户不填时注入任务书的那段）。
 * 写得短、可执行、不空喊：它只回答"这本文书要什么风格与颗粒度"。
 */
const DEFAULT_TASK_PROMPT = [
  '这本文书是给**读者查阅**用的设定集，不是剧情小说。',
  '优先把规则、边界、代价写清楚：一条设定要能被另一条设定引用而不矛盾。',
  '专有名词一旦定下就统一口径（人名、地名、术语都不换写法）。',
  '没有来源支持的内容一律进「AI 补充」，不要混进「用户原文」。',
  '按任务书的流程与口径执行；实在无法如实处理就停下说明原因，不要改写用户原文。',
].join('\n')

/**
 * 「诚实与工具纪律」——任务书里的一节，**不**进用户复制的那段指令。
 *
 * 为什么分开：用户要复制到对话里的那段执行指令必须清爽（能被一眼看懂、能念出来）；
 * 这些是插件侧的硬约束，属于任务书（工作区里的文件），agent 照着敲就行，用户不需要记住。
 */
function honestyContract() {
  return [
    '**改写或省略必须可见**：删/改了原文就在条目里加一行 `未收录：…`，写清删了什么。回执与 `wb_validate` 会按被引用区间的数值 / 引语 / 感官词核对（`FIDELITY_GAP`、`NO_OMISSION_NOTE`）；强制档下覆盖率低于 60% 又不申报，`wb_write` 直接拒写（`FIDELITY_LOSS`）。',
    '**能用 DSH 原生工具就别用 wb_\\***（2026-11-30 收敛）：勘察语料用 `glob` / `grep` / `read`（`read` 自带行号，与 `wb_sources` 的文本行号一致）；**只有 docx / html 这类二进制来源**才用 `wb_sources{action:"text",path}`（行号以它为准，自己转文本得到的行号与插件不一致，引用就是伪溯源）。写笔记用 `write`，要人拍板用 `ask_user_question` —— 别为这些开 wb_* 或 shell。',
    '**少打断用户**：宿主 shell 不可用（沙箱后端起不来）时不要申请升级审批——直接换 `read` / `glob` / `grep` / `wb_*`；需要文件信息先看工具回执里已有的字段，不要为了"看一眼"二次申请。',
    '**拒绝是允许的终态**：无法如实处理时，停下来说明 `REFUSED + 原因`，或把原文原样归入「其他」并在对话里告知用户。**不允许**把用户原文换成另一种口径后当作完成——那会让整本书失去置信度。',
  ]
}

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
      ? '**先拆解再生成（强制）**：先用 `wb_draft_write` 把来源拆成「一条设定一份草稿」（正文写清 `来源路径#行区间`），再用 `wb_draft_read{entity:"…"}` 只取该实体碎片聚合。'
      : '**直接生成**：按来源直接写条目；声明「用户原文」时仍做保真核对。',
  )
  lines.push(settings.mindmap === true ? '收尾跑 `wb_export_mindmap{format:"html"}` 出思维导图。' : '本次不出思维导图。')
  if (settings.graph === true) lines.push('收尾跑 `wb_graph_link{action:"link"}` 补关系，再 `wb_export_graph{action:"export"}` 出图谱。')
  if (settings.evolution === true) lines.push('有明确时间戳的条目，跑 `wb_lineage{sid}` 出演变时间线。')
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


export { BEIJING_OFFSET_HOURS, DEFAULT_HOLIDAYS, DEFAULT_OFFPEAK_WINDOW, DEFAULT_PANEL_SETTINGS, DEFAULT_PEAK_WINDOWS, DEFAULT_TASK_PROMPT, DRAFT_ADVICE_LABEL, DRAFT_LEDGER_FILE, FEATURE_COUPLING, HISTORY_FILE, HISTORY_MD_FILE, OVERSIZE_BYTES, PROMPT_TAGS, PROMPT_TAG_ORDER, SETTINGS_FILE, SUSPECT, TWO_PHASE_STRONG_TOKENS, TWO_PHASE_SUGGEST_TOKENS, assertConsistent, classifySelection, composePrompt, countEntryRefs, describeOffpeakAt, draftAdviceLine, effectiveWindows, findHistoryMatch, fingerprintOf, formatDuration, honestyContract, inventorize, isPeak, keyOf, loadHistory, loadPanelSettings, mergeIntoHistory, nextOffpeakStart, nextPeakChangeAt, offpeakCountdown, offpeakStatus, parseHolidays, parseWindows, profileFile, promptLibrary, renderHistoryMarkdown, renderInventoryMarkdown, saveHistory, savePanelSettings, scanDrafts, setSettingsStore, settingsContract, settingsPath, statusForPanel, toBeijing }


