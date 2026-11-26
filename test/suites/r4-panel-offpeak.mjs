// R4-3：峰谷时段与计费窗口（2.1 从 2.0 搬回的 `src/panel-settings.mjs`）。
//
// 面板区域2 要回答三件事：现在是不是高峰 / 还剩多久变价 / 高峰期有多贵。
// 这支套件验前两件的**确定性部分**；第三件（`peakMultiplier`）在 `src/estimate.mjs`，
// 由计费那支套件覆盖，不在这儿重复。
//
// ⚠️ 全部用固定时间戳，一次 `Date.now()` 都不读：否则测试会在
//    09:00 / 12:00 / 14:00 / 18:00 四个边界上随机翻脸。
// ⚠️ 时间戳一律带 `+08:00` 写死北京日期，跟运行机器的本地时区无关
//    （这条正是「不依赖机器时区」的验法：用例的期望值与 TZ 环境变量无关）。
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const offpeak = await load('src/panel-settings.mjs')

const {
  BEIJING_OFFSET_HOURS,
  DEFAULT_PEAK_WINDOWS,
  DEFAULT_OFFPEAK_WINDOW,
  DEFAULT_HOLIDAYS,
  toBeijing,
  isPeak,
  nextOffpeakStart,
  offpeakStatus,
  describeOffpeakAt,
  parseWindows,
  parseHolidays,
  nextPeakChangeAt,
  offpeakCountdown,
  formatDuration,
  assertConsistent,
  statusForPanel,
} = offpeak

