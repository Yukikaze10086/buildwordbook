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
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PEAK_WINDOWS, DEFAULT_HOLIDAYS, parseWindows, parseHolidays } from './offpeak.mjs'
import { writeFeatures } from '../core/features.mjs'

export const SETTINGS_FILE = 'settings.json'

/**
 * **基础设置，默认全开**（用户 2026-11-25 的裁决）。
 *
 * `peakWindows` / `holidays` 留空 = 用内置的北京时间表（不是"没有高峰"）。
 */
export const DEFAULT_PANEL_SETTINGS = Object.freeze({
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
export const FEATURE_COUPLING = Object.freeze({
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
export function setSettingsStore(file) {
  SETTINGS_STORE = file || null
}

export function settingsPath(paths) {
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
export function loadPanelSettings(paths) {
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
export function savePanelSettings(paths, patch = {}) {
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
export function effectiveWindows(settings) {
  const fromSettings = Array.isArray(settings?.peakWindows) && settings.peakWindows.length > 0
  const peakWindows = fromSettings ? parseWindows(settings.peakWindows, DEFAULT_PEAK_WINDOWS) : DEFAULT_PEAK_WINDOWS
  const holidayFromSettings = Array.isArray(settings?.holidays) && settings.holidays.length > 0
  const holidays = holidayFromSettings ? parseHolidays(settings.holidays, DEFAULT_HOLIDAYS) : DEFAULT_HOLIDAYS
  return { peakWindows, holidays, fromSettings: fromSettings || holidayFromSettings }
}
