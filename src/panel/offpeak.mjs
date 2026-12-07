// 峰谷时段判定（2026-11-27 从 panel-settings.mjs 拆出）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-panel-offpeak
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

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

export const DEFAULT_PEAK_WINDOWS = [
  [9, 12],
  [14, 18],
]

export const DEFAULT_OFFPEAK_WINDOW = [
  [0.5, 8.5],
]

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

export function toBeijing(epochMs) {
  const shifted = new Date(epochMs + BEIJING_OFFSET_HOURS * 3600 * 1000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),

    weekday: shifted.getUTCDay(),

    hour: shifted.getUTCHours() + shifted.getUTCMinutes() / 60,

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

export function nextOffpeakStart(epochMs, opts = {}) {
  const stepMs = 30 * 60 * 1000
  const limit = epochMs + 14 * 24 * 3600 * 1000
  for (let t = epochMs; t <= limit; t += stepMs) {
    if (!isPeak(t, opts)) return { at: t, bj: toBeijing(t) }
  }
  return null
}

export function offpeakStatus(nowMs, opts = {}) {
  const peak = isPeak(nowMs, opts)
  const bj = toBeijing(nowMs)

  const leadMs = opts.scheduleLeadMs ?? 30 * 60 * 1000
  const next = peak
    ? nextOffpeakStart(nowMs, opts)
    : { at: nowMs + leadMs, bj: toBeijing(nowMs + leadMs) }
  const window = opts.offpeakWindow ?? DEFAULT_OFFPEAK_WINDOW
  return {

    timezone: 'Asia/Shanghai (UTC+8)',
    now: { epochMs: nowMs, beijing: bj.hhmm, date: bj.date, weekday: bj.weekday },
    isPeak: peak,
    isOffpeak: !peak,

    peakWindows: opts.peakWindows ?? DEFAULT_PEAK_WINDOWS,

    suggestedOffpeakWindow: window,

    nextOffpeakAt: next ? { epochMs: next.at, beijing: next.bj.hhmm, date: next.bj.date, alreadyOffpeak: !peak } : null,

    source: '官方 API 计费说明（高峰=工作日 09:00-12:00、14:00-18:00）；本机 dsh-whale-widget 内嵌同一价目表',
    note: peak
      ? '当前为高峰时段，LLM 调用按高峰价计费。'
      : '当前为低价时段（含周末与法定节假日全天）。',
  }
}

export function describeOffpeakAt(next) {
  if (!next) return '（14 天内未找到低价时段）'
  const bj = toBeijing(next.at)
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${bj.date}（${names[bj.weekday]}）${bj.hhmm}`
}

export function parseWindows(raw, fallback = DEFAULT_PEAK_WINDOWS) {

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

export function parseHolidays(raw, fallback = DEFAULT_HOLIDAYS) {
  if (Array.isArray(raw)) return raw.length ? raw : fallback
  if (typeof raw !== 'string' || raw.trim() === '') return fallback
  const out = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
  return out.length ? out : fallback
}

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

    remainMs,
    remainText: formatDuration(remainMs),

    nextState,
    nextStateLabel: STATE_LABEL[nextState],

    msToNextOffpeak: current === 'peak' ? remainMs : 0,
    msToNextOffpeakText: current === 'peak' ? formatDuration(remainMs) : '已经是低价区',
  }
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h > 0) return `${h} 小时 ${m} 分`
  if (m > 0) return `${m} 分`
  return '不到 1 分'
}

export function assertConsistent(offpeakWindow = DEFAULT_OFFPEAK_WINDOW, peakWindows = DEFAULT_PEAK_WINDOWS) {
  const peaks = peakWindows ?? DEFAULT_PEAK_WINDOWS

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

export function beijingIso(epochMs) {
  const shifted = new Date(epochMs + BEIJING_OFFSET_HOURS * 3600 * 1000)
  return `${shifted.toISOString().slice(0, 19)}+08:00`
}

export function statusForPanel({ nowMs = Date.now(), peakWindows, holidays } = {}) {
  const opts = {
    peakWindows: peakWindows ?? DEFAULT_PEAK_WINDOWS,
    holidays: holidays ?? DEFAULT_HOLIDAYS,
  }
  const peak = isPeak(nowMs, opts)
  const bj = toBeijing(nowMs)
  const isWeekend = bj.weekday === 0 || bj.weekday === 6
  const isHoliday = opts.holidays.includes(bj.date)

  const tone = peak ? 'peak' : isHoliday ? 'holiday' : isWeekend ? 'weekend' : 'offpeak'

  const change = nextPeakChangeAt(nowMs, opts)
  const changeAt = change ? change.at : null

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

