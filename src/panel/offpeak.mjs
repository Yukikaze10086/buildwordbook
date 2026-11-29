// 峰谷时段判定（2026-11-27 从 panel-settings.mjs 拆出）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-panel-offpeak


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
export const BEIJING_OFFSET_HOURS = 8

/**
 * 默认高峰窗口（北京时间，[start, end) 小时，可含小数）。
 * 其余时段即低价时段。
 */
export const DEFAULT_PEAK_WINDOWS = [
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
export const DEFAULT_OFFPEAK_WINDOW = [
  [0.5, 8.5], // 00:30 – 08:30
]

/** 默认法定节假日（北京日期，YYYY-MM-DD → 全天低价）。2026 年安排。 */
export const DEFAULT_HOLIDAYS = [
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
export function toBeijing(epochMs) {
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

export function inWindows(hour, windows) {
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
export function isPeak(epochMs, opts = {}) {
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
export function nextOffpeakStart(epochMs, opts = {}) {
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
export function offpeakStatus(nowMs, opts = {}) {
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
export function describeOffpeakAt(next) {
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
export function parseWindows(raw, fallback = DEFAULT_PEAK_WINDOWS) {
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
export function parseWindowPart(part) {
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
export function parseHolidays(raw, fallback = DEFAULT_HOLIDAYS) {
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
export function nextPeakChangeAt(nowMs, opts = {}) {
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

export const STATE_LABEL = { peak: '高峰', offpeak: '低价' }

/**
 * 当前时段的完整倒计时信息，直接给面板展示。
 * @param {number} nowMs
 * @param {object} [opts]
 */
export function offpeakCountdown(nowMs, opts = {}) {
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
export function formatDuration(ms) {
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
export function assertConsistent(offpeakWindow = DEFAULT_OFFPEAK_WINDOW, peakWindows = DEFAULT_PEAK_WINDOWS) {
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
export const PANEL_STATE_LABEL = { peak: '高峰期', offpeak: '低价时段' }

export const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** epoch 毫秒 → 带 `+08:00` 的北京 ISO 时刻（不带毫秒，避免面板显示抖尾数）。 */
export function beijingIso(epochMs) {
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
export function statusForPanel({ nowMs = Date.now(), peakWindows, holidays } = {}) {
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