/** 北京某天某刻的 epoch 毫秒（偏移写死，不依赖机器时区）。 */
const bj = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+08:00`)
const HOUR = 3600 * 1000

/** 固定日历：2026-11-25 周三 / 11-26 周四 / 11-28 周六 / 11-30 周一；2026-10-01 周四且在节假日表里。 */
const WED = '2026-11-25'
const THU = '2026-11-26'
const SAT = '2026-11-28'
const MON = '2026-11-30'
const HOLIDAY = '2026-10-01'

const EXPECTED_EXPORTS = [
  'BEIJING_OFFSET_HOURS',
  'DEFAULT_PEAK_WINDOWS',
  'DEFAULT_OFFPEAK_WINDOW',
  'DEFAULT_HOLIDAYS',
  'toBeijing',
  'isPeak',
  'nextOffpeakStart',
  'offpeakStatus',
  'describeOffpeakAt',
  'parseWindows',
  'parseHolidays',
  'nextPeakChangeAt',
  'offpeakCountdown',
  'formatDuration',
  'assertConsistent',
  'statusForPanel',
]

export const suite = {
  name: 'r4/峰谷时段与计费窗口',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── 0. 导出清单：搬回来的东西一个不少，面板入口也在 ───────────── */
    {
      const missing = EXPECTED_EXPORTS.filter((key) => !(key in offpeak))
      t.eq(missing, [], '2.0 的 15 个导出 + statusForPanel 全在')
      t.eq(typeof statusForPanel, 'function', 'statusForPanel 是可调用函数')
      t.eq(typeof offpeak.assertConsistent, 'function', 'assertConsistent 已导出（不是内部函数）')
    }

    /* ── 1. 工作日的高峰窗口是 [start, end) ─────────────────────────── */
    {
      const at = (hhmm) => bj(WED, hhmm)

      t.ok(isPeak(at('10:00')), '工作日 10:00 是高峰')
      t.notOk(isPeak(at('12:00')), '12:00 整不是高峰（窗口右开）')
      t.notOk(isPeak(at('13:00')), '13:00 午间是低价')
      t.ok(isPeak(at('15:00')), '15:00 是高峰')
      t.notOk(isPeak(at('18:00')), '18:00 整不是高峰（窗口右开）')

      // 边界再钉四颗钉子：起点含、终点不含
      t.ok(isPeak(at('09:00')), '09:00 整是上午高峰起点（左闭）')
      t.notOk(isPeak(at('08:59')), '08:59 还在低价')
      t.ok(isPeak(at('11:59')), '11:59 仍在高峰')
      t.ok(isPeak(at('14:00')), '14:00 整是下午高峰起点（左闭）')
      t.ok(isPeak(at('17:59')), '17:59 仍在高峰')

      // 判定只认北京时间：10:00 北京 = 02:00 UTC
      const bjt = toBeijing(at('10:00'))
      t.eq(
        [bjt.year, bjt.month, bjt.day, bjt.weekday, bjt.hour, bjt.date, bjt.hhmm],
        [2026, 11, 25, 3, 10, '2026-11-25', '10:00'],
        'toBeijing 给出北京日历分量（周三且 hour=10，与机器时区无关）',
      )
      t.eq(BEIJING_OFFSET_HOURS, 8, '偏移固定 UTC+8')
      t.eq(DEFAULT_PEAK_WINDOWS, [[9, 12], [14, 18]], '默认高峰窗就是官方那两段')
    }

    /* ── 2. 周末与法定节假日：整天低价，tone 要分清是哪一种 ─────────── */
    {
      t.notOk(isPeak(bj(SAT, '10:00')), '周六 10:00 不是高峰')
      t.notOk(isPeak(bj(SAT, '15:00')), '周六 15:00 也不是高峰')
      const sunny = statusForPanel({ nowMs: bj(SAT, '10:00') })
      t.notOk(sunny.isPeak, '周末 isPeak=false')
      t.eq(sunny.tone, 'weekend', '周六 tone=weekend')
      t.eq(sunny.weekdayLabel, '周六', 'weekdayLabel=周六')
      t.includes(sunny.headline, '今天是周末，全天低价', '周末 headline 直说全天低价')

      t.includes(DEFAULT_HOLIDAYS, HOLIDAY, '2026-10-01 在内置节假日表里')
      t.notOk(isPeak(bj(HOLIDAY, '10:00')), '节假日 10:00 不是高峰')
      t.notOk(isPeak(bj(HOLIDAY, '15:00')), '节假日 15:00 也不是高峰')
      const fest = statusForPanel({ nowMs: bj(HOLIDAY, '10:00') })
      t.notOk(fest.isPeak, '节假日 isPeak=false')
      t.eq(fest.tone, 'holiday', '节假日 tone=holiday（不是 weekend）')
      t.eq(fest.weekdayLabel, '周四', '2026-10-01 是周四：节假日与周末不是一回事')
      t.includes(fest.headline, '今天是法定节假日，全天低价', '节假日 headline 直说全天低价')

      // 工作日的另一半：高峰 / 普通低价
      const peakish = statusForPanel({ nowMs: bj(WED, '10:00') })
      t.eq(peakish.tone, 'peak', '工作日 10:00 tone=peak')
      t.ok(peakish.isPeak, '工作日 10:00 isPeak=true')
      t.notOk(peakish.canWait, '高峰 canWait=false（建议等）')
      const midday = statusForPanel({ nowMs: bj(WED, '13:00') })
      t.eq(midday.tone, 'offpeak', '工作日 13:00 tone=offpeak（不是 weekend/holiday）')
      t.ok(midday.canWait, '低价 canWait=true（建议现在跑）')
      t.includes(midday.headline, '低价时段（半价）', '低价 headline 带「（半价）」')

      // 周末/节假日不该被说成「马上要涨」：canWait 仍为 true
      t.ok(sunny.canWait, '周末 canWait=true')
      t.ok(fest.canWait, '节假日 canWait=true')
    }

    /* ── 3. changeAt = 下一次变价的那一刻，remainMs = changeAt - now ── */
    {
      const now = bj(WED, '10:00')
      const noon = bj(WED, '12:00')

      const cd = offpeakCountdown(now)
      t.eq(cd.currentState, 'peak', '10:00 当前是高峰')
      t.eq(cd.changeAt, noon, '10:00 起算的变价时刻是当天 12:00（北京）')
      t.eq(cd.changeBeijing, '12:00', 'changeBeijing=12:00')
      t.eq(cd.changeDate, WED, 'changeDate=当天')
      t.eq(cd.remainMs, 2 * HOUR, '还剩 2 小时')
      t.eq(cd.nextState, 'offpeak', '下一段是低价')

      const panel = statusForPanel({ nowMs: now })
      t.eq(panel.changeAt, noon, 'statusForPanel 的 changeAt 也是当天 12:00')
      t.eq(panel.remainMs, panel.changeAt - now, 'remainMs === changeAt - now')
      t.eq(panel.remainLabel, '2 小时 0 分', 'remainLabel 人类可读')
      t.eq(panel.nextStateLabel, '低价时段', 'nextStateLabel=低价时段')
      t.eq(panel.headline, '高峰期，还剩 2 小时 0 分', 'headline 一句就能贴界面')

      // 其余三个方向的变价时刻
      t.eq(offpeakCountdown(bj(WED, '13:00')).changeAt, bj(WED, '14:00'), '13:00 → 14:00')
      t.eq(offpeakCountdown(bj(WED, '15:00')).changeAt, bj(WED, '18:00'), '15:00 → 18:00')
      t.eq(offpeakCountdown(bj(WED, '18:00')).changeAt, bj(THU, '09:00'), '18:00 → 次日 09:00（跨夜）')

      const change = nextPeakChangeAt(now)
      t.eq(change.at, noon, 'nextPeakChangeAt 口径一致')
      t.notOk(change.becomesPeak, '10:00 之后是变低价')
      t.eq(noon - now, 2 * HOUR, '固定时间戳自检：10:00→12:00 正好 2 小时')

      // 周末整段跳过：下一个变价是周一 09:00，而不是「下一段高峰马上到」
      const satNow = bj(SAT, '10:00')
      const sat = statusForPanel({ nowMs: satNow })
      t.eq(sat.changeAt, bj(MON, '09:00'), '周六的下一次变价是周一 09:00')
      t.eq(sat.remainMs, sat.changeAt - satNow, '周末 remainMs 仍 === changeAt - now')
      t.eq(sat.nextStateLabel, '高峰期', '周末之后才涨回高峰')
      t.includes(sat.headline, '下次变价 2026-11-30 09:00', '周末 headline 给出确切变价时刻')

      // 低价时段的小工具（面板提示「现在跑」的那句）
      const off = offpeakStatus(bj(WED, '13:00'))
      t.notOk(off.isPeak, 'offpeakStatus 13:00 不是高峰')
      t.eq(off.nextOffpeakAt.epochMs, bj(WED, '13:00') + 30 * 60 * 1000, '低价时给 30 分钟余量而不是 null')
      const peakStatus = offpeakStatus(now)
      t.eq(peakStatus.nextOffpeakAt.epochMs, noon, '高峰时指向下一个低价窗起点')
      t.eq(nextOffpeakStart(now).at, noon, 'nextOffpeakStart 同上')
      t.eq(describeOffpeakAt({ at: noon }), '2026-11-25（周三）12:00', 'describeOffpeakAt 渲染成人话')
      t.eq(describeOffpeakAt(null), '（14 天内未找到低价时段）', 'describeOffpeakAt 的空值兜底')
    }

    /* ── 4. 配置解析：两种窗口写法都认，节假日空值回落内置表 ────────── */
    {
      t.eq(parseWindows(['09:00-12:00', '14:00-18:00']), [[9, 12], [14, 18]], "认 ['09:00-12:00','14:00-18:00']")
      t.eq(parseWindows([[9, 12], [14, 18]]), [[9, 12], [14, 18]], '认 [[9,12],[14,18]]')
      t.eq(parseWindows('9-12,14-18'), [[9, 12], [14, 18]], "认字符串 '9-12,14-18'")
      t.eq(parseWindows('00:30-08:30'), [[0.5, 8.5]], '认小数换算：00:30-08:30 → [0.5,8.5]')
      t.eq(parseWindows(undefined), DEFAULT_PEAK_WINDOWS, 'undefined 回落内置高峰窗')
      t.eq(parseWindows([]), DEFAULT_PEAK_WINDOWS, '空数组回落内置高峰窗')
      t.eq(parseWindows('乱写'), DEFAULT_PEAK_WINDOWS, '解析不出的字符串回落内置窗（不静默丢空）')
      t.eq(parseWindows(['25:00-26:00']), DEFAULT_PEAK_WINDOWS, '越界小时被丢掉 → 回落')

      // 解析结果真的会被 isPeak 用上（这是 v1.6.4 那个「改了不生效」缺陷的回归位）
      const night = parseWindows(['20:00-22:00'])
      t.notOk(isPeak(bj(WED, '10:00'), { peakWindows: night }), '自定义窗口生效：10:00 不再是高峰')
      t.ok(isPeak(bj(WED, '21:00'), { peakWindows: night }), '自定义窗口生效：21:00 变高峰')

      t.eq(parseHolidays(['2026-01-01']), ['2026-01-01'], "认 ['2026-01-01']")
      t.eq(parseHolidays('2026-01-01,2026-02-15'), ['2026-01-01', '2026-02-15'], '认逗号分隔字符串')
      t.eq(parseHolidays(undefined), DEFAULT_HOLIDAYS, 'undefined 回落内置节假日表')
      t.eq(parseHolidays([]), DEFAULT_HOLIDAYS, '空数组回落内置节假日表')
      t.eq(parseHolidays(''), DEFAULT_HOLIDAYS, '空字符串回落内置节假日表')
      t.eq(parseHolidays('不是日期'), DEFAULT_HOLIDAYS, '非法格式被丢掉 → 回落')
      t.notOk(isPeak(bj(THU, '10:00'), { holidays: ['2026-11-26'] }), '自定义节假日能把工作日整段降为低价')
      t.eq(DEFAULT_OFFPEAK_WINDOW, [[0.5, 8.5]], '默认低价窗是 00:30-08:30（小数小时）')
    }

    /* ── 5. formatDuration：正常字样，绝不漏 NaN/undefined ──────────── */
    {
      t.eq(formatDuration(0), '不到 1 分', 'formatDuration(0)')
      t.eq(formatDuration(61_000), '1 分', 'formatDuration(61_000)')
      t.eq(formatDuration(3_600_000 * 2 + 60_000), '2 小时 1 分', 'formatDuration(2h1m)')
      t.eq(formatDuration(null), '—', 'formatDuration(null) 给 —')
      t.eq(formatDuration(NaN), '—', 'formatDuration(NaN) 给 —')
      t.eq(formatDuration(undefined), '—', 'formatDuration(undefined) 给 —')

      for (const ms of [0, 45_000, 61_000, 90_000, 3_600_000 * 2 + 60_000, -5_000, null, NaN]) {
        const text = formatDuration(ms)
        t.eq(typeof text, 'string', `formatDuration(${String(ms)}) 回字符串`)
        t.notOk(/NaN|undefined|null/.test(text), `formatDuration(${String(ms)}) 不漏 NaN/undefined`)
        t.match(text, /^(—|不到 1 分|\d+ 分|\d+ 小时 \d+ 分)$/, `formatDuration(${String(ms)}) 字样正常`)
      }
    }

    /* ── 6. assertConsistent：默认不冲突，重叠要报出来 ─────────────── */
    {
      t.eq(assertConsistent([], DEFAULT_PEAK_WINDOWS), { ok: true, conflict: null }, '空低价窗：不抛错、不冲突')
      t.eq(assertConsistent(), { ok: true, conflict: null }, '默认低价窗与默认高峰窗不重叠')
      t.eq(assertConsistent(DEFAULT_OFFPEAK_WINDOW, DEFAULT_PEAK_WINDOWS), { ok: true, conflict: null }, '显式传默认值也不冲突')

      const bad = assertConsistent([[9, 13]], DEFAULT_PEAK_WINDOWS)
      t.eq(bad.ok, false, '重叠窗口要报出来')
      t.eq(bad.conflict, 9, '冲突点报 09:00')
      t.eq(assertConsistent([[11.5, 12.5]], DEFAULT_PEAK_WINDOWS), { ok: false, conflict: 11.5 }, '半小时精度也查得出重叠')
      t.eq(Object.keys(assertConsistent()).sort(), ['conflict', 'ok'], '返回形状稳定 { ok, conflict }')
    }
  },
}
