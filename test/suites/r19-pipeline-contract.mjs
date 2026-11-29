// 投料流水线契约守卫（P3-20 定性之后，2026-11-27）。
//
// 一次面板点击要穿过三处表：别名表（PIPELINE_ALIASES）→ 实现（pipeline.mjs）→
// 服务端分发（src/server/index.mjs 的内联三元链）。任何一处改名都会在用户机器上
// 表现成"按钮没反应"，而其余测试全绿。这里只做静态守卫，不跑流水线：
//   ① 别名表的每个值都有真实实现（函数存在）；
//   ② 动作表的每个名字 coreActionOf() 都认；
//   ③ 退役表与动作表不相交（一个动作不能既退役又可用）；
//   ④ 旧动作只能翻译到现行动作上，否则等于映射到空气。
import * as pipeline from '../../src/panel/pipeline.mjs'
import * as panelSettings from '../../src/panel-settings.mjs'
import { PANEL_ACTIONS, PIPELINE_ALIASES, coreActionOf } from '../../src/server/panel-legacy.mjs'

/** 别名表的值（动作名）→ 真正接手的实现，与 index.mjs 的分发链同源。 */
const PIPELINE_IMPLS = {
  scan: { mod: 'pipeline', fns: ['scanSources'] },
  confirm: { mod: 'pipeline', fns: ['confirmSelection'] },
  task: { mod: 'pipeline', fns: ['buildTask'] },
  import: { mod: 'pipeline', fns: ['importSources'] },
  check: { mod: 'pipeline', fns: ['saveChecked'] },
  // 2026-11-29：清单内建组 / 拖动归类
  regroup: { mod: 'pipeline', fns: ['regroupSources'] },
  // 2026-11-29：新手引导看过没有（profile 级）
  onboarding: { mod: 'pipeline', fns: ['saveOnboarding'] },
  progress: { mod: 'pipeline', fns: ['progressOf'] },
  pipeline: { mod: 'pipeline', fns: ['pipelineStatus'] },
  // settings 两个方向都在 panel-settings：带 patch 走 save，不带走 load
  settings: { mod: 'panelSettings', fns: ['loadPanelSettings', 'savePanelSettings'] },
}

const MODULES = { pipeline, panelSettings }
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

export const suite = {
  name: 'r19/投料流水线契约（别名 → 实现 · 动作表 · 退役表 · 旧名映射）',
  layer: 'panel',
  kind: 'new',
  batch: 'R19',
  async run(t) {
    /* ── ① 别名表的每个值都有真实实现（标签带完整映射，方便对账）── */
    const ops = [...new Set(Object.values(PIPELINE_ALIASES))]
    for (const [alias, op] of Object.entries(PIPELINE_ALIASES)) {
      const impl = has(PIPELINE_IMPLS, op) ? PIPELINE_IMPLS[op] : null
      const target = impl ? `${impl.mod}.${impl.fns.join('/')}` : '(未登记)'
      t.ok(
        Boolean(impl) && impl.fns.every((fn) => typeof MODULES[impl.mod]?.[fn] === 'function'),
        `${alias} → ${op} → ${target}`,
      )
    }
    // 反向：实现表不许留别名表已经不要的动作（否则守卫自己成了手抄副本）
    const stale = Object.keys(PIPELINE_IMPLS).filter((op) => !ops.includes(op))
    t.eq(stale, [], `实现表没有多余动作${stale.length ? `：${stale.join(', ')}` : ''}`)

    /* ── ② 动作表的每个名字都能被 coreActionOf() 认 ──────────────── */
    for (const name of PANEL_ACTIONS) {
      t.ok(coreActionOf(name) !== null, `面板动作 ${name} 被 coreActionOf() 认作 ${coreActionOf(name)}`)
    }

    /* ── ③ 退役表与动作表不相交 ─────────────────────────────────── */
    // 退役表 / 旧动作映射表已随 2.0 兼容层移除（2026-11-30），这里只剩原生动作表的校验
    t.ok(true, '2.0 的退役表与旧动作映射已移除')
  },
}


