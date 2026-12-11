// 世界书助手 —— 浏览器半包（右侧栏页签）：三块流程（载入 / 校验 / 产出）+ 四张设置卡。
// 设计说明与版本差异见 docs/代码解析.md#client
// 可改：面板内部实现（渲染 / 样式 / 交互）—— 改完必须 bump 下一行的 CLIENT_BUILD，否则用户浏览器跑旧面板。
// 不可改：面板动作名（/api/worldbook 的 action）、`data-wb-*` 属性、CSS 类名里被测试断言的那批（见 r6/r14）。
window.__ModuleLoader__.load({
  id: 'dsh-buildwordbook',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    let LOCALE_CTX = null
    const tr = (zh, en) => {
      try {
        const resolve = LOCALE_CTX && LOCALE_CTX.locale && LOCALE_CTX.locale.resolveText
        if (typeof resolve === 'function') return LOCALE_CTX.locale.resolveText({ zh: zh, en: en })
      } catch {

      }
      return zh
    }

    const ROUTE = 'api/worldbook'
    function apiTargets() {
      const out = []
      const push = (url) => {
        const value = String(url == null ? '' : url).trim()
        if (value && out.indexOf(value) < 0) out.push(value)
      }
      const trimSlash = (text) => {
        let end = text.length
        while (end > 0 && (text[end - 1] === '/' || text[end - 1] === ' ')) end -= 1
        return text.slice(0, end)
      }
      const looksLikeBase = (key) => {
        const lower = String(key).toLowerCase()
        const words = ['api', 'base', 'origin', 'host', 'server', 'gateway', 'url', 'endpoint']
        for (const word of words) if (lower.indexOf(word) >= 0) return true
        return false
      }
      const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 4 || out.length >= 2) return
        for (const key of Object.keys(node)) {
          if (out.length >= 2) return
          const value = node[key]
          if (typeof value === 'string' && value.slice(0, 7) === 'http://' && looksLikeBase(key)) {
            push(trimSlash(value) + '/api/worldbook')
          } else if (typeof value === 'string' && value.slice(0, 8) === 'https://' && looksLikeBase(key)) {
            push(trimSlash(value) + '/api/worldbook')
          } else if (value && typeof value === 'object') {
            visit(value, depth + 1)
          }
        }
      }
      try {
        visit(typeof window !== 'undefined' ? window.__DSH_BOOT__ : null, 0)
      } catch {

      }
      try {
        push(new URL('/api/worldbook', window.location.origin).toString())
      } catch {

      }
      push(ROUTE)
      return out
    }
    const TAB_SLOT = 'sidebar.right.pane.tab'
    const TITLE_SLOT = 'sidebar.right.pane.tab.title'
    const TAB_ID = 'buildwordbook/pane'
    const TAB_KIND = 'worldbook'

    const BASE_NAME = '世界书助手'

    const CLIENT_BUILD = '2026-12-07.5'

    const PHASE_LABEL = {
      idle: '未开始',
      workspace_ready: '工作区就绪',
      inventory_ready: '待确认清单已生成',
      confirmed: '已确认来源',
      task_ready: '任务书已生成',
    }

    const COPY_LAUNCH = 'launch'

const COPY_VERIFY = 'verify'

const LAST_FAIL_KEY = 'buildwordbook:last-fail'

function readLocalJson(key, fallback) {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem?.(key) : null
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

const ONBOARD_KEY = 'buildwordbook:onboarded'
function readOnboardFlag() {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem?.(ONBOARD_KEY) === '1'
  } catch {
    return false
  }
}
function markOnboardFlag() {
  try {
    window.localStorage?.setItem?.(ONBOARD_KEY, '1')
  } catch {

  }
}

const SPLASH_KEY = 'buildwordbook:splash'
const SPLASH_VERSION = '2026-12-07.5'
/**
 * 开屏语言：真实浏览器里随机；测试/无 crypto 的环境固定中文（保证渲染断言确定）。
 * 想固定看某一页：控制台执行 `window.__WB_SPLASH_LANG__ = 'en'` 后刷新。
 */
function pickSplashLang() {
  try {
    const forced = window?.__WB_SPLASH_LANG__
    if (forced === 'zh' || forced === 'en') return forced
    if (window?.crypto && typeof window.crypto.getRandomValues === 'function') return Math.random() < 0.5 ? 'zh' : 'en'
  } catch {
    /* 拿不到 window 就按中文 */
  }
  return 'zh'
}
function readSplashFlag() {
  try {
    return typeof window !== 'undefined' ? window.localStorage?.getItem?.(SPLASH_KEY) : null
  } catch {
    return null
  }
}
function markSplashFlag() {
  try {
    window.localStorage?.setItem?.(SPLASH_KEY, SPLASH_VERSION)
  } catch {

  }
}

function explainStaleAction(text) {
  const message = String(text ?? '')
  if (!message.includes('未知的面板动作')) return text
  return `${message} —— 面板已更新、插件服务端还是启动时加载的旧代码：**重启 DSH（或重载插件）**后才认这个动作；这不是操作失误。`
}

const ONBOARD_STEPS = [
  {
    key: 'import',
    emoji: '📥',
    title: '导入',
    tip: '先把料交给我',
    lead: '嗨～第一步最简单：把资料放进来，我负责把它们变成一本书。',
    bullets: [
      '资料放 `大肥鱼仓库/<组>/投递/`（默认组是 `大肥鱼仓库/未分组/投递/`）；链接写进同组 `分享链接/链接清单.txt`，一行一个。',
      '也可以点「智能导入」：拖文件、一次粘贴多条链接、顺手建几个「语料组」，都行。',
      '放好后点「检查工作区 → 生成清单」：每份来源会标出 新增/历史、角色、体量，判层不对可以在清单里改。',
    ],
  },
  {
    key: 'panel',
    emoji: '🧭',
    title: '面板介绍',
    tip: '四个角落认一认',
    lead: '第二步：认清这四个角落，每一下点击都发生在它们之间。',
    bullets: [
      '引导行四步：① 检查工作区 → ② 智能导入 → ③ 生成清单 → ④ 提交确认（走到哪一步，哪一步就亮）。',
      '「提交确认」会把勾选的来源写成 `来源清单.json` —— 这一份是"哪段算用户原文"的唯一依据，也是引用台账的来源。',
      '清单里支持按组「全选本组」、直接新建组、把条目拖到别的组改归类（只改归类，不动文件）。',
      '右侧产物四格：世界书 / 设定条目 / 思维导图 / 知识图谱；顶栏就四个：刷新 · 世界书 · 设置 · 引导。',
    ],
  },
  {
    key: 'settings',
    emoji: '⚙️',
    title: '设置介绍',
    tip: '这本书要多严，你说了算',
    lead: '第三步：三张卡决定这本书"有多严"，我不会偷偷放水。',
    bullets: [
      '提示词与引用口径：要不要「用户原文」溯源、AI 引入的内容怎么写进「AI 补充」。',
      '先拆解再生成：勾上后，写条目必须先有覆盖同一段来源的拆解草稿，否则 `wb_write` 直接拒写。',
      '高级功能：思维导图 / 知识图谱 / 演变史 / 严格校验；面板设置：警告、工作日志、自动打开、峰谷时段。',
    ],
  },
  {
    key: 'run',
    emoji: '🚀',
    title: '开始使用',
    tip: '把任务书交给我',
    lead: '第四步：生成任务书交给我 —— 记住，我只有两种合法结局。',
    bullets: [
      '点「生成任务书」后，复制给 agent 的只有两句话（明细都在任务书文件里，不会再让你复制几百行）。',
      '改写或省略**必须申报**：条目里写「未收录：…」；校验器会比对被引用区间的数值/引语/感官词，删多了会被拒。',
      '处理不了就停下来说 `REFUSED + 原因`，不要改写用户原文 —— 拒绝是诚实的，静默改写会让整本书失去置信度。',
    ],
  },
]
function rememberFailure(detail) {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.setItem?.(LAST_FAIL_KEY, JSON.stringify({ at: new Date().toISOString().slice(11, 19), ...detail }))
  } catch {

  }
}

const readLastFailure = () => readLocalJson(LAST_FAIL_KEY, null)
function clearLastFailure() {
  try {
    window.localStorage?.removeItem?.(LAST_FAIL_KEY)
  } catch {

  }
}

    const ROLE_OPTIONS = [
      ['user-material', '用户资料'],
      ['assistant-restate', 'AI 整理'],
      ['assistant-output', 'AI 输出'],
      ['assistant-reasoning', 'AI 推理'],
      ['conversation', '对话记录'],
      ['exclude', '排除'],
    ]

    const RETIRED = {
      estimate: '2.1 不做 token / 费用预估：峰谷时段与计费规则整体移除。',
      check_offpeak: '2.1 移除了峰谷时段与计费规则。',
      prompt: '2.1 的生成指令由插件自带的 SKILL 与工具契约承担，不再往工作区存提示词。',
      defer: '2.1 没有「择期执行」状态机。',
      run: '面板唤不醒 agent（2.0 也只是给一段可复制的指令）：2.1 改为在会话里直接用 wb_* 工具。',
      store_import: '旧库导入走 scripts/migrate-2.1.0.mjs（旁路库 + 影子校验 + 切换），面板不执行。',
      clear_temp_docs: '草稿/ 里是被拒收与截断抢救的原文 —— 删它等于删证据。',
      export_entry: '2.1 只导出整组（单条导出会绕开校准与台账）：单条 txt 直接在 `大肥鱼工作室/<组>/设定/` 里。',
      export_ai_library: 'AI文库是 2.0 施工里的死码，2.1 不保留。',
    }

    const CSS = `
.wb-root{--wb-ctl-h:24px;display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:var(--dsw-font-xs-13)}
.wb-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
/* 世界书视图的二级顶部栏（用户指定）：左「以条目查看」/ 右「刷新世界书」 */
.wb-bar2{display:flex;align-items:center;gap:6px;padding:6px 8px;flex:none;
  border-bottom:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
.wb-secItem .n{margin-left:auto;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
/* 控件统一高度：按钮 / 下拉触发头 / 搜索输入框都走 --wb-ctl-h（用户 2026-11-27 要求「控件 CSS 一致性」） */
.wb-btn{flex:none;height:var(--wb-ctl-h);padding:0 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer}
.wb-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.wb-btn:disabled{cursor:default;color:var(--dsw-alias-label-quaternary)}
/* 「条件没满足」但仍可点：视觉上压低，点下去会说明原因（2026-11-27 用户反馈按钮"无效"） */
.wb-btn.is-blocked{color:var(--dsw-alias-label-quaternary)}
.wb-btn.is-blocked:hover:not(:disabled){color:var(--dsw-alias-label-secondary);background:transparent}
/* 键盘可达：焦点必须看得见（控件类——输入/下拉——的焦点环在 CSS 末尾的控件规范里，不在这里重复） */
.wb-btn:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.wb-btn.primary{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.wb-btn.primary:disabled{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-quaternary)}
.wb-btn.big{height:32px;flex:1;font:var(--dsw-font-xs-13)}
.wb-shell{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.wb-body{flex:1;min-height:0;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:10px}
/* 大页打开时锁住面板滚动：载入区不动，大页的 top 才不会跟着滑块漂 */
.wb-bodyNoScroll{overflow:hidden}
.wb-zone{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:8px 10px}
/* 区标题加左侧色条：面板里区块多，靠它一眼分辨「这一块从哪开始」 */
.wb-zoneHead{margin:0 0 8px;padding-left:8px;border-left:3px solid var(--dsw-alias-state-business-primary);font:var(--dsw-font-xs-13);font-weight:600;display:flex;align-items:center;gap:6px}
/* ② 概览与 ③ 执行方式左右并排：右侧栏窄，省纵向空间。
   用 grid 固定「等宽等高的两列」：宽度各占一半、同一行等高（stretch），
   两列各自的内容区再固定高度并内部滚动 —— 于是展开/收起条目明细
   只在自己格子里滚，绝不会改变另一列的形状，也不会把整行撑高。 */
/* 执行区两栏：**flex-wrap 而不是固定两列** —— 面板窄到放不下时自动变上下排布（用户 2026-11-27）。
   旧写法是 grid 两列 + 视口媒体查询，但面板在侧栏里，视口宽度跟面板宽度根本不是一回事。
   阈值：两栏各 146px + 间距 8px ≈ **面板宽 300px 以下**才改成竖向（用户 2026-11-27 定版）。 */
.wb-pair{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch}
.wb-pair>.wb-zone{flex:1 1 146px;min-width:146px;min-height:0;display:flex;flex-direction:column}
/* 执行概览与运行方案同宽同阈值（146 + 146 + 8 ≈ 300px） */
.wb-pair>.wb-zone--info{flex:1 1 146px;min-width:146px}
/* 执行概览：纵向 flex，状态行用 margin-top:auto 贴住这一格底部。
   并排时 auto 边距吃掉剩余高度；窄面板切竖排时每格高度自适应，auto 自然为 0 也贴底。 */
.wb-pair>.wb-zone--info{display:flex;flex-direction:column}
.wb-pair>.wb-zone--info>.wb-statusline{margin-top:auto}
/* 并排列里不再叠一层内部滚动条：外层 .wb-pairBody 已经在滚了 */
.wb-pairBody .wb-list{max-height:none;overflow:visible}
.wb-pair>.wb-zone>.wb-zoneHead{flex:none}
/* 并排时压缩两列的内部留白，避免右栏太窄时换行 */
.wb-pair .wb-grid{gap:2px 5px}
.wb-pair .wb-choice{padding:4px 5px;margin:3px 0}
/* 折叠块的触发头统一用 .wb-ddHead（CSS 末尾的"展开/下拉"规范），这里不再单独定义样式 */
/* 竖向排布由 .wb-pair 的 flex-wrap 自动完成，不再依赖视口媒体查询 */
.wb-p{margin:4px 0;color:var(--dsw-alias-label-secondary);line-height:1.65;white-space:pre-wrap}
.wb-code{display:block;margin:4px 0;padding:4px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxxs-11);word-break:break-all}
/* textarea 只是"多行的输入"，高度/字号跟着控件规范走（line-height 单独放大以便阅读） */
textarea.wb-input{height:auto;min-height:92px;resize:vertical;line-height:1.6}
.wb-list{display:flex;flex-direction:column;gap:2px;max-height:230px;overflow:auto}
.wb-row{display:flex;align-items:flex-start;gap:6px;padding:3px 4px;border-radius:var(--dsw-radius-sm)}
.wb-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wb-row input{margin-top:2px;flex:none}
.wb-name{flex:1;min-width:0;word-break:break-all}
.wb-tag{flex:none;padding:0 4px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
.wb-tag.new{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-bg-base)}
.wb-meta{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
.wb-grid{display:grid;grid-template-columns:auto 1fr;gap:3px 8px;align-items:baseline}
.wb-k{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
.wb-v{font:var(--dsw-font-xxs-12)}
.wb-actions{display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;align-items:center}
/* 四个控件**均匀排布**（新增需求 4）：等宽四列，各自撑满格子。
   窄屏降为两列，否则中文标签会被挤成两行。 */
.wb-actions.wb-four{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.wb-actions.wb-four>.wb-btn{width:100%;min-width:0;padding:0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* v1.3 载入区：三控件等宽 + 工作流两步一行（走过的步骤标蓝） */
.wb-actions.wb-three{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:0}
.wb-actions.wb-three>.wb-btn{width:100%;min-width:0;padding:0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 导入浮层顶部只剩两个入口（创建组 / 打开仓库），等宽两列 */
.wb-actions.wb-two{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin-top:0}
.wb-actions.wb-two>.wb-btn{width:100%;min-width:0;padding:0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-flow{margin:0 0 8px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);line-height:1.95}
.wb-flowLine{display:block}
.wb-step{color:var(--dsw-alias-label-primary);font-weight:600}
.wb-step.done{color:var(--dsw-alias-state-business-primary)}
.wb-arrow{color:var(--dsw-alias-label-quaternary);padding:0 3px}
.wb-status .ok{color:var(--dsw-alias-state-success-primary);font-weight:600}
.wb-status .bad{color:var(--dsw-alias-state-error-primary);font-weight:600}
.wb-status>.wb-btn{height:20px;padding:0 6px;font:var(--dsw-font-xxxs-11)}.wb-pathList{display:flex;flex-direction:column;gap:4px}
.wb-pathRow{display:grid;grid-template-columns:auto 1fr auto;gap:6px;align-items:center;
  padding:3px 0;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-pathRow:last-child{border-bottom:0}
.wb-pathRow>.wb-btn{height:22px;padding:0 8px;font:var(--dsw-font-xxxs-11);min-width:64px}
.wb-pathName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxs-12)}
.wb-pathRel{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-all;text-align:right;max-width:150px}
/* 设置项一行 = 普通开关（2026-11-26 第二次修正）：
   这些项没有"可展开的内容"，一句说明而已，所以不再是折叠控件。
   样式统一用 .wb-led（指示灯 + 轨道滑块 + 标题/说明）。 */
.wb-numInput{width:90px} /* 尺寸与字号由 CSS 末尾的控件规范统一 */
@media (max-width:560px){.wb-actions.wb-four{grid-template-columns:repeat(2,1fr)}}
/* 思维导图两级树（面板内联渲染，零 token） */
.wb-tree{margin:2px 0 10px}
.wb-treeCat{margin:6px 0 2px;font-weight:600;color:var(--dsw-alias-state-business-primary)}
.wb-treeSec{margin:2px 0 2px 12px;padding-left:8px;border-left:2px solid var(--dsw-alias-border-l3)}
.wb-treeEntry{margin:1px 0 1px 12px}
/* ── 设置视图：卡片式排版，控件一行一类，留白一致（用户要求「便于操作、简洁美观」）── */
.wb-cards{display:flex;flex-direction:column;gap:10px}
/* 设置卡片：**填充底色** + 高可读正文（2026-11-26 用户要求） */
.wb-dd.card{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);
  background-color:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.wb-dd.card>.wb-ddHead{padding:9px 12px;font:var(--dsw-font-xs-13);font-weight:600}
.wb-dd.card>.wb-ddBody{padding:10px 12px 12px;border-top:.5px solid var(--dsw-alias-border-l3);max-height:none;overflow:visible}
.wb-cardHint{margin:10px 0 0;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);line-height:1.7}

/* ── 指示灯开关（勾选项，开/关必须一眼看得出）─────────────────────────
   · 左侧「指示灯」：关=空心灰环，开=实心亮灯 + 微光
   · 中间「轨道 + 滑块」：关=灰轨滑块在左，开=主色轨滑块在右
   · 右侧标题 + 一句说明；危险项（放开限制）开启时灯与轨道变红
   ───────────────────────────────────────────────────────────────── */
.wb-led{position:relative;display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:var(--dsw-radius-sm);
  border:.5px solid var(--dsw-alias-border-l3);background-color:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-secondary);cursor:pointer;transition:border-color .12s,background-color .12s}
.wb-led+.wb-led{margin-top:6px}
.wb-led:hover{border-color:var(--dsw-alias-state-business-primary)}
.wb-led:focus-within{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
/* 真勾选框**铺满整行**（透明但可点）：不再依赖 label 转发，点哪儿都能切 */
.wb-led>input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;z-index:1}
.wb-ledTrack{flex:none;position:relative;width:30px;height:16px;border-radius:999px;
  background-color:var(--dsw-alias-bg-layer-3);border:.5px solid var(--dsw-alias-border-l2);transition:all .14s ease}
.wb-ledKnob{position:absolute;top:1px;left:1px;width:12px;height:12px;border-radius:50%;
  background-color:var(--dsw-alias-label-quaternary);transition:all .14s ease}
.wb-led.on .wb-ledTrack{background-color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.wb-led.on .wb-ledKnob{left:15px;background-color:#fff}
.wb-led.on .wb-ledTitle{color:var(--dsw-alias-label-primary);font-weight:600}
.wb-ledMain{display:flex;flex-direction:column;gap:2px;min-width:0}
.wb-ledTitle{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.wb-ledDesc{font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);line-height:1.65}
/* 危险项：开=红（与普通开区分） */
.wb-led.danger.on{border-color:var(--dsw-alias-state-error-primary)}
.wb-led.danger.on .wb-ledTrack{background-color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.wb-led.danger.on .wb-ledTitle{color:var(--dsw-alias-state-error-primary)}
.wb-led.on .wb-ledDesc{color:var(--dsw-alias-label-secondary)}
.wb-led.disabled{opacity:.5;cursor:not-allowed}
/* 引用组：父开关 + 下拉展开的两个子项 */
.wb-ledGroup>.wb-ddHead{gap:10px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l3);
  background-color:var(--dsw-alias-bg-layer-1)}
.wb-ledGroup[open]>.wb-ddHead{border-bottom-left-radius:0;border-bottom-right-radius:0}
.wb-ledGroup>.wb-ddBody{padding:6px 0 0 12px;border-top:0}
/* 提示词注入片段：点一下进/出（开=实心） */
/* 四个注入片段**等分整行**（用户 2026-12-01）：靠 flex:1 1 0 平分宽度。
   以前是按内容宽度排（flex:0），四个短语长短不一时行尾会留一段空白；
   min-width:0 + 省略号是兜底 —— 面板窄到放不下四个时让字先省略，
   而不是把其中一个挤到第二行（那看起来像少了一个按钮）。 */
.wb-injectRow{display:flex;flex-wrap:wrap;gap:6px;align-items:stretch}
.wb-inject{flex:1 1 0;min-width:0;justify-content:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:inline-flex;align-items:center;gap:6px;padding:5px 6px;border-radius:999px;
  border:.5px solid var(--dsw-alias-border-l2);background-color:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);cursor:pointer;transition:all .12s}
.wb-inject:hover{border-color:var(--dsw-alias-state-business-primary)}
.wb-inject.on{border-color:var(--dsw-alias-state-business-primary);background-color:var(--dsw-alias-state-business-primary);
  color:#fff;font-weight:600}
.wb-inject.on::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.wb-field{display:flex;flex-direction:column;gap:5px}
.wb-field+.wb-field{margin-top:10px}
.wb-fieldLabel{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
/* 按钮工具条：等分一行，窄屏自动换行 */
.wb-toolbar{display:flex;flex-wrap:wrap;gap:6px}
.wb-toolbar>.wb-btn{flex:1 1 88px;min-width:0}
/**
 * 世界书页统一布局（2026-11-27 用户指定）：
 *   · 每格第一行：左 **75% 搜索框**（在当前页里找关键词并跳过去）+ 右 **25% 组下拉**；
 *   · 设定条目这种"有自己的目录"的，目录控件**独占一整行**；
 *   · 顶部控件（刷新/世界书/设置）与四页签**平分整行**。
 */
.wb-searchRow{display:flex;gap:6px;align-items:center;margin-top:6px}
.wb-searchRow>.wb-searchBox{flex:0 0 75%;min-width:0;display:flex;align-items:center;gap:6px}
.wb-searchRow>.wb-searchBox input{flex:1 1 auto;min-width:0;box-sizing:border-box;height:var(--wb-ctl-h);padding:0 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12)}
.wb-searchRow>.wb-searchBox input:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
/* 组下拉吃满剩下那一列，高度与搜索框对齐（都用 --wb-ctl-h） */
.wb-searchRow>.wb-searchGroup{flex:1 1 auto;min-width:0;display:flex;align-items:center}
.wb-searchRow>.wb-searchGroup>.wb-dd{flex:1 1 auto;width:100%;min-width:0}
/**
 * 顶部三个按钮**固定大小**（用户 2026-11-27：收窄面板后"刷新/世界书/设置"被挤得畸形）。
 * 早先是 flex:1 1 0 平分整行 —— 面板一窄，三个中文标签先被压成两行、再被裁成残字。
 * 现在：按钮不伸缩（flex:none + white-space:nowrap），由中间标题吃掉剩余宽度；
 * 标题自己 min-width:0 + 省略号，所以窄到底也只是标题变短，按钮永远完整。
 */
.wb-bar>.wb-btn{flex:none;min-width:52px;padding:0 8px;white-space:nowrap;text-align:center;overflow:hidden;text-overflow:ellipsis}
/* 顶部标题：把剩下的宽度拿走，窄了就省略，不挤按钮；版本号固定不缩放 */
.wb-bar>.wb-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 标题可点回首页：清掉 button 默认外观，但仍保留焦点环 */
.wb-titleBtn{padding:0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left;border-radius:var(--dsw-radius-sm)}
.wb-titleBtn:hover{color:var(--dsw-alias-label-primary)}
.wb-titleBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.wb-bar>.wb-meta{flex:none}
/**
 * 页签行仍平分（四个格子的语义就是"等分的四格"），但要防止被压成豆腐块：
 * 给一个下限 + 省略号，窄到极限时宁可裁字也不换行。
 */
.wb-tabs>.wb-btn{flex:1 1 0;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 页内搜索命中：给个看得见的框，滚动到中间后一眼能找到 */
.wb-hit{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover)}
/* 开关式选项行：整行可点，标题 + 一句说明 */
/* 旧的行开关样式已退役：勾选项统一用 .wb-led（指示灯 + 轨道滑块） */
/* 键值表：设置里的路径与口径 */
.wb-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 8px;align-items:baseline}
.wb-choice{display:flex;gap:6px;align-items:flex-start;margin:4px 0;padding:5px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);cursor:pointer}
.wb-choice:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wb-choice.sel{border-color:var(--dsw-alias-state-business-primary)}
.wb-warn{margin:4px 0;padding:5px 7px;border-left:3px solid var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-2);border-radius:0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0}
.wb-ok{margin:4px 0;padding:5px 7px;border-left:3px solid var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2);border-radius:0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0}
.wb-empty{padding:18px 12px;color:var(--dsw-alias-label-tertiary);text-align:center;line-height:1.7}
.wb-title{display:inline-flex;align-items:center;gap:5px}
.wb-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-business-primary);flex:none}
.wb-entry{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:8px 10px;margin:0 0 8px}
.wb-canon{margin-top:6px;padding:6px 8px;border-left:3px solid var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2);white-space:pre-wrap}
.wb-label{display:block;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);margin-bottom:3px}
.wb-secName{font-weight:600;margin:6px 0 4px}
/* details 的触发头统一由 .wb-ddHead 负责（不要在别处再定义一套） */
.wb-sub{margin:6px 0 0;padding-top:6px;border-top:.5px solid var(--dsw-alias-border-l3)}
/* 「问答答疑」是一个真链接（a）伪装成按钮：能新开标签页、能右键、能复制、能中键 */
.wb-qaLink{display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
/* ── 「只看单文件」：把面板**整块高度**用起来，并把原文按块排版 ──
   原来目录 34vh + 正文 52vh 两个固定高度叠在同一个滚动容器里，
   正文只占约三分之二、且是整篇 pre 一块到底，读起来很累。
   现在：这个视图自己滚（.wb-fill），正文 flex:1 吃掉剩余高度，
   内容按「条目名 / 子条目 / 字段」分块，行号收成右上角的小徽标。 */
.wb-body.wb-fill{overflow:hidden}
.wb-fileView{flex:1;min-height:0;display:flex;flex-direction:column;gap:6px}
.wb-fileBody .wb-blk+.wb-blk{margin-top:12px}
.wb-blk{margin:0}
.wb-blkHead{display:flex;align-items:baseline;gap:6px;margin:0 0 4px}
.wb-blkName{font-weight:600;font:var(--dsw-font-xs-13)}
.wb-blkName.sub{font:var(--dsw-font-xxs-12);font-weight:600;color:var(--dsw-alias-state-business-primary)}
/* 行区间徽标：改的时候能直接说「第 26-29 行」 */
.wb-lines{margin-left:auto;flex:none;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-quaternary);
  background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-sm);padding:0 5px}
.wb-fieldBlk{margin-top:8px}
.wb-fieldBlkName{display:block;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);margin-bottom:2px}
.wb-prose{margin:0;font:var(--dsw-font-xxs-12);line-height:1.85;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
/* 引用行（以 > 开头的那种）与定位符：短、等宽、弱化，不跟正文抢注意力 */
.wb-quote{margin:4px 0 0;padding:2px 0 2px 8px;border-left:2px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:1.7;white-space:pre-wrap}
.wb-locator{display:block;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-quaternary);
  word-break:break-all;margin:2px 0}
.wb-badge.peak{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-base)}
.wb-badge.off{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-bg-base)}
/* ── 两个执行选项：底框随时段变色 ── */
.wb-choice.peak{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-2)}
.wb-choice.peak strong{color:var(--dsw-alias-state-error-primary)}
.wb-choice.off{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2)}
/* ── 悬浮导入面板（H5 式浮层）：自己的浮层，不挤占窄栏 ── */
.wb-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:16px}
/* ── 待确认清单：面板内浮动大页（2026-11-30 定稿）──
   .wb-sheet 绝对定位铺满 .wb-body（载入区），上半是展开的组、下半是"其余分组"胶囊。
   这样清单不再撑高载入区，点开即占满面板；关掉回到原来的固定高度。 */
.wb-sheet{position:absolute;left:0;right:0;top:40%;bottom:0;z-index:6;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm) var(--dsw-radius-sm) 0 0;box-shadow:0 -8px 24px rgba(0,0,0,.16);overflow:hidden}
.wb-sheetHead{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
/* 引导页：步骤条 + 强调行（2026-11-30 用户要求"更清晰直观"） */
.wb-stepBar{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 4px}
.wb-stepChip{height:22px;line-height:22px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);cursor:pointer;user-select:none;transition:color .12s,border-color .12s,background .12s}
.wb-stepChip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}
.wb-stepChip.done{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.wb-stepChip.on{color:var(--dsw-alias-bg-base);background:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.wb-onboardLead{margin:2px 0 0;padding:6px 0 6px 10px;border-left:3px solid var(--dsw-alias-state-business-primary);font-weight:600;line-height:1.6}
.wb-onboardList{margin:0;padding-left:18px;line-height:2;font-size:inherit}
.wb-sheetTitle{font:var(--dsw-font-xs-13);font-weight:600}
.wb-sheetMain{flex:1;min-height:0;overflow:hidden;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
/* 主区不滚：每个展开的组是一块固定框，只有组内条目列表滚动 —— 组名与「全选本组」不动 */
.wb-grpBox{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.wb-grpBox>.wb-list{flex:1;min-height:0;overflow:auto;margin-top:0}
.wb-sheetDock{flex:none;height:20%;min-height:56px;display:flex;flex-direction:column;overflow:hidden;border-top:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);padding:6px 10px}
.wb-dockHead{display:flex;align-items:center;gap:6px;margin-bottom:6px}
.wb-dockChips{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:3px}
.wb-allRow{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-base);border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-dockChip{width:100%;height:24px;flex:none;padding:0 8px;text-align:left;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-dockChip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}
.wb-ddHeadBtn{cursor:pointer;user-select:none}
.wb-modal{display:flex;flex-direction:column;width:min(760px,94vw);height:min(640px,88vh);background:var(--dsw-alias-bg-base);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);box-shadow:0 12px 40px rgba(0,0,0,.35);overflow:hidden}
.wb-modalHead{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
.wb-modalTitle{font:var(--dsw-font-xs-13);font-weight:600}
.wb-tabs{display:flex;gap:6px;padding:8px 10px 0;flex:none}
.wb-tab.on{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.wb-modalBody{flex:1;min-height:0;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px}
.wb-drop{flex:1;min-height:120px;display:flex;align-items:center;justify-content:center;text-align:center;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);padding:10px;cursor:pointer}
.wb-drop:hover{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-secondary)}
.wb-fileList{display:flex;flex-direction:column;gap:2px;max-height:140px;overflow:auto;margin-top:2px}
.wb-grp{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);padding:8px;display:flex;flex-direction:column;gap:6px}
.wb-grpHead{display:flex;align-items:center;gap:6px}
/* 窄栏（面板 <300px 量级）：组块里的链接行竖排，否则两个输入框被挤成一条缝 */
@media (max-width:560px){.wb-grp .wb-row{flex-wrap:wrap}.wb-grp .wb-row>.wb-input{flex:1 1 100%}}
.wb-modalFoot{display:flex;align-items:center;gap:6px;padding:8px 10px;border-top:.5px solid var(--dsw-alias-border-l3);flex:none}
.wb-tonePeak{color:var(--dsw-alias-state-error-primary);font-weight:600}
.wb-toneOffpeak{color:var(--dsw-alias-state-success-primary);font-weight:600}
/* 载入区两个控件平分一行：留 6px 间距，与其它行控件一致（用户 2026-11-27） */
.wb-split{display:flex;align-items:center;gap:6px}
.wb-split .wb-btn{height:28px}
/* 两个按钮各自独立（清单早已并入 .wb-dd 折叠面板，右边没有下拉了）：
   显式给四角圆角，不留"左边圆右边方"的半截效果。 */
.wb-split .wb-btn.primary{border-radius:var(--dsw-radius-sm)}
/* 执行概览的状态行与里程碑 */
.wb-statusline{display:flex;align-items:center;gap:6px;padding:5px 7px;border-left:3px solid var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2);border-radius:0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0;font:var(--dsw-font-xxs-12)}
.wb-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.wb-chip{padding:1px 7px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
.wb-chip.done{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.wb-chip.active{color:var(--dsw-alias-bg-base);background:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
/* ══ 可操作控件的颜色语义（用户 2026-11-25）═════════════════════════════════
   规则只有三条：
     ① 能点的东西**必须**有颜色 —— 按钮蓝、输入/下拉琥珀，一眼分得出"这块能操作"；
     ② 悬停再深一档（同色系加深，不换色）；
     ③ 只读文字压暗一档（opacity），与控件拉开明度差，避免糊成一片。
   深色主题下这套对比度足够；浅色主题给了同样的色相、更深的墨色。 */
.wb-btn{
  --wb-ink:#9dc1ff; --wb-line:#3f74d6; --wb-fill:rgba(63,116,214,.16);
  border:.5px solid var(--wb-line); color:var(--wb-ink); background:var(--wb-fill); font-weight:600;
}
.wb-btn:hover:not(:disabled){ border-color:#6f9bff; color:#e8f1ff; background:rgba(63,116,214,.34) }
.wb-btn:active:not(:disabled){ background:rgba(63,116,214,.46) }
.wb-btn.primary{ border-color:#3f74d6; color:#fff; background:#3f74d6 }
.wb-btn.primary:hover:not(:disabled){ background:#2f5cb0; border-color:#2f5cb0; color:#fff }
.wb-btn:disabled{ border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-quaternary); background:transparent; font-weight:400 }
.wb-tab.on{ color:#e8f1ff; border-color:#6f9bff; background:rgba(63,116,214,.30) }
/* 选项卡片（轻量/全量/增量）：可点 → 蓝框 */
.wb-choice{ border:.5px solid #3f74d6; background:rgba(63,116,214,.10) }
.wb-choice:hover{ background:rgba(63,116,214,.22) }
.wb-choice.sel,.wb-choice.safe{ border-color:#6f9bff }
.wb-choice.sel{ background:rgba(63,116,214,.30) }
/* 高峰期卡片仍然用红（这是语义色，不是"能点"） */
.wb-choice.peak{ border-color:var(--dsw-alias-state-error-primary); background:rgba(217,83,79,.12) }
/* 所有可折叠的 summary（Fold / 设置行 / 清理块）都属于"能点" */
summary{ cursor:pointer }
summary:hover{ background:rgba(63,116,214,.20) }
summary::marker{ color:#6f9bff }
input[type="checkbox"],input[type="radio"]{ accent-color:#3f74d6 }
/* 只读文字压暗一档：与彩色控件拉开明度差 */
.wb-k,.wb-hint,.wb-meta,.wb-outDesc,.wb-pathRel{ opacity:.82 }
.wb-v,.wb-pathName,.wb-name{ font-weight:600 }
/* 浅色主题：同色相、更深墨色 */
@media (prefers-color-scheme: light){
  .wb-btn{ --wb-ink:#1d4ed8; --wb-line:#1d4ed8; --wb-fill:rgba(29,78,216,.10) }
  .wb-btn:hover:not(:disabled){ color:#0b2a7a; background:rgba(29,78,216,.22) }
  /* 控件颜色一律走宿主 token（见 CSS 末尾的控件规范），这里不再另设一套 */
}
/* v1.3：绿 = 现在做这一步**没有额外代价**（低谷立即执行 / 保存待执行文件）。
   注意：A 和 B **都不消耗 token** —— 面板只跑脚本，花 token 的是 agent 落笔那一刻。
   颜色描述的是「什么时候交给 agent 更划算」，不是「面板花不花钱」。 */
.wb-choice.safe{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-bg-layer-2)}
.wb-choice.safe strong{color:var(--dsw-alias-state-success-primary)}
.wb-choiceTone{display:block;margin-top:2px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
/* ── ③ 产出区（v1.3：四行**同一套版式**）──
   每行是 2×2 网格：
     第 1 行  「名称：无/已生成」（左） |  「拿到产物」按钮（右对齐）
     第 2 行  「一句介绍」（左）        |  「重新生成」按钮（右对齐）
   用 grid 自动排就是这个顺序，不必手工分行。 */
.wb-out{display:grid;grid-template-columns:1fr auto;gap:6px 8px;align-items:center;
  padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-out:first-child{padding-top:0}
.wb-out:last-child{border-bottom:0;padding-bottom:0}
.wb-outTitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxs-12);font-weight:600}
.wb-outTitle .st{font-weight:400;color:var(--dsw-alias-label-quaternary)}
.wb-outTitle .st.ok{color:var(--dsw-alias-state-success-primary);font-weight:600}
.wb-outDesc{margin:0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);line-height:1.6}
.wb-out>.wb-btn{justify-self:end;min-width:80px;text-align:center}
.wb-outPath{grid-column:1 / -1;margin:0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-all;line-height:1.55}
.wb-outAct>.wb-btn{flex:1 1 auto;min-width:0}
.wb-hint{margin:4px 0 0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);line-height:1.75}
.wb-outPath{margin:3px 0 0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-all;line-height:1.6}
.wb-stack>.wb-btn.big{flex:none;width:100%}
.wb-stack>.wb-tools>.wb-btn{flex:1;min-width:0}
.wb-seg>.wb-btn{flex:1;min-width:0}
.wb-list{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);max-height:38vh;overflow:auto;margin-bottom:8px}
.wb-listItem.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-weight:600}
.wb-listItem .n{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);margin-left:6px}
/* 两个按钮各占一半、把整行填满（用户要的「左右对齐填充」） */
.wb-bar2Fill{display:flex;align-items:stretch;gap:6px;padding:0;width:100%}
/* 目录下拉 = .wb-dd（wide），视觉与尺寸统一在 CSS 末尾的"展开/下拉"规范里（这里不要重写颜色） */
.wb-bar2Fill>.wb-btn{flex:1;min-width:0;justify-content:center;text-align:center}

/* ═══════════════════════════════════════════════════════════════════════
   表单控件**唯一一份**规范（2026-11-26 用户要求：同一个组件、同一套配色、
   同一套尺寸、同一套交互；箭头/hover/选中态都在这张表里，别处不许再覆盖）。

   为什么放在 CSS 的**最后**：以前"可操作控件上色"那段在后面又给下拉/输入
   补了一套琥珀色，于是同一个下拉在不同位置呈现两种配色 —— 后写的赢，谁都看不出来谁在生效。
   现在控件配色只在这里定义一次；上面的按钮蓝色（能点）依旧保留，两者分工明确：
     · 按钮 / 页签 / 折叠头 —— 蓝（"能点"）
     · 输入 / 下拉 —— 中性 token 色（"能填"），靠边框与 hover 表达可编辑
   ─────────────────────────────────────────────────────────────────────── */
:where(.wb-input,.wb-numInput,.wb-drop){
  box-sizing:border-box;
  height:var(--wb-ctl-h);
  min-height:var(--wb-ctl-h);
  padding:0 6px;
  border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-sm);
  background-color:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);   /* 选中值用主文案色，不再"比可点的暗一档" */
  font:var(--dsw-font-xxxs-11);
  line-height:calc(var(--wb-ctl-h) - 2px);
  cursor:pointer;
  transition:border-color .12s ease, background-color .12s ease, color .12s ease;
}
/* 交互：hover / 按下 / 键盘焦点 / 禁用 —— 与按钮同一套语义，但只用中性色 */
:where(.wb-input,.wb-numInput,.wb-drop):hover:not(:disabled){ border-color:var(--dsw-alias-state-business-primary) }
:where(.wb-input,.wb-numInput,.wb-drop):focus-visible{ outline:1px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
:where(.wb-input,.wb-numInput,.wb-drop):disabled{ opacity:.55; cursor:not-allowed }
.wb-input{ width:100% }
/* 输入框是"要打字的地方"，光标不该是小手（下拉才是） */
:where(.wb-input){ cursor:text }

/* ═══════════════════════════════════════════════════════════════════════
   展开 / 下拉：**唯一一套**（2026-11-26 用户要求）。

   以前面板里有三种"点开看更多"的写法：原生 select 弹系统列表、
   summary+折叠块、以及文字箭头的小按钮 ——
   于是同一个动作在四处长得不一样。现在统一成：
     · 触发头 = summary.wb-ddHead（同高 24px、同箭头、同 hover/焦点）
     · 面板   = div.wb-ddBody（同一套边框/底色/圆角/最大高度）
     · 选项   = button.wb-ddOption（同一个 hover / 选中态 ✓）
   箭头是 CSS 画的（currentColor，主题自适应），选中态用 ✓ 而不是换一套颜色。
   ─────────────────────────────────────────────────────────────────────── */
.wb-dd{display:block;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background-color:var(--dsw-alias-bg-layer-1)}
.wb-dd[open]{border-color:var(--dsw-alias-state-business-primary)}
.wb-dd.fill{flex:1 1 auto;min-width:0;width:100%}
.wb-dd.compact{flex:none}
.wb-dd.compact>.wb-ddHead{width:26px;padding:0;justify-content:center}
.wb-dd.compact>.wb-ddHead>.wb-ddValue{display:none}
summary.wb-ddHead,.wb-ddHead{display:flex;align-items:center;gap:6px;min-height:var(--wb-ctl-h);padding:2px 6px;margin:0;list-style:none;
  cursor:pointer;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxxs-11)}
.wb-ddHead::-webkit-details-marker{display:none}
.wb-ddHead:hover{background-color:var(--dsw-alias-interactive-bg-hover)}
.wb-ddHead:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.wb-ddValue{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-ddChev{flex:none;width:8px;height:8px;margin-right:2px;
  background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);
  background-position:50% 35%,50% 65%;background-size:5px 5px,5px 5px;background-repeat:no-repeat;
  transition:transform .12s ease}
.wb-dd[open]>.wb-ddHead .wb-ddChev{transform:rotate(180deg)}
.wb-ddBody{padding:2px 0;border-top:.5px solid var(--dsw-alias-border-l3);max-height:240px;overflow:auto}
.wb-ddOption{display:flex;align-items:center;gap:6px;width:100%;padding:4px 8px;border:0;background:transparent;
  color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxxs-11);text-align:left;cursor:pointer}
.wb-ddOption:hover{background-color:var(--dsw-alias-interactive-bg-hover)}
.wb-ddOption.on{background-color:var(--dsw-alias-bg-layer-2);font-weight:600}
.wb-ddOption.on::after{content:'✓';margin-left:auto;color:var(--dsw-alias-state-business-primary)}
.wb-ddGroupLabel{padding:4px 8px 2px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
/* 卡片 / 设置行沿用同一套触发头（它们本来就是 details，只是换了头）。
   卡片的外观定义在上面的 .wb-dd.card，这里不再重复（重复会互相覆盖）。 */
/* 设置行已改为普通开关（无展开），.wb-dd.setRow 不再存在 */

/* ══ 开屏（2026-12-03）：只属于插件面板的一层幕 ══════════════════════════════
   设计出处『session-5ce80b2f』。那轮的结论是「两张图怎么进包」未定；面板没有图片引用
   机制（内联一张 1.2MB，会把单文件 client.js 翻几倍），所以这里**纯 CSS 画背景**：
   两层径向光 + 细颗粒纹理，明暗跟宿主主题自动走，零资源。
   版式按那轮量出来的参数：中文两行 + 英文回声，第二段整体缩进，文字块落在竖向 38%–52%。
   定位用 absolute + .wb-root{position:relative}：**只盖面板**，不盖宿主整窗。 */
.wb-root{position:relative}
.wb-splash{
  --wb-splash-ink:var(--dsw-alias-label-primary);
  --wb-splash-dim:var(--dsw-alias-label-tertiary);
  --wb-cute-1:#ff9ec4; --wb-cute-2:#ffc48c; --wb-cute-3:#b9a6ff;
  position:absolute; inset:0; z-index:2147483001; overflow:hidden;
  display:flex; align-items:stretch; justify-content:center;
  background:
    radial-gradient(120% 80% at 82% 6%, rgba(255,196,140,.26), transparent 62%),
    radial-gradient(100% 70% at 10% 94%, rgba(185,166,255,.22), transparent 64%),
    radial-gradient(90% 55% at 50% 44%, rgba(255,158,196,.10), transparent 70%),
    var(--dsw-alias-bg-base);
}
.wb-splash::after{
  content:''; position:absolute; inset:0; pointer-events:none; opacity:.55;
  background-image:repeating-linear-gradient(45deg, rgba(127,127,127,.055) 0 1px, transparent 1px 3px);
}
.wb-splashOrb{
  position:absolute; border-radius:50%; pointer-events:none; filter:blur(12px); opacity:.6;
  background:radial-gradient(circle at 34% 30%, rgba(255,255,255,.92), rgba(255,158,196,.50) 46%, rgba(255,158,196,0) 72%);
}
.wb-splashOrb.o1{ width:128px; height:128px; left:-34px; top:14% }
.wb-splashOrb.o2{ width:84px;  height:84px;  right:-18px; top:34% }
.wb-splashOrb.o3{ width:64px;  height:64px;  left:16%; bottom:8% }
.wb-splashBody{
  position:relative; z-index:3; width:100%; display:flex; flex-direction:column; justify-content:center;
  padding:22px 24px 56px; container-type:inline-size;
}
/**
 * 开屏文字（2026-12-07 静态版式，用户逐格定稿）：
 *
 *   你 的 灵 感 也 会
 *                 萌 发
 *                   交 织
 *                     填 满 我
 *           那 我 也 会 是 你 的 画 布 么 ？
 *
 * 14 列网格，每字 1em；五行的起始列是 1 / 5 / 6 / 7 / 4（按设计稿量出来的）。
 * 由此成立的对齐：萌↔也、交↔发、织↔填、填满我↔会是你。
 * 改任何一个字，都要同步改下面 .wb-lN 的列号，否则整首诗的读法就断了。
 * 字号用容器查询按面板宽度缩，保证 14 列永远放得下；letter-spacing 必须为 0。
 */
.wb-poem{
  display:grid; grid-template-columns:repeat(14, 1em);
  color:var(--wb-splash-ink);
  font-family:"PingFang SC","Microsoft YaHei UI Light","Microsoft YaHei UI","Source Han Sans SC","Noto Sans SC","Hiragino Sans GB",sans-serif;
  font-size:22px; line-height:1.95; font-weight:300;
  letter-spacing:0; font-kerning:none;
  text-shadow:0 1px 0 rgba(0,0,0,.12);
}
@supports (container-type:inline-size){
  .wb-poem{ font-size:min(22px, calc(100cqw / 14)) }
}
.wb-poem > span{ white-space:nowrap }
.wb-l1{ grid-column:1 / span 6;  grid-row:1 }
.wb-l2{ grid-column:5 / span 2;  grid-row:2 }
.wb-l3{ grid-column:6 / span 2;  grid-row:3 }
.wb-l4{ grid-column:7 / span 3;  grid-row:4 }
.wb-l5{ grid-column:4 / span 11; grid-row:5 }
/* 英文替换页：语序装不下对齐装置，只做文字，不加元素 */
.wb-splashEnPage{ display:flex; flex-direction:column; gap:.9em; max-width:22em }
.wb-splashEnPage p{
  margin:0; color:var(--wb-splash-dim);
  font-family:"Gabriola","Segoe Script","Lucida Handwriting","Brush Script MT","Palatino Linotype",cursive;
  font-style:italic; font-size:16px; line-height:1.7;
}
.wb-splashFoot{
  position:absolute; left:20px; bottom:16px; z-index:4;
  display:flex; align-items:center; gap:6px;
  color:var(--wb-splash-dim); font:var(--dsw-font-xxxs-11);
}
.wb-splashFoot::before{ content:'✦'; color:var(--wb-cute-1) }
/* 品牌名就是语言开关：不加图标、不加第二个按钮 */
.wb-splashBrand{
  margin:0; padding:0; border:0; background:none; color:inherit; font:inherit;
  cursor:pointer; border-bottom:1px dotted rgba(255,255,255,.3);
}
.wb-splashBrand:hover{ color:var(--wb-splash-ink) }
.wb-splashBrand:focus-visible{ outline:2px solid rgba(255,158,196,.85); outline-offset:2px }
.wb-splashGo{
  align-self:flex-start; margin-top:26px; height:34px; padding:0 20px; border:0; border-radius:999px;
  color:#3a1f2b; font:var(--dsw-font-xxs-12); font-weight:700; cursor:pointer;
  background:linear-gradient(135deg, var(--wb-cute-1), var(--wb-cute-2));
  box-shadow:0 8px 22px rgba(255,143,177,.36);
}
.wb-splashGo:focus-visible{ outline:2px solid rgba(255,158,196,.85); outline-offset:3px }

/* ── 引导页：可爱化（2026-12-03）——只覆盖外观，不改结构/文案契约 ── */
.wb-overlayCharm{
  background:
    radial-gradient(120% 90% at 50% 0%, rgba(255,158,196,.20), transparent 58%),
    rgba(0,0,0,.42);
}
.wb-modalCharm{
  --wb-cute-1:#ff9ec4; --wb-cute-2:#ffc48c;
  width:min(560px, 94vw); height:auto; max-height:min(88vh, 640px);
  border-radius:20px; border:1px solid rgba(255,158,196,.38);
  box-shadow:0 20px 60px rgba(0,0,0,.34), 0 0 0 6px rgba(255,158,196,.08);
  animation:wbCharmPop .3s cubic-bezier(.2,1.3,.4,1) both;
}
.wb-charmHead{
  gap:10px;
  background:linear-gradient(120deg, rgba(255,158,196,.18), rgba(255,196,140,.13));
  border-bottom:1px solid rgba(255,158,196,.22);
}
.wb-charmMascot{
  position:relative; width:46px; height:46px; flex:none;
  border-radius:46% 54% 52% 48% / 50% 46% 54% 50%;
  background:radial-gradient(circle at 32% 26%, #fff8f3, #ffd0de 58%, #f7a8c3);
  box-shadow:inset 0 -6px 10px rgba(122,58,84,.10), 0 6px 16px rgba(247,166,192,.35);
  animation:wbMascotBob 3.2s ease-in-out infinite;
}
.wb-charmMascotEye{ position:absolute; top:18px; width:5px; height:7px; border-radius:50%; background:#4a2b39 }
.wb-charmMascotEye.l{ left:13px }
.wb-charmMascotEye.r{ right:13px }
.wb-charmMascotMouth{
  position:absolute; left:50%; top:28px; width:10px; height:6px; margin-left:-5px;
  border-radius:0 0 10px 10px; background:#4a2b39;
}
.wb-charmMascotBlush{ position:absolute; top:26px; width:8px; height:4px; border-radius:50%; background:rgba(255,120,160,.55) }
.wb-charmMascotBlush.l{ left:6px }
.wb-charmMascotBlush.r{ right:6px }
.wb-charmHeadText{ display:flex; flex-direction:column; min-width:0 }
.wb-modalCharm .wb-modalTitle{ font-size:13px }
.wb-charmSub{ margin-top:2px; color:var(--dsw-alias-label-tertiary); font:var(--dsw-font-xxxs-11) }
.wb-charmSkip{ opacity:.78 }
.wb-charmBody{ gap:10px; padding:12px }
.wb-charmBubble{
  position:relative; margin:2px 0; padding:10px 12px; border-radius:14px;
  background:var(--dsw-alias-bg-layer-2); border:1px solid rgba(255,158,196,.24);
}
.wb-charmBubble::before{
  content:''; position:absolute; left:20px; top:-6px; width:10px; height:10px; border-radius:2px;
  background:inherit; border-left:1px solid rgba(255,158,196,.24); border-top:1px solid rgba(255,158,196,.24);
  transform:rotate(45deg);
}
.wb-charmBubble .wb-onboardLead{ margin:0; padding:0; border:0; font-weight:600; line-height:1.72 }
.wb-modalCharm .wb-stepBar{ gap:8px; margin:2px 0 6px }
.wb-modalCharm .wb-stepChip{
  height:26px; line-height:26px; padding:0 11px; border-radius:999px;
  transform:rotate(-1.2deg);
  transition:transform .14s ease, background .14s ease, color .14s ease, border-color .14s ease;
}
.wb-modalCharm .wb-stepChip:nth-child(2n){ transform:rotate(1.1deg) }
.wb-modalCharm .wb-stepChip:hover{ transform:translateY(-1px) rotate(0) scale(1.03); border-color:rgba(255,158,196,.55) }
.wb-modalCharm .wb-stepChip.done{ color:#3d7a54; border-color:rgba(61,122,84,.45); background:rgba(61,122,84,.10) }
.wb-modalCharm .wb-stepChip.on{
  color:#3a1f2b; border-color:transparent;
  background:linear-gradient(135deg, var(--wb-cute-1), var(--wb-cute-2));
  box-shadow:0 4px 12px rgba(255,143,177,.35);
}
.wb-charmList{ list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:7px }
.wb-charmList>li{
  position:relative; padding:8px 10px 8px 30px; border-radius:12px; line-height:1.85;
  background:var(--dsw-alias-bg-layer-1); border:1px dashed rgba(255,158,196,.32);
  animation:wbSplashRise .32s both;
}
.wb-charmList>li:nth-child(2){ animation-delay:.05s }
.wb-charmList>li:nth-child(3){ animation-delay:.10s }
.wb-charmList>li:nth-child(4){ animation-delay:.15s }
.wb-charmList>li::before{ content:'✿'; position:absolute; left:10px; top:7px; color:var(--wb-cute-1); font-size:12px }
.wb-charmFootNote{ color:var(--dsw-alias-label-tertiary) }

@keyframes wbSplashRise{ from{ opacity:0; transform:translateY(8px) } to{ opacity:1; transform:none } }
@keyframes wbFloat{ 0%,100%{ transform:translate3d(0,0,0) } 50%{ transform:translate3d(0,-14px,0) } }
@keyframes wbMascotBob{ 0%,100%{ transform:translateY(0) rotate(-2deg) } 50%{ transform:translateY(-3px) rotate(2deg) } }
@keyframes wbCharmPop{ from{ opacity:0; transform:translateY(10px) scale(.96) } to{ opacity:1; transform:none } }
@media (prefers-reduced-motion: reduce){
  .wb-charmMascot, .wb-modalCharm, .wb-charmList>li{ animation:none !important }
}
`

    const SESSION_ATTR = '[data-sidebar-right-session]'

    function domSessionId(el) {
      try {
        const owner = el && el.closest ? el.closest(SESSION_ATTR) : null
        const id = owner && owner.dataset ? owner.dataset.sidebarRightSession : null
        return typeof id === 'string' && id !== '' ? id : null
      } catch {
        return null
      }
    }

    let SESSION_ID = null

    function staleReasonText(result, state) {
      const code = result?.code ?? state?.errorCode ?? ''
      const http = result?.httpStatus ?? 0
      const detail = result?.message ?? state?.error ?? ''
      if (http === 401 || code === 'UNAUTHORIZED') return '原因：未登录/会话失效 —— 先在本窗口重新登录，再刷新。'
      if (http === 404 || code === 'NOT_FOUND' || code === 'INVALID_ACTION') {
        return '原因：宿主还没加载新版插件（路由 404）—— 重启 DSH 后再刷新。'
      }
      if (code === 'WORKSPACE_UNRESOLVED') return '原因：没定位到工作区 —— 把这个会话开在世界书工作区目录里，或点「检查工作区」。'
      if (code === 'FEATURE_DISABLED') return '原因：相关能力被关掉了 —— 去「设置 → 面板设置 → 能力开关」里打开。'
      if (detail) {
        const meta = [http ? `HTTP ${http}` : null, result?.ms ? `${result.ms}ms` : null]
          .filter(Boolean)
          .join(' · ')
        return `原因：${detail}${code ? `（${code}）` : ''}${meta ? `〔${meta}〕` : ''}`
      }
      const raw = result?.body ? ` 原始响应：${String(result.body).slice(0, 120)}` : ''
      const why = result?.error ? ` 错误原文：${String(result.error).slice(0, 160)}` : ''
      const authHint =
        Number(result?.httpStatus) === 401
          ? '这是**鉴权没过**：请求被拦在插件路由之前（401 unauthorized）。请用 DSH 给出的那个带 token 的地址打开页面，别自己手敲 127.0.0.1 端口。'
          : '宿主可能还没重启，或插件没加载（重启 DSH 后再点刷新）。'
      return `原因：请求发出去了但没有拿到可用数据（${result?.httpStatus ? `HTTP ${result.httpStatus}` : '无响应'}${result?.ms ? ` · ${result.ms}ms` : ''}）。${authHint}${why}${raw}`
    }

    let SEEN_SESSION = null

    async function callAction(action, extra = {}, sessionId) {
      const delays = [0, 400, 1200]
      const TIMEOUT_MS = 8000

      const targets = apiTargets()
      let last = null
      for (const delay of delays) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay))

        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null
        const startedAt = Date.now()

        let sawNonJson = null
        for (const target of targets) {
        try {
          const res = await fetch(target, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, sessionId: sessionId ?? SESSION_ID, ...extra }),
            signal: controller?.signal,
          })
          if (timer) clearTimeout(timer)
          const ms = Date.now() - startedAt
          const text = await res.text().catch(() => '')
          let data = null
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = null
          }
          if (!data) {
            sawNonJson = {
              ok: false,
              httpStatus: res.status,
              ms,
              body: String(text).slice(0, 200),
              error: `HTTP ${res.status}（响应不是 JSON：${String(text).slice(0, 80) || '空'}）`,
            }
            continue
          }

          if (data.ok === false && ['UNAUTHORIZED', 'NOT_FOUND', 'INVALID_ACTION'].includes(data.code)) {
            rememberFailure({ action, targets, httpStatus: res.status, code: data.code, error: data.message ?? null })
            return { ...data, httpStatus: res.status }
          }
          clearLastFailure()
          return { ...data, httpStatus: res.status, ms }
        } catch (error) {
          if (timer) clearTimeout(timer)
          const aborted = error?.name === 'AbortError'
          last = {
            ok: false,
            httpStatus: 0,
            ms: Date.now() - startedAt,
            error: aborted ? `请求超时（${TIMEOUT_MS}ms 没有响应）` : (error?.message ?? String(error)),
          }
        }
        }

        if (sawNonJson) {
          last = sawNonJson

          if (sawNonJson.httpStatus && sawNonJson.httpStatus < 500) {
            rememberFailure({ action, targets, httpStatus: sawNonJson.httpStatus, error: sawNonJson.error, body: sawNonJson.body })
            return last
          }
        }
      }
      const finalFailure = last ?? { ok: false, httpStatus: 0, error: '请求失败（没有可用响应）' }
      rememberFailure({ action, targets, httpStatus: finalFailure.httpStatus ?? 0, error: finalFailure.error })
      return finalFailure
    }

    function relPath(p, root) {
      if (typeof p !== 'string' || p === '') return '—'
      const norm = (s) => String(s).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
      const a = norm(p)
      const r = norm(root ?? '')
      if (r) {
        const al = a.toLowerCase()
        const rl = r.toLowerCase()
        if (al === rl) return '.'
        if (al.startsWith(`${rl}/`)) return a.slice(r.length + 1)
      }
      const segs = a.split('/').filter(Boolean)
      const tail = segs.slice(-2).join('/')
      return segs.length > 2 ? `…/${tail}` : tail
    }

    function fmtNum(n) {
      if (typeof n !== 'number' || !isFinite(n)) return '—'
      return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    function fmtBytes(n) {
      if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '—'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(2)} MB`
    }

    async function writeClipboard(text) {
      if (text === '') return false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {

      }
      try {
        if (typeof document === 'undefined' || !document.body) return false
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', 'readonly')
        ta.style.position = 'fixed'
        ta.style.top = '-1000px'
        document.body.appendChild(ta)
        ta.select()
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
        document.body.removeChild(ta)
        return ok === true
      } catch {
        return false
      }
    }

    const FILE_MANAGER_IDS = ['explorer', 'finder', 'filemanager']

    async function openDirectory(dirPath) {
      if (typeof dirPath !== 'string' || dirPath === '') return { ok: false, reason: '没有可用路径' }
      let ids
      try {
        const res = await fetch('open-in-app/apps', { headers: { accept: 'application/json' } })
        if (!res.ok) return { ok: false, reason: `应用列表 HTTP ${res.status}` }
        const data = await res.json().catch(() => null)
        ids = Array.isArray(data?.apps) ? data.apps : []
      } catch (error) {
        return { ok: false, reason: error?.message ?? '应用列表请求失败' }
      }
      const app = FILE_MANAGER_IDS.find((id) => ids.includes(id))
      if (!app) return { ok: false, reason: '主机没探测到文件管理器' }
      try {
        const res = await fetch('open-in-app/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ app, path: dirPath }),
        })
        if (res.ok) return { ok: true }
        let reason = `打开失败 HTTP ${res.status}`
        try {
          const data = await res.json()
          if (data?.message) reason = data.message
        } catch {

        }
        return { ok: false, reason }
      } catch (error) {
        return { ok: false, reason: error?.message ?? '打开请求失败' }
      }
    }

    function dirOf(p) {
      if (typeof p !== 'string' || p === '') return null
      const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
      return cut > 0 ? p.slice(0, cut) : null
    }

    let REMOTE_SERVICE = null
    let PLUGIN_CTX = null

    function getRemote() {
      if (REMOTE_SERVICE && REMOTE_SERVICE.session) return REMOTE_SERVICE
      try {
        const viaGet = PLUGIN_CTX?.get?.('remote')
        if (viaGet && viaGet.session) return viaGet
      } catch {

      }
      return null
    }

    async function openPathViaSession(pathToOpen, { reveal = false } = {}) {
      if (typeof pathToOpen !== 'string' || pathToOpen === '') return { ok: false, reason: '没有可用路径' }
      const remote = getRemote()
      const api = remote?.session
      if (!api || typeof api.openWorkspacePath !== 'function' || api.canOpenWorkspacePath?.() === false) {
        return { ok: false, reason: '当前宿主没有可用的会话远程通道' }
      }
      try {
        const res = await api.openWorkspacePath(reveal ? { path: pathToOpen, action: 'reveal' } : { path: pathToOpen })

        if (res && res.ok === false) {
          return { ok: false, reason: res.error?.message ?? res.error?.code ?? '会话远程未打开该路径' }
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, reason: error?.message ?? '会话远程调用失败' }
      }
    }

    function makeLaunchPrompt(result) {
      const md = result?.taskMdPath
      if (typeof md !== 'string' || md === '') return ''
      if (typeof result.launchPrompt === 'string' && result.launchPrompt !== '') return result.launchPrompt

      return `读取 ${md} 并按其要求完成世界书。`
    }

    function pickPayload(data) {
      if (!data || typeof data !== 'object') return null
      const inner = data.result

      if (inner && typeof inner === 'object') return inner
      if (typeof data.action === 'string') return data
      if ('route' in data) return null
      return data
    }

    function splitDocBlocks(text) {
      const lines = String(text ?? '').split(/\r?\n/)
      const blocks = []
      const FIELD_RE = /^(简介|详情|用户原文|来源|AI\s?补充)\s*[：:]\s*(.*)$/

      let cur = null
      let field = null

      const pushField = (name, from) => {
        field = { kind: 'field', name, from, to: from, lines: [] }
        cur.fields.push(field)
      }

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const no = i + 1

        if (/^#\s+/.test(line)) {
          cur = { kind: 'entry', name: line.replace(/^#\s+/, '').trim(), from: no, to: no, fields: [], lead: [] }
          blocks.push(cur)
          field = null
          continue
        }
        if (/^##\s+/.test(line)) {
          cur = { kind: 'child', name: line.replace(/^##\s+/, '').trim(), from: no, to: no, fields: [], lead: [] }
          blocks.push(cur)
          field = null
          continue
        }
        if (!cur) continue
        cur.to = no
        const m = FIELD_RE.exec(line)
        if (m) {
          const raw = m[1].replace(/\s/g, '')
          const name = raw === '来源' ? '用户原文' : raw === 'AI补充' ? 'AI 补充' : raw
          pushField(name, no)
          field.lines.push(m[2])
          continue
        }
        if (field) {
          field.lines.push(line)
          field.to = no
        } else {
          cur.lead.push(line)
        }
      }

      for (const b of blocks) {
        for (const f of b.fields) {
          while (f.lines.length && f.lines[0].trim() === '') f.lines.shift()
          while (f.lines.length && f.lines[f.lines.length - 1].trim() === '') f.lines.pop()
        }
        b.fields = b.fields.filter((f) => f.lines.length > 0)
      }
      return blocks
    }

    function renderFieldLines(lines) {
      const out = []
      let buf = []
      const flush = () => {
        if (!buf.length) return
        out.push(h('p', { className: 'wb-prose', key: `p${out.length}` }, buf.join('\n')))
        buf = []
      }
      for (const line of lines) {
        const t = line.trim()
        if (t.startsWith('>')) {
          flush()
          out.push(h('div', { className: 'wb-quote', key: `q${out.length}` }, t.replace(/^>\s?/, '')))
          continue
        }

        if (/^https?:\/\/\S+$/.test(t) || /^[^\s].*#\d+/.test(t) || /\.(txt|md|docx|html?|jsonl|zip)$/i.test(t)) {
          flush()
          out.push(h('code', { className: 'wb-locator', key: `l${out.length}` }, t))
          continue
        }
        buf.push(line)
      }
      flush()
      return out
    }

    function renderDocBlock(b, key) {
      const badge = h('span', { className: 'wb-lines', title: '在文件里的行区间（改的时候直接说第几行）' }, `L${b.from}-${b.to}`)
      if (b.kind === 'field') {
        return h(
          'div',
          { className: 'wb-fieldBlk', key },
          h('span', { className: 'wb-fieldBlkName' }, b.name),
          ...renderFieldLines(b.lines),
          badge,
        )
      }
      return h(
        'div',
        { className: 'wb-blk', key },
        h(
          'div',
          { className: 'wb-blkHead' },
          h('span', { className: `wb-blkName${b.kind === 'child' ? ' sub' : ''}` }, b.name),
          badge,
        ),
        b.lead.length ? h('p', { className: 'wb-prose' }, b.lead.join('\n')) : null,
        ...b.fields.map((f, i) => renderDocBlock(f, `${key}-f${i}`)),
      )
    }

    function mergeResult(prev, next) {
      if (!prev) return next
      if (!next) return prev
      const out = { ...next }
      for (const k of Object.keys(prev)) {
        if (out[k] === undefined) out[k] = prev[k]
      }
      return out
    }

    function Zone(props) {
      return h(
        'section',
        { className: `wb-zone${props.className ? ` ${props.className}` : ''}` },
        h('h4', { className: 'wb-zoneHead' }, props.title),
        props.children,
      )
    }

    function LedSwitch(props) {
      const { label, desc, checked, onChange, danger = false, disabled = false } = props
      return h(
        'label',
        {
          className: `wb-led${checked ? ' on' : ''}${danger ? ' danger' : ''}${disabled ? ' disabled' : ''}`,
          key: label,
          title: desc,
        },
        h('input', {
          type: 'checkbox',
          checked,
          disabled,
          onChange: (ev) => {
            if (disabled) return
            onChange(ev.target.checked)
          },
        }),
        h('span', { className: 'wb-ledTrack' }, h('span', { className: 'wb-ledKnob' })),
        h(
          'span',
          { className: 'wb-ledMain' },
          h('span', { className: 'wb-ledTitle' }, label),
          desc ? h('span', { className: 'wb-ledDesc' }, desc) : null,
        ),
      )
    }

    function LedGroup(props) {
      const { label, desc, checked, onChange, children } = props
      return h(
        'details',
        { className: 'wb-dd wb-details wb-ledGroup', key: label },
        h(
          'summary',
          {
            className: 'wb-ddHead',

            onClick: (ev) => {
              if (ev.target && ev.target.closest && ev.target.closest('.wb-led')) ev.preventDefault()
            },
          },
          h(
            'label',
            { className: `wb-led${checked ? ' on' : ''}`, style: { flex: 1, margin: 0 }, title: desc },
            h('input', { type: 'checkbox', checked, onChange: (ev) => onChange(ev.target.checked) }),
            h('span', { className: 'wb-ledTrack' }, h('span', { className: 'wb-ledKnob' })),
            h('span', { className: 'wb-ledMain' }, h('span', { className: 'wb-ledTitle' }, label), desc ? h('span', { className: 'wb-ledDesc' }, desc) : null),
          ),
          h('span', { className: 'wb-ddChev' }),
        ),
        h('div', { className: 'wb-ddBody' }, children),
      )
    }

    function Card(props) {
      const [open, setOpen] = React.useState(props.defaultOpen !== false)
      return h(
        'details',
        {
          className: 'wb-dd card',
          style: typeof props.order === 'number' ? { order: props.order } : undefined,
          'data-order': typeof props.order === 'number' ? String(props.order) : undefined,
          open,

          onToggle: (ev) => {
            if (ev.target !== ev.currentTarget) return
            setOpen(Boolean(ev.target.open))
          },
        },
        h('summary', { className: 'wb-ddHead' }, h('span', { className: 'wb-ddValue' }, props.title ?? ''), h('span', { className: 'wb-ddChev' })),
        h(
          'div',
          { className: 'wb-ddBody' },
          props.children,
          props.hint ? h('p', { className: 'wb-cardHint' }, props.hint) : null,
        ),
      )
    }

    function WbDropdown(props) {
      const { value = '', options = [], groups = null, onPick, placeholder = '请选择', title = '', wide = false, compact = false, disabled = false, empty = '（暂无选项）' } = props
      const [open, setOpen] = React.useState(false)
      const [box] = React.useState(() => ({ current: null }))

      React.useEffect(() => {
        if (!open) return undefined
        const close = () => setOpen(false)
        const onDoc = (ev) => {
          const el = box.current
          if (el && !el.contains(ev.target)) setOpen(false)
        }

        const onKey = (ev) => {
          if (ev.key === 'Escape') close()
        }
        if (typeof document !== 'undefined' && document.addEventListener) {
          document.addEventListener('mousedown', onDoc)
          document.addEventListener('keydown', onKey)
        }
        return () => {
          if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('mousedown', onDoc)
            document.removeEventListener('keydown', onKey)
          }
        }
      }, [open])

      const list = groups ? groups.reduce((acc, group) => acc.concat(group.items ?? []), []) : options
      const current = list.find((item) => String(item.value) === String(value))
      const pick = (next) => {
        setOpen(false)
        onPick?.(next)
      }
      const renderOption = (item) =>
        h(
          'button',
          {
            type: 'button',
            className: `wb-ddOption${String(item.value) === String(value) ? ' on' : ''}`,
            key: `o-${item.value}`,
            onClick: () => pick(item.value),
          },
          item.label,
        )

      return h(
        'details',
        {
          className: `wb-dd${wide ? ' fill' : ''}${compact ? ' compact' : ''}`,
          open,
          ref: (el) => {
            box.current = el
          },
          onToggle: (ev) => {

            if (ev.target !== ev.currentTarget) return
            setOpen(Boolean(ev.target.open))
          },
        },
        h(
          'summary',
          {
            className: 'wb-ddHead',
            title: title || (disabled ? '当前不可用' : placeholder),
            onClick: (ev) => {
              if (disabled) ev.preventDefault()
            },
          },
          h('span', { className: 'wb-ddValue' }, current ? current.label : placeholder),
          h('span', { className: 'wb-ddChev' }),
        ),
        h(
          'div',
          { className: 'wb-ddBody' },
          list.length === 0
            ? h('div', { className: 'wb-ddGroupLabel' }, empty)
            : groups
              ? groups.map((group) =>
                  h(
                    'div',
                    { key: `g-${group.label}` },
                    h('div', { className: 'wb-ddGroupLabel' }, group.label),
                    ...(group.items ?? []).map(renderOption),
                  ),
                )
              : options.map(renderOption),
        ),
      )
    }

    function Fold(props) {
      return h(
        'details',
        { className: `wb-dd wb-details${props.className ? ` ${props.className}` : ''}`, style: props.style },
        h('summary', { className: 'wb-ddHead' }, h('span', { className: 'wb-ddValue' }, props.summary), h('span', { className: 'wb-ddChev' })),
        h('div', { className: 'wb-ddBody' }, props.children),
      )
    }

    function WorldbookBody(props) {
      const sessionId = props?.sessionId ?? null
      if (sessionId && sessionId !== SESSION_ID) SESSION_ID = sessionId

      const [elRef] = React.useState(() => ({ current: null }))
      const rootRef = (el) => {
        elRef.current = el ?? null
      }

      const sidOf = () => domSessionId(elRef.current) ?? SESSION_ID

      const [workspaceRef] = React.useState(() => ({ current: null }))

      const send = (action, extra = {}) =>
        callAction(
          action,
          {
            cwd: workspaceRef.current ?? undefined,
            ...extra,
          },
          sidOf(),
        )

      const liveSession = domSessionId(elRef.current)

      const [state, setState] = React.useState({ busy: null, error: null, phase: 'idle', result: null })

      const [live, setLive] = React.useState(null)

      const [, setClockTick] = React.useState(0)

      const heartbeatRef = React.useRef(null)

      /**
       * 面板设置（2026-12-05 用户裁决：**服务侧统一保存，全局一份**）。
       *
       * 以前设置只写浏览器 localStorage：面板看着"开着"，但 agent 读的是工作区
       * `settings.json` / `features.json`（复位工作区就丢了）→ 回落默认全关，
       * 于是出现"面板明明开着、agent 说没开"。现在只有**一个写入口**：
       * `send('settings', { patch })` → 服务端原子写 settings.json + 联动 features.json
       * （并在数据目录留一份镜像）。localStorage 不再读写。
       */
      const [localSettings, setLocalSettings] = React.useState({})

      /** 打开面板时从服务端拉一次真实设置（浏览器缓存里没有权威值）。 */
      const loadServerSettings = React.useCallback(async () => {
        try {
          const data = await send('settings')
          const p = pickPayload(data) ?? data ?? {}
          if (p?.ok === false) return
          const next = p?.settings ?? p?.result?.settings ?? null
          if (next && typeof next === 'object') setLocalSettings(next)
        } catch {
          /* 拉不到就用回执里已有的 settings，UI 不会空 */
        }
      }, [])

      const patchLocalSettings = React.useCallback((patch) => {
        setLocalSettings((prev) => ({ ...prev, ...patch }))
        void (async () => {
          try {
            const data = await send('settings', { patch })
            const p = pickPayload(data) ?? data ?? {}
            if (p?.ok === false) {
              setNotice(`设置没存上：${p.error ?? p.message ?? '未知原因'}`)
              return
            }
            if (p?.settings && typeof p.settings === 'object') setLocalSettings(p.settings)
          } catch (error) {
            setNotice(`设置没存上：${error?.message ?? String(error)}`)
          }
        })()
      }, [])
      const [syncInfo, setSyncInfo] = React.useState(null)

      const [probeInfo, setProbeInfo] = React.useState(null)
      const [probeBusy, setProbeBusy] = React.useState(false)
      const [checked, setChecked] = React.useState({})

      const [roles, setRoles] = React.useState({})

      const [inventoryOpen, setInventoryOpen] = React.useState(false)

      const [openGids, setOpenGids] = React.useState([])

      const shellRef = React.useRef(null)
      const loadEndRef = React.useRef(null)
      const bodyScrollRef = React.useRef(null)
      const [sheetTop, setSheetTop] = React.useState(0)

      React.useEffect(() => {
        const last = openGids[openGids.length - 1]
        if (!last) return
        try {
          const el = typeof document !== 'undefined' ? document.getElementById(`wb-inv-${last}`) : null
          if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
        } catch {

        }
      }, [openGids.join(',')])

      const [runMode, setRunMode] = React.useState('full')

      const [docsQuickOpen, setDocsQuickOpen] = React.useState(false)

      const [importOpen, setImportOpen] = React.useState(false)

      const [importGroups, setImportGroups] = React.useState([{ id: 0, mode: 'pick', name: '', files: [], links: [{ url: '', name: '' }] }])
      const [importBusy, setImportBusy] = React.useState(null)

      const [importHint, setImportHint] = React.useState(null)

      const [newGroupName, setNewGroupName] = React.useState('')
      const [regroupBusy, setRegroupBusy] = React.useState(null)
      const [draggingId, setDraggingId] = React.useState(null)
      const [dragOverGid, setDragOverGid] = React.useState(null)

      const [prodTab, setProdTab] = React.useState('book')

      const [runGroup, setRunGroup] = React.useState(null)

      const [wbTab, setWbTab] = React.useState('book')
      const [wbGid, setWbGid] = React.useState(null)

      const [pageQuery, setPageQuery] = React.useState('')
      const pageHitRef = React.useRef(-1)

      const fileInputRef = React.useState(() => ({ current: null }))[0]
      const importTargetIdRef = React.useState(() => ({ current: null }))[0]
      const [prompt, setPrompt] = React.useState('')
      const [promptTouched, setPromptTouched] = React.useState(false)

      const [promptName, setPromptName] = React.useState('')

      const [worldbook, setWorldbook] = React.useState(null)

      const [view, setView] = React.useState('flow')

      const [products, setProducts] = React.useState(null)

      const [hostVersion, setHostVersion] = React.useState(null)

      const [fileMode, setFileMode] = React.useState(false)
      const [docsTree, setDocsTree] = React.useState(null)
      const [docsBusy, setDocsBusy] = React.useState(false)
      const [docsErr, setDocsErr] = React.useState(null)
      const [docFile, setDocFile] = React.useState(null)
      const [revs, setRevs] = React.useState(null)

      const [copied, setCopied] = React.useState(null)

      const [notice, setNotice] = React.useState(null)

      const [ask, setAsk] = React.useState(null)

      const [peakAsk, setPeakAsk] = React.useState(null)

      const [onboardOpen, setOnboardOpen] = React.useState(false)
      const [onboardClosed, setOnboardClosed] = React.useState(false)

      const [splashClosed, setSplashClosed] = React.useState(false)
      /** 开屏语言：进面板时定一次；左下角「世界书助手」点击切换，不随重渲染乱跳。 */
      const [splashLang, setSplashLang] = React.useState(pickSplashLang)
      const [onboardStep, setOnboardStep] = React.useState(0)
      const [migrateNote, setMigrateNote] = React.useState(null)

      const [, tick] = React.useState(0)

      React.useEffect(() => {

        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

        const sessionSeen = { current: typeof document !== 'undefined' ? domSessionId(elRef.current) : null }
        const t = setInterval(() => {
          if (hidden()) return
          const next = domSessionId(elRef.current)
          if (next === sessionSeen.current) return
          sessionSeen.current = next
          tick((n) => n + 1)
        }, 1000)
        const onVisible = () => {
          if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
          tick((n) => n + 1)
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(t)
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])

      React.useEffect(() => {
        if (!importOpen) return undefined
        const onKeyDown = (ev) => {
          if (ev.key !== 'Escape') return
          const dirty = importGroups.some(
            (group) =>
              (group.files ?? []).length > 0 ||
              (group.links ?? []).some((link) => String(link?.url ?? '').trim() || String(link?.name ?? '').trim()),
          )
          if (dirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm('还有没导入的内容，确定关掉吗？')) return
          }
          setImportOpen(false)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [importOpen, importGroups])

      /**
       * 智能导入里的文件拖拽（2026-12-04 修：拖拽劫持把宿主拖拽层卡死）。
       *
       * 旧实现：window 上 **capture** 监听 4 个拖拽事件，**无条件** `preventDefault()`
       * 且区域外也 `stopPropagation()`。后果：宿主（DSH）自己的拖拽状态机收不到
       * dragenter/dragleave/drop，计数永远回不到 0 → 全屏拖拽遮罩关不掉，只能重启 DSH。
       *
       * 新契约：
       *   · **只在 `.wb-drop` 区域里接管**；区域外一个字节都不碰（宿主原生行为照旧）；
       *   · 区域内的 dragenter/dragover 才 preventDefault（允许 drop），并挡住宿主（它的遮罩不弹）；
       *   · drop / 拖出区域 / 弹窗关闭 时，**主动给宿主补一次 dragleave + dragend**，
       *     把它的计数复位 —— "导入结束恢复原生行为"就是这一步；
       *   · 补发用 `Event` 而不是 `DragEvent`：宿主只做计数/显隐，不需要 dataTransfer。
       */
      React.useEffect(() => {
        if (!importOpen) return undefined
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const TYPES = ['dragenter', 'dragover', 'dragleave', 'drop']
        const zoneOf = (target) =>
          target && typeof target.closest === 'function' ? target.closest('.wb-drop, [data-wb-drop]') : null

        /** 让宿主把"正在拖拽"的计数复位（它没收到我们的 drop/leave，只能在这里补）。 */
        const resetHostDrag = () => {
          try {
            const target = typeof document !== 'undefined' ? document.documentElement : null
            if (!target || typeof target.dispatchEvent !== 'function' || typeof Event !== 'function') return
            for (const type of ['dragleave', 'dragend']) {
              target.dispatchEvent(new Event(type, { bubbles: true, cancelable: false }))
            }
          } catch {
            /* 宿主实现变了也不该把面板带崩 */
          }
        }

        let tookOver = false
        const onDrag = (ev) => {
          const zone = zoneOf(ev.target)
          // 区域外：完全不干预（这是卡死的根因，别再加 preventDefault / stopPropagation）
          if (!zone) return

          if (ev.type === 'dragenter' || ev.type === 'dragover') {
            if (typeof ev.preventDefault === 'function') ev.preventDefault()
            if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
            if (ev.type === 'dragover' && ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'
            tookOver = true
            return
          }
          if (ev.type === 'dragleave') {
            // 拖出虚线框：把宿主复位，它下次还能正常接管
            if (tookOver) resetHostDrag()
            return
          }
          if (ev.type === 'drop') {
            if (typeof ev.preventDefault === 'function') ev.preventDefault()
            if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
            const gid = Number(zone.getAttribute ? zone.getAttribute('data-wb-group') : NaN)
            if (!Number.isFinite(gid)) {
              setImportHint('请把文件拖到组下面的虚线框内 —— 松手在框外不算导入。')
              resetHostDrag()
              return
            }
            setImportHint(null)
            void addFilesToGroup(gid, ev.dataTransfer?.files)
            resetHostDrag()
          }
        }
        for (const type of TYPES) window.addEventListener(type, onDrag, true)
        return () => {
          for (const type of TYPES) window.removeEventListener(type, onDrag, true)
          // 弹窗关闭 / 面板卸载时也复位一次：拖到一半按 Esc、或直接点关闭，遮罩不能留着
          if (tookOver) resetHostDrag()
        }
      }, [importOpen])

      React.useEffect(() => {
        if (!liveSession) return
        if (SEEN_SESSION === null) {
          SEEN_SESSION = liveSession
          return
        }
        if (SEEN_SESSION === liveSession) return
        SEEN_SESSION = liveSession
        setChecked({})
        setInventoryOpen(false)
        setDocsQuickOpen(false)

        setWbGid(null)
        setRunGroup(null)

        workspaceRef.current = null

        void loadPipeline()
        setWorldbook(null)
        setNotice(null)
        setState({ busy: null, error: null, phase: 'idle', result: null })
        void refresh()
        void loadServerSettings()
        // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh 已由 SEEN_SESSION 去重
      }, [liveSession])

      const copy = React.useCallback(async (kind, text) => {
        const ok = await writeClipboard(String(text ?? ''))
        setCopied(ok ? kind : `fail:${kind}`)
        setTimeout(() => setCopied((c) => (c === kind || c === `fail:${kind}` ? null : c)), 2000)
      }, [])

      const applyResult = React.useCallback((data) => {
        if (!data) return
        const p = pickPayload(data)

        const learned = data.workspace ?? p?.workspace
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned

        const inferred = Array.isArray(data.warnings) ? data.warnings.find((warning) => warning?.code === 'WORKSPACE_INFERRED') : null
        if (inferred) setNotice(inferred.message ?? String(inferred))
        setState((s) => ({
          ...s,
          busy: null,
          phase: p?.phase ?? s.phase,

          result: mergeResult(s.result, p),
          error: data.ok === false ? explainStaleAction(data.error ?? p?.error ?? data.message ?? '执行失败') : null,
        }))
        const entries = p?.inventory?.entries
        if (Array.isArray(entries)) {
          const next = {}
          for (const e of entries) next[e.id] = e.checked === true
          setChecked(next)

          setRoles((r) => {
            const merged = { ...r }
            for (const e of entries) {
              if (merged[e.id] === undefined) merged[e.id] = e.role ?? e.suspectedRole ?? 'user-material'
            }
            return merged
          })
        }
      }, [])

      const run = React.useCallback(
        async (action, extra) => {

          const why = RETIRED[action]
          if (why) {
            setState((s) => ({ ...s, busy: null }))
            setNotice(`「${action}」在 2.1 已移除：${why}`)
            return { ok: false, action, code: 'ACTION_RETIRED', result: { ok: false, error: why, code: 'ACTION_RETIRED' } }
          }
          setState((s) => ({ ...s, busy: action, error: null }))

          const data = await send(action, extra)
          applyResult(data)
          return data
        },
        [applyResult, workspaceRef],
      )

      /**
       * 拉一次面板状态。
       *
       * `check: true` = **顺带做一次工作区体检**（顶栏「刷新」走的这条路）：
       * 服务端收到 `status{init:true}` 才会幂等建齐缺的目录。普通打开面板**不体检**，
       * 这样"工作室被删了"不会被悄悄建回来、按钮也才可能停在「检查工作区」（2026-12-04）。
       */
      const refresh = React.useCallback(async ({ check = false } = {}) => {

        workspaceRef.current = null
        const data = await send('status', check ? { init: true } : {})
        const p = pickPayload(data)
        const learned = data?.workspace ?? p?.workspace
        const previous = workspaceRef.current
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned

        if (typeof learned === 'string' && learned !== '' && previous !== null && previous !== learned) {
          setChecked({})
          setInventoryOpen(false)
          setDocFile(null)
          setDocsTree(null)
          setWorldbook(null)
          setWbGid(null)
          void loadBook()
          void loadDocs()
          void loadPipeline()
          setNotice(`已按当前会话切到工作区：${learned}`)
        }
        setState((s) => ({
          ...s,

          phase: p?.phase ?? s.phase,

          result: mergeResult(s.result, p),
          error: data.ok === false ? explainStaleAction(data.message ?? data.error) : null,
        }))
        const entries = p?.inventory?.entries
        if (Array.isArray(entries)) {
          const next = {}
          for (const e of entries) next[e.id] = e.checked === true
          setChecked(next)
          setRoles((r) => {
            const merged = { ...r }
            for (const e of entries) {
              if (merged[e.id] === undefined) merged[e.id] = e.role ?? e.suspectedRole ?? 'user-material'
            }
            return merged
          })
        }

        if (!promptTouched && typeof p?.prompt === 'string') setPrompt(p.prompt)

        heartbeatRef.current?.()
      }, [promptTouched])

      const validateAll = React.useCallback(async () => {
        const data = await run('validate', { scope: 'chapter' })
        const p = pickPayload(data) ?? {}
        if (p.ok === false && !p.text) {
          setNotice(`校验失败：${p.error ?? p.hint ?? '未知原因'}`)
          return
        }
        setState((s) => ({ ...s, result: { ...s.result, validationText: p.text ?? null } }))
        setNotice(p.ok === false ? '校验完成：有问题，见报告。' : '校验通过。')
      }, [run])

      const loadBook = React.useCallback(async () => {
        try {

          const sid = sidOf()
          const parts = [`sessionId=${encodeURIComponent(sid ?? '')}`]

          if (workspaceRef.current) parts.push(`cwd=${encodeURIComponent(workspaceRef.current)}`)
          const target = `${ROUTE}?${parts.join('&')}`
          const res = await fetch(target, { headers: { accept: 'application/json' } })
          const data = await res.json()
          setWorldbook(data?.worldbook ?? null)

          setProducts(data?.products ?? null)
          setHostVersion(typeof data?.version === 'string' ? data.version : null)

          const learned = data?.products?.cwd ?? data?.selectedCwd
          if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        } catch {
          setWorldbook(null)
          setProducts(null)
        }
      }, [])

      React.useEffect(() => {
        void refresh()

        void loadBook()
      }, [refresh, loadBook])

      const loadPipeline = React.useCallback(async () => {
        const data = await send('pipeline')
        const p = pickPayload(data)
        if (p?.ok) {
          setState((s) => ({
            ...s,
            result: mergeResult(s.result, {

              ok: true,
              offpeak: p.offpeak ?? s.result?.offpeak ?? null,
              settings: p.settings ?? s.result?.settings,
              promptLibrary: p.promptLibrary ?? s.result?.promptLibrary,

              ...(p.inventory ? { inventory: p.inventory } : {}),
              confirmed: p.confirmed ?? s.result?.confirmed ?? 0,
              hasManifest: p.hasManifest === true,
            }),
          }))
        }
      }, [])

      React.useEffect(() => {
        void loadPipeline()
      }, [loadPipeline])

      React.useEffect(() => {
        if (view !== 'book') return
        let alive = true
        const gid = wbGid ?? (result.group?.gid ?? null)
        ;(async () => {
          try {
            const sid = sidOf()
            const parts = [`sessionId=${encodeURIComponent(sid ?? '')}`]
            if (workspaceRef.current) parts.push(`cwd=${encodeURIComponent(workspaceRef.current)}`)
            if (gid) parts.push(`group=${encodeURIComponent(gid)}`)
            const res = await fetch(`${ROUTE}?${parts.join('&')}`, { headers: { accept: 'application/json' } })
            const data = await res.json()
            if (!alive) return
            setWorldbook(data?.worldbook ?? null)
            setProducts(data?.products ?? null)
            setHostVersion(typeof data?.version === 'string' ? data.version : null)
          } catch {
            if (alive) {
              setWorldbook(null)
              setProducts(null)
            }
          }
          const docsData = await send('list', { group: gid ?? undefined })
          if (!alive) return
          const r = docsData?.result ?? {}
          setDocsTree(r.tree ? { ...r.tree, docsDir: r.docsDir ?? null, exists: r.exists !== false } : { total: 0, categories: [], docsDir: null, exists: true })
          setDocFile(null)
        })()
        return () => {
          alive = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [view, wbTab, wbGid])

      const HEARTBEAT_KEYS = [
        'headline',
        'nowMs',
        'offpeak',
        'milestones',
        'counts',
        'lastWriteAt',
        'productAt',
        'writing',
        'confirmed',
        'hasInventory',
        'reported',
        'progressPath',
      ]
      React.useEffect(() => {
        let alive = true
        const pull = async () => {
          const data = await send('progress')
          if (!alive) return
          const p = pickPayload(data)
          if (!p?.ok) return
          setLive(p)
          setState((s) => {

            if (!s.result) return s
            const patch = { progress: p }
            for (const key of HEARTBEAT_KEYS) {
              if (p[key] !== undefined) patch[key] = p[key]
            }

            if (p.inventory) patch.inventory = p.inventory
            return { ...s, result: { ...s.result, ...patch } }
          })
        }
        void pull()

        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

        const clockTimer = { id: null }
        const startClock = () => {
          if (clockTimer.id) clearInterval(clockTimer.id)
          clockTimer.id = setInterval(() => {
            if (hidden()) return
            setClockTick((n) => (n + 1) % 1000000)
          }, 1000)
        }
        startClock()
        const progressTimer = setInterval(() => {
          if (hidden()) return
          void pull()
        }, 20000)

        heartbeatRef.current = () => {
          void pull()
          startClock()
          setClockTick((n) => (n + 1) % 1000000)
        }

        const onVisible = () => {
          if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
          setClockTick((n) => (n + 1) % 1000000)
          void pull()
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisible)
        return () => {
          alive = false
          if (clockTimer.id) clearInterval(clockTimer.id)
          heartbeatRef.current = null
          clearInterval(progressTimer)
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])

      const stateRef = React.useState(() => ({ current: null }))[0]
      const result = state.result ?? {}
      stateRef.current = result

      const dataMissing = !result?.ok && result?.phase === undefined
      React.useEffect(() => {
        if (!dataMissing) return
        const last = readLastFailure()
        console.warn('[worldbook] 面板数据未加载', {
          phase: result?.phase ?? null,
          code: result?.code ?? last?.code ?? null,
          httpStatus: result?.httpStatus ?? last?.httpStatus ?? null,
          message: result?.message ?? last?.error ?? null,
          workspace: result?.workspace ?? null,
          lastFailureAt: last?.at ?? null,
          hint: '先点右上角「刷新」；仍为空就看 面板设置 → 诊断信息 → 自检。',
        })
      }, [dataMissing, result?.code, result?.phase, result?.message])

      const sheetInventory = result.inventory
      const sheetHasPending = Boolean(sheetInventory) && !sheetInventory?.confirmedAt
      const sheetListOpen = sheetHasPending && inventoryOpen
      const sheetEntryCount = Array.isArray(sheetInventory?.entries) ? sheetInventory.entries.length : 0

      React.useEffect(() => {
        if (!sheetListOpen) return
        const measure = () => {
          try {
            const shell = shellRef.current
            const anchor = loadEndRef.current
            if (!shell || !anchor || typeof anchor.getBoundingClientRect !== 'function') return
            const top = anchor.getBoundingClientRect().bottom - shell.getBoundingClientRect().top
            if (Number.isFinite(top) && top > 0) setSheetTop(Math.round(top))
          } catch {

          }
        }
        const body = bodyScrollRef.current
        if (body) body.scrollTop = 0
        measure()
        const onResize = () => measure()
        try {
          window.addEventListener?.('resize', onResize)
        } catch {

        }
        return () => {
          try {
            window.removeEventListener?.('resize', onResize)
          } catch {

          }
        }
      }, [sheetListOpen, sheetEntryCount])

      const onboardSeenOnServer = result?.onboarding?.seen
      const showOnboard =
        onboardOpen || (!onboardClosed && onboardSeenOnServer === false && !readOnboardFlag())

      const showSplash = !splashClosed && readSplashFlag() !== SPLASH_VERSION
      const phase = state.phase
      const busy = state.busy

      const discovery = result.discovery ?? {}
      const inventory = result.inventory

      const launchPrompt = makeLaunchPrompt(result)
      const taskMdPath = result.taskMdPath ?? null
      const copyLabel = (kind, text) =>
        copied === kind ? '✅ 已复制' : copied === `fail:${kind}` ? '复制失败，请手动选中' : text

      const openDir = React.useCallback(async (dir, label) => {
        if (typeof dir !== 'string' || dir === '') {
          setNotice(`${label}：还不知道路径（先执行一次脚本）`)
          return
        }
        setNotice(null)
        const r = await openDirectory(dir)
        if (r.ok) return
        const ok = await writeClipboard(dir)
        setNotice(ok ? `${label}：打不开文件管理器（${r.reason}），已把路径复制到剪贴板` : `${label}：打不开（${r.reason}）——${dir}`)
      }, [])

      const autoOpenTimers = React.useState(() => ({ current: new Set() }))[0]
      React.useEffect(() => () => {
        for (const t of autoOpenTimers.current) clearTimeout(t)
        autoOpenTimers.current.clear()
      }, [autoOpenTimers])

      const AUTO_OPEN_DELAY_MS = 3000
      const openFolderSoon = (dir, what) => {
        if (typeof dir !== 'string' || dir === '') return

        if (effectiveSettings.autoOpen === false) {
          setNotice(`已生成：${what}（「自动打开文件夹」已在设置里关闭）`)
          return
        }
        setNotice(`已生成：${what}。${AUTO_OPEN_DELAY_MS / 1000} 秒后自动打开它所在的文件夹…`)
        const timer = setTimeout(() => {
          autoOpenTimers.current.delete(timer)
          void openDir(dir, `自动打开${what}所在文件夹`)
        }, AUTO_OPEN_DELAY_MS)
        autoOpenTimers.current.add(timer)
      }

      const openFile = React.useCallback(async (file, label) => {
        if (typeof file !== 'string' || file === '') {
          setNotice(`${label}：还不知道路径（先执行一次生成）`)
          return
        }
        setNotice(null)
        const viaRemote = await openPathViaSession(file)
        if (viaRemote.ok) return
        const dir = dirOf(file)
        const [copied, dirRes] = await Promise.all([
          writeClipboard(file),
          dir ? openDirectory(dir) : Promise.resolve({ ok: false, reason: '没有所在目录' }),
        ])
        const parts = [`${label}：按关联程序打开失败（${viaRemote.reason}）`]
        parts.push(dirRes.ok ? '已打开它所在的文件夹' : `文件夹也没打开（${dirRes.reason}）`)
        parts.push(copied ? '完整路径已复制到剪贴板' : file)
        setNotice(parts.join('；'))
      }, [])

      const loadDocs = React.useCallback(async () => {
        setDocsBusy(true)
        setDocsErr(null)
        const res = await send('list')
        setDocsBusy(false)
        if (res.ok === false) {
          setDocsTree(null)
          setDocsErr(res.error ?? '读取设定条目目录失败')
          return null
        }
        const r = res.result ?? {}

        const hasItems = (r.items?.length ?? 0) > 0
        if (!r.tree && hasItems) {
          setDocsErr(
            `后端版本过旧：list_shortdocs 回了 ${r.items.length} 条 items、却没回 tree` +
              `（当前后端版本 ${hostVersion ?? '未知'}）。请**重启 DSH** 让后端代码生效。`,
          )
        }
        const tree = r.tree ?? { total: r.total ?? 0, categories: [] }
        setDocsTree({ ...tree, docsDir: r.docsDir ?? null, exists: r.exists !== false })
        return { ...tree, raw: r }

      }, [hostVersion])

      const openDoc = React.useCallback(async (fileName) => {
        if (!fileName) return
        setDocsBusy(true)
        const res = await send('read', { fileName })
        setDocsBusy(false)
        if (res.ok === false) {
          setDocFile(null)

          setDocsErr(res.error ?? res.result?.error ?? '读取失败')
          return null
        }
        setDocFile(res.result ?? null)
        setDocsErr(null)
        return res.result ?? null
      }, [])

      const firstDocOf = (tree) => tree?.categories?.[0]?.sections?.[0]?.entries?.[0]?.fileName ?? null

      const enterDocView = async () => {
        setFileMode(true)
        const tree = docsTree ?? (await loadDocs())
        if (!docFile) {
          const first = firstDocOf(tree)
          if (first) void openDoc(first)
        }
      }

      const exitDocView = () => setFileMode(false)

      const refreshWorldbook = async () => {
        setDocsBusy(true)
        const data = await run('export', { kind: 'book', format: 'html' })
        const p = pickPayload(data) ?? {}
        if (p.ok === false) {
          setNotice(`生成世界书：${(p.errors ?? [])[0] ?? p.hint ?? p.message ?? '失败'}`)
        } else if (p.empty === true) {
          setNotice(p.hint ?? '还没有条目文档。')
        }
        await loadBook()
        const tree = await loadDocs()
        if (fileMode) {
          const keep = docFile?.fileName ?? firstDocOf(tree)
          if (keep) await openDoc(keep)
        }
        setDocsBusy(false)
      }

      const toggleView = (target) => {
        void loadBook()
        setView((v) => (v === target ? 'flow' : target))
      }

      const goHome = () => {
        setView('flow')
        setFileMode(false)
        setInventoryOpen(false)
      }

      const header = h(
        'div',
        { className: 'wb-bar' },

        h(
          'button',
          {
            className: 'wb-title wb-titleBtn',
            type: 'button',
            title: '回到首页（默认流程页）',
            'aria-label': '回到首页',
            onClick: () => goHome(),
          },
          h('span', { className: 'wb-dot' }),
          BASE_NAME,
        ),

        h('span', {
          className: 'wb-meta',
          title: '插件版本 · 客户端构建号；硬刷新后应变为最新。双击重看开屏',
          style: { opacity: '0.6', fontSize: '10px' },
          onDoubleClick: () => {
            try {
              window.localStorage?.removeItem?.(SPLASH_KEY)
            } catch {

            }
            setSplashClosed(false)
          },
        }, hostVersion ? `v${hostVersion} · ${CLIENT_BUILD}` : CLIENT_BUILD),
        h(
          'button',
          {
            className: 'wb-btn',
            title: '再看一遍新手引导（导入 / 面板介绍 / 设置介绍）',
            onClick: () => {
              setOnboardStep(0)
              setOnboardOpen(true)
            },
          },
          tr('引导', 'Guide'),
        ),
        h('button', { className: 'wb-btn', disabled: busy !== null, title: '重查工作区状态与成品；缺目录会顺手建齐（幂等，不删文件）', onClick: () => void refresh({ check: true }) }, tr('刷新', 'Refresh')),
        h(
          'button',
          {
            className: `wb-btn${view === 'book' ? ' primary' : ''}`,
            disabled: busy !== null,
            title: view === 'book' ? '再点一次返回流程' : '浏览产物：世界书 / 设定条目 / 思维导图 / 知识图谱',
            onClick: () => toggleView('book'),
          },
          tr('世界书', 'Worldbook'),
        ),
        h(
          'button',
          {
            className: `wb-btn${view === 'settings' ? ' primary' : ''}`,
            disabled: busy !== null,
            title: view === 'settings' ? '再点一次返回流程' : '索引、校验、提示词、路径、规则',
            onClick: () => toggleView('settings'),
          },
          tr('设置', 'Settings'),
        ),
      )

      const repoDir = result.repo ?? discovery.corpusDir ?? null
      const studioDir = result.studio ?? null
      const docsDir = result.docsDir ?? null
      const tempDocsDir = result.tempDocsDir ?? null
      const outDir = result.resultsDir ?? null
      const bookHtmlPath = result.resultsBookHtml ?? null
      const mindmapPath = result.resultsMindmap ?? null
      const docsCount = result.docs?.count ?? 0

      const validationText = typeof result.validationText === 'string' ? result.validationText : null
      const outputs = result.outputs ?? {}
      const bookReady = outputs.preview === true || outputs.book === true

      const legacy = products?.legacyLayout ?? null

      const settings = result.settings ?? {}

      const effectiveSettings = { ...settings, ...localSettings }

      const hasInventory = Array.isArray(inventory?.entries) && inventory.entries.length > 0

      const docsTriedRef = React.useState(() => ({ current: false }))[0]
      React.useEffect(() => {
        if (view !== 'book' || docsTriedRef.current) return
        docsTriedRef.current = true
        void loadDocs()
      }, [view, loadDocs])

      if (view === 'book') {

        const mindmapOn = result.features?.mindmap === true
        const graphOn = result.features?.graph === true
        const gp = Array.isArray(result.groupProducts) ? result.groupProducts : []
        const viewGid = wbGid ?? (result.group?.gid ?? null) ?? gp[0]?.gid ?? '00'
        const viewGroup = gp.find((g) => g.gid === viewGid) ?? null
        const groupSelect = (value, onChange, suffix = '') =>
          h(WbDropdown, {

            value,
            wide: true,
            title: '选哪个组（只看，不改当前组）',
            options: (gp.length ? gp : [{ gid: value, name: '还没有组' }]).map((g) => ({
              value: g.gid,
              label: `${g.gid} · ${g.name}${suffix ? `（${suffix}）` : ''}`,
            })),
            onPick: onChange,
          })
        const tabBtn = (key, label, on = true) =>
          h(
            'button',
            {
              className: `wb-btn${wbTab === key ? ' primary' : ''}`,
              key,
              disabled: !on,
              title: on ? `看${label}` : `「${label}」是高级功能，已在设置里关闭`,
              onClick: () => setWbTab(key),
            },
            label,
          )

        const runPageSearch = (query, next = false) => {
          const root = elRef.current
          if (!root) return
          const pane = root.querySelector('[data-wb-pane]')
          if (!pane) return
          const items = Array.from(pane.querySelectorAll('[data-wb-key]'))
          for (const item of items) item.classList.remove('wb-hit')
          const q = String(query ?? '').trim()
          pageHitRef.current = -1
          if (!q) {
            setNotice(null)
            return
          }
          const hits = items.filter((item) => (item.textContent ?? '').includes(q))
          if (hits.length === 0) {
            setNotice(`当前页没有匹配「${q}」的内容`)
            return
          }
          for (const item of hits) item.classList.add('wb-hit')
          const index = next ? (pageHitRef.current + 1) % hits.length : 0
          pageHitRef.current = index
          try {
            hits[index].scrollIntoView({ block: 'center', behavior: 'smooth' })
          } catch {
            hits[index].scrollIntoView()
          }
          setNotice(null)
        }

        const searchRow = (key, groupHint) =>
          h(
            'div',
            { className: 'wb-searchRow', key },
            h(
              'div',
              { className: 'wb-searchBox' },
              h('input', {
                type: 'search',
                value: pageQuery,
                placeholder: '在当前页搜索关键词，回车跳到下一处',
                'aria-label': '在当前页搜索',
                onChange: (ev) => {
                  setPageQuery(ev.target.value)
                  runPageSearch(ev.target.value, false)
                },
                onKeyDown: (ev) => {
                  if (ev.key === 'Enter') {
                    ev.preventDefault()
                    runPageSearch(pageQuery, true)
                  }
                },
              }),
            ),
            h('div', { className: 'wb-searchGroup' }, groupSelect(viewGid, (gid) => setWbGid(gid), groupHint)),
          )

        const bookPane = h(
          'div',
          { 'data-wb-pane': true },

          searchRow('bar', tr('世界书', 'Worldbook')),
          !worldbook
            ? h(
                'div',
                { className: 'wb-empty', key: 'empty' },
                '这个组还没有可查看的世界书。',
                h('br'),
                '在 ③ 产出 里「重新生成」，或在 ② 执行里让 agent 写完后导出。',
              )
            : h(
                'div',
                { key: 'body' },
                h(
                  'div',
                  { className: 'wb-meta' },
                  `${worldbook.title ?? ''} · 设定域 ${(worldbook.sections ?? []).length} · 条目 ${(worldbook.sections ?? []).reduce((n, s) => n + (s.entries?.length ?? 0), 0)}`,
                ),
                ...(worldbook.sections ?? []).map((section, si) =>
                  h(
                    'section',
                    { key: si },
                    h('h3', { className: 'wb-secName' }, section.name ?? `第 ${si + 1} 节`),
                    ...(section.entries ?? []).map((entry, ei) =>
                      h(
                        'article',
                        { className: 'wb-entry', key: ei, 'data-wb-key': true },
                        h('h4', { className: 'wb-zoneHead' }, entry.title ?? entry.key ?? ''),
                        h('div', { className: 'wb-meta' }, entry.key ?? ''),
                        entry.summary ? h('div', { className: 'wb-canon' }, h('span', { className: 'wb-label' }, '简介'), entry.summary) : null,
                        h('div', { className: 'wb-canon' }, h('span', { className: 'wb-label' }, '详情'), entry.detail ?? ''),
                        h(
                          'div',
                          { className: 'wb-meta' },
                          `来源 ${(entry.sources ?? []).map((s) => s.title ?? s.path ?? s.url ?? '未命名').join('、') || '（缺失）'}` +
                            ((entry.quotes ?? []).length ? ` · 引用 ${entry.quotes.length} 条` : '') +
                            ((entry.aiSupplement ?? []).length ? ` · AI 补充 ${entry.aiSupplement.length} 条` : ''),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        )

        const docsPane = h(
          'div',
          { 'data-wb-pane': true },

          searchRow('bar1', '设定条目'),

          h('div', { className: 'wb-bar2 wb-bar2Fill', key: 'bar2' },
            h(WbDropdown, {
              value: docFile?.fileName ?? '',
              wide: true,
              placeholder: '目录',
              title: docsTree?.docsDir ? `设定条目目录：${docsTree.docsDir}` : '设定条目目录',
              groups: (docsTree?.categories ?? []).map((cat) => ({
                label: `${cat.categoryName}（${cat.count}）`,
                items: cat.sections.flatMap((sec) =>
                  sec.entries.map((it) => ({
                    value: it.fileName,
                    label: `${sec.sectionName ? `${sec.sectionName}｜` : ''}${it.entryName}`,
                  })),
                ),
              })),
              onPick: (fn) => {
                if (!fn) return
                void openDoc(fn)
              },
            }),
          ),

          h(
            'div',
            { className: 'wb-toolbar', key: 'bar3', style: { marginTop: '6px' } },
            h('span', { className: 'wb-meta' }, `${(docsTree?.categories ?? []).reduce((n, c) => n + (c.sections ?? []).reduce((m, s) => m + (s.entries?.length ?? 0), 0), 0)} 篇`),
          ),
          !docFile
            ? h(
                'div',
                { className: 'wb-empty', key: 'empty' },
                docsBusy ? '读取中…' : (docsErr ?? '还没有选中文件。用上面的「目录」选一篇。'),
              )
            : h(
                'div',
                { className: 'wb-fileView', key: 'body' },
                h(
                  'div',
                  { className: 'wb-field', style: { marginBottom: '6px' } },
                  h('div', { className: 'wb-meta' }, docFile.relPath ?? docFile.fileName ?? ''),
                  h(
                    'div',
                    { className: 'wb-hint' },
                    `${docFile.categoryName ?? ''}${docFile.sectionPath?.length ? `｜${docFile.sectionPath.join('｜')}` : ''}` +
                      ` · ${docFile.lines ?? 0} 行 · ${docFile.chars ?? 0} 字`,
                  ),
                ),
                ...splitDocBlocks(docFile.text ?? '').map((b, i) =>

                  h('div', { key: `b${i}`, 'data-wb-key': true }, renderDocBlock(b, `b${i}`)),
                ),

              ),
        )

        const mapPane = h(
          'div',
          { 'data-wb-pane': true },

          searchRow('bar', '思维导图'),
          !products?.mindmap?.tree
            ? h(
                'div',
                { className: 'wb-empty', key: 'empty' },
                '这个组还没有思维导图。',
                h('br'),
                mindmapOn ? '在 ③ 产出 里「重新生成」。' : '「思维导图」是高级功能，先在 ⚙ 设置 → 高级功能打开。',
              )
            : h(
                'div',
                { className: 'wb-tree', key: 'body' },
                h(
                  'div',
                  { className: 'wb-meta' },
                  `${products.mindmap.tree.title ?? '世界书思维导图'} · 大类 ${products.mindmap.tree.counts?.categories ?? '—'} · 条目 ${products.mindmap.tree.counts?.entries ?? '—'}`,
                ),
                ...(products.mindmap.tree.categories ?? []).map((cat, ci) =>
                  h(
                    'div',
                    { key: ci },
                    h('div', { className: 'wb-treeCat' }, `${cat.name ?? cat.id ?? ''}（${cat.sections?.length ?? 0} 个子分类）`),
                    ...(cat.sections ?? []).map((sec, si) =>
                      h(
                        'div',
                        { className: 'wb-treeSec', key: si },
                        h('div', { className: 'wb-name' }, sec.name ?? ''),
                        ...(sec.entries ?? []).map((entry, ei) => h('div', { className: 'wb-treeEntry', key: ei, 'data-wb-key': true }, entry.title ?? entry.key ?? '')),
                      ),
                    ),
                  ),
                ),
              ),
        )

        const graphPane = h(
          'div',
          { 'data-wb-pane': true },

          searchRow('bar', '知识图谱'),
          viewGroup?.graph === true
            ? h('div', { className: 'wb-ok', key: 'ok', 'data-wb-key': true }, `已生成：${relPath(viewGroup.resultsDir, workspaceRef.current)}/知识图谱.html`)
            : h(
                'div',
                { className: 'wb-empty', key: 'empty' },
                '这个组还没有知识图谱。',
                h('br'),
                graphOn ? '在 ③ 产出 → 知识图谱 里「重新生成」。' : '「知识图谱」是高级功能，先在 ⚙ 设置 → 高级功能打开。',
              ),
          h(
            'p',
            { className: 'wb-hint', key: 'note' },
            '图谱是自包含 HTML（脚本派生，零 token），面板内不重绘；它就在上面那条路径下，用文件管理器打开即可。',
          ),
        )

        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          h(
            'div',
            { className: 'wb-tabs', key: 'tabs' },
            tabBtn('book', tr('世界书', 'Worldbook')),
            tabBtn('docs', '设定条目'),
            tabBtn('map', '思维导图', mindmapOn || products?.mindmap?.tree != null),
            tabBtn('graph', '知识图谱', graphOn || viewGroup?.graph === true),
          ),
          h(
            'div',
            { className: 'wb-body' },
            notice ? h('div', { className: 'wb-warn', key: 'notice' }, notice) : null,
            wbTab === 'book' ? bookPane : wbTab === 'docs' ? docsPane : wbTab === 'map' ? mapPane : graphPane,
          ),
        )
      }
      if (view === 'settings') {

        const sectionHead = (key, text) => h('div', { className: 'wb-ddGroupLabel', key, style: { marginTop: '10px', marginBottom: '2px' } }, text)

        const panelSettings = effectiveSettings
        const savePanelSetting = async (patch, revert = null, options = {}) => {
          const data = await send('settings', { patch })
          const p = pickPayload(data) ?? data ?? {}
          if (data?.ok === false || p?.ok === false) {

            const why = p.message ?? p.error ?? '未知原因'
            const hint = p.hint ?? data?.hint ?? ''

            if (typeof revert === 'function') revert()
            setSyncInfo({ ok: false, at: new Date().toISOString(), message: why })
            if (!options.quiet) setNotice(`设置没保存：${why}${hint ? ` —— ${hint}` : ''}`)
            return
          }
          if (Array.isArray(p.rejected) && p.rejected.length > 0) {
            if (typeof revert === 'function') revert()
            if (!options.quiet) setNotice(`这几项没生效：${p.rejected.join('、')}`)
            return
          }
          setState((s) =>
            mergeResult && p.features
              ? { ...s, result: mergeResult(s.result, { settings: p.settings ?? {}, features: p.features }) }
              : { ...s, result: mergeResult(s.result, { settings: p.settings ?? {} }) },
          )

          setSyncInfo({ ok: true, at: new Date().toISOString(), changed: p.changed ?? [], file: p.file ?? null })
          if (!options.quiet) setNotice(`已保存：${(p.changed ?? []).join('、') || '无变化'}`)
        }

        const flip = (field, next) => {

          patchLocalSettings({ [field]: next })

          void savePanelSetting({ [field]: next }, null, { quiet: true })
        }

        const setBool = (key, value) => flip(key, value)

        const runMigrate = async (dryRun = false) => {
          const data = await send('migrate', { dryRun })
          const p = pickPayload(data) ?? data ?? {}
          const lines = Array.isArray(p.lines) ? p.lines : []
          setMigrateNote({ ok: p.ok === true, code: p.code ?? null, lines, dryRun, at: new Date().toISOString() })
          if (data?.ok === false && lines.length === 0) {
            setNotice(`迁移没跑起来：${p.message ?? p.error ?? data?.message ?? '未知原因'}`)
            return
          }
          setNotice(
            p.ok === true
              ? `迁移完成${dryRun ? '（演练，未写文件）' : ''}：${lines.length} 行日志`
              : `迁移未完成（退出码 ${p.code ?? '?'}）：展开「迁移日志」看原因`,
          )
        }

        const boolRow = ({ field, label, desc, reverse = false, danger = false, confirm = null }) =>
          h(LedSwitch, {
            key: field,
            label,
            desc,
            danger,
            checked: reverse ? panelSettings[field] !== false : panelSettings[field] === true,
            onChange: (next) => {
              if (confirm && next) {

                setAsk({ title: confirm.title, body: confirm.body, onOk: () => setBool(field, true) })
                return
              }
              setBool(field, next)
            },
          })

      /* ══ 一、提示词（布局按用户 2026-11-26 定版：输入框 → 注入片段 → 三个按钮） ══ */
      const promptLib = result.promptLibrary ?? { defaultPrompt: '', tags: [] }
      const promptTags = Array.isArray(panelSettings.promptTags) ? panelSettings.promptTags : []

      const savedPrompts = Array.isArray(panelSettings.prompts) ? panelSettings.prompts : []
      const activePromptId = String(panelSettings.activePromptId ?? '')
      const activePrompt = savedPrompts.find((item) => item.id === activePromptId) ?? null
      const editorText = String(panelSettings.prompt ?? '')
      const newPromptId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      const autoPromptName = (text) => {
        const first = String(text ?? '')
          .split('\n')
          .map((line) => line.trim())
          .find(Boolean)
        return (first ? first.slice(0, 20) : '') || `提示词 ${savedPrompts.length + 1}`
      }
      const savePromptAll = (text, prompts, activeId) => {
        patchLocalSettings({ prompt: text, promptTags, prompts, activePromptId: activeId })
        void savePanelSetting({ prompt: text, promptTags, prompts, activePromptId: activeId }, null, { quiet: true })
      }

      const applyTagToPrompt = (text, piece, on) => {
        const body = String(text ?? '')
        const chunk = String(piece ?? '').trim()
        if (!chunk) return body
        const has = body.includes(chunk)
        if (on) {
          if (has) return body
          const trimmed = body.replace(/\s+$/, '')
          return trimmed ? trimmed + '\n' + chunk : chunk
        }
        if (!has) return body
        return body
          .replace(chunk, '')
          .replace(/\n{3,}/g, '\n\n')
          .replace(/^\s*\n+/, '')
          .replace(/\s+$/, '')
      }

      const promptCard = h(
        Card,
        {
          key: 'prompt',
          title: tr('提示词', 'Prompt'),
          hint: '这段文字会**注入到生成的任务书里**。空 = 用默认提示词 + 契约。设置存在面板自己的配置文件里，不跟工作区走。',
        },

        h('textarea', {
          className: 'wb-input',
          style: { minHeight: '120px' },
          placeholder: '不填 = 用默认提示词 + 契约',
          value: editorText || promptLib.defaultPrompt || '',
          onChange: (ev) => {
            setPromptTouched(true)
            setState((s) => ({ ...s, result: { ...s.result, settings: { ...(s.result?.settings ?? {}), prompt: ev.target.value } } }))
          },
        }),

        h(
          'div',
          { className: 'wb-injectRow', style: { marginTop: '8px' } },
          ...(promptLib.tags ?? []).map((tag) =>
            h(
              'button',
              {
                className: `wb-inject${promptTags.includes(tag.key) ? ' on' : ''}`,
                key: tag.key,
                title: tag.text,
                disabled: busy !== null,
                onClick: () => {
                  const on = !promptTags.includes(tag.key)
                  const nextTags = on ? [...promptTags, tag.key] : promptTags.filter((k) => k !== tag.key)

                  const shown = editorText || promptLib.defaultPrompt || ''
                  const nextText = applyTagToPrompt(shown, tag.text, on)
                  setPromptTouched(true)
                  setPrompt(nextText)
                  setState((s) => ({
                    ...s,
                    result: { ...s.result, settings: { ...(s.result?.settings ?? {}), prompt: nextText, promptTags: nextTags } },
                  }))

                  patchLocalSettings({ prompt: nextText, promptTags: nextTags })
                  void savePanelSetting({ prompt: nextText, promptTags: nextTags }, null, { quiet: true })
                },
              },
              tag.label,
            ),
          ),
          (promptLib.tags ?? []).length === 0
            ? h('span', { className: 'wb-hint', key: 'noTags' }, '提示词库还没加载到（面板数据为空时就是这样）—— 先点右上角「刷新」再来。')
            : null,
        ),

        h(
          'div',
          { className: 'wb-toolbar', style: { marginTop: '8px' } },
          h(
            'button',
            {
              className: 'wb-btn primary',
              disabled: busy !== null,
              title: activePrompt ? `用当前内容覆盖「${activePrompt.name}」` : '保存当前提示词（同时在提示词库里留一份）',
              onClick: () => {
                const text = editorText || promptLib.defaultPrompt || ''
                if (activePrompt) {
                  const next = savedPrompts.map((item) => (item.id === activePrompt.id ? { ...item, text } : item))
                  void savePromptAll(text, next, activePrompt.id)
                  return
                }
                const id = newPromptId()
                void savePromptAll(text, [...savedPrompts, { id, name: autoPromptName(text), text }], id)
              },
            },
            '保存提示词',
          ),
          h(
            'button',
            {
              className: 'wb-btn',
              disabled: busy !== null,
              title: '把输入框恢复成内置默认提示词（已保存的那些不动）',
              onClick: () => {
                setPromptTouched(true)
                setState((s) => ({
                  ...s,
                  result: { ...s.result, settings: { ...(s.result?.settings ?? {}), prompt: promptLib.defaultPrompt ?? '', activePromptId: '' } },
                }))
              },
            },
            '恢复提示词',
          ),
          h(
            'button',
            {
              className: 'wb-btn',
              disabled: busy !== null,
              title: '清空输入框（空 = 用默认提示词 + 契约；已保存的那些不动）',
              onClick: () => {
                setPromptTouched(true)
                setState((s) => ({ ...s, result: { ...s.result, settings: { ...(s.result?.settings ?? {}), prompt: '', activePromptId: '' } } }))
              },
            },
            '清空提示词',
          ),
        ),
        h(
          'p',
          { className: 'wb-hint', key: 'src', style: { margin: '6px 0 0' } },
          `当前注入：${editorText.trim() ? '你的文本' : '默认提示词'}` +
            `${promptTags.length ? ` + ${promptTags.length} 个注入片段（${promptTags.map((k) => promptLib.tags.find((t) => t.key === k)?.label ?? k).join('、')}）` : '（未选注入片段）'}` +
            `${activePrompt ? `　·　正在用库里的「${activePrompt.name}」` : ''}`,
        ),

        h(
          Fold,
          { key: 'promptLib', style: { marginTop: '8px' }, summary: `提示词库（已存 ${savedPrompts.length} 份）` },
          h(WbDropdown, {
            value: activePromptId,
            wide: true,
            placeholder: '（当前编辑，未归属任何一份）',
            title: '选一份已保存的提示词，立即送进上面的输入框',
            options: [
              { value: '', label: '（当前编辑，未归属任何一份）' },
              ...savedPrompts.map((item) => ({ value: item.id, label: item.name })),
            ],
            onPick: (id) => {
              setPromptTouched(true)
              const picked = savedPrompts.find((item) => item.id === id)
              setState((s) => ({
                ...s,
                result: {
                  ...s.result,
                  settings: { ...(s.result?.settings ?? {}), activePromptId: id || '', ...(picked ? { prompt: picked.text } : {}) },
                },
              }))
            },
          }),
          h(
            'div',
            { className: 'wb-toolbar', style: { marginTop: '8px' } },
            h(
              'button',
              {
                className: 'wb-btn',
                disabled: busy !== null,
                title: '把当前输入框另存为一份新提示词（已有的不动）',
                onClick: () => {
                  const text = editorText || promptLib.defaultPrompt || ''
                  const id = newPromptId()
                  const base = activePrompt ? `${activePrompt.name}（副本）` : autoPromptName(text)
                  void savePromptAll(text, [...savedPrompts, { id, name: base, text }], id)
                },
              },
              '另存为新提示词',
            ),
            h(
              'button',
              {
                className: 'wb-btn',
                disabled: busy !== null || !activePrompt,
                title: activePrompt ? `删除「${activePrompt.name}」` : '先在下拉里选一份',
                onClick: () => {
                  if (!activePrompt) return
                  void savePromptAll(editorText, savedPrompts.filter((item) => item.id !== activePrompt.id), '')
                },
              },
              '删除这份',
            ),
          ),
        ),
      )
        /* ══ 二、维护仓库（二级子页）：路径与维护 / 索引与台账 / 结果（校验并渲染） ══ */
        const pathRows = [
          ['仓库（你的资料）', repoDir],
          ['工作区（agent 的工作区）', products?.workbench ?? null],
          ['设定条目（txt 权威源）', docsDir],
          ['索引与台账（大肥鱼工作室/<组>/设定.db）', products?.storePath ?? null],
          ['草稿', tempDocsDir],
          ['导出文件（大肥鱼工作室/<组>/成品/导出文件）', products?.exportDir ?? null],
          ['工作日志（快照 / 台账 / 归档）', products?.stateDir ?? null],
          ['成品（最终交付）', outDir],
          ['工作室根', studioDir],
        ]
        const storeCounts = products?.store?.store?.counts ?? null
        const maintenanceSection = h(
          Fold,
          { key: 'panel-maintenance', summary: '维护仓库', style: { marginTop: '6px' } },
          sectionHead('h-paths', '路径与维护'),
          h(
            'div',
            { className: 'wb-pathList' },
            ...pathRows.map(([name, p]) =>
              h(
                'div',
                { className: 'wb-pathRow', key: name },
                h(
                  'button',
                  {
                    className: 'wb-btn',
                    disabled: busy !== null || !p,
                    title: p ? `复制绝对路径：${p}` : '状态未就绪，先点「刷新」',
                    onClick: () => void copy(`path:${name}`, p ?? ''),
                  },
                  copyLabel(`path:${name}`, '复制路径'),
                ),
                h('span', { className: 'wb-pathName' }, name),
                h('span', { className: 'wb-pathRel', title: p ?? '' }, p ? relPath(p, workspaceRef.current) : '—'),
              ),
            ),
          ),
          sectionHead('h-store', '索引与台账'),
          h(
            'div',
            { className: 'wb-kv' },
            ...[
              ['当前读取', '设定/*.txt（权威源）'],
              ['索引状态', products?.store?.ok ? '已就绪（库只是目录，删了照读）' : '还没建 —— 第一次写入时自动建'],
              ['条目 / 子条目 / 修订', storeCounts ? `${storeCounts.entries} / ${storeCounts.children} / ${storeCounts.revisions}` : '—'],
              ['当前组', result.group ? `${result.group.gid} · ${result.group.name}` : '—'],
              ['当前阶段（按盘上文件判）', `${PHASE_LABEL[phase] ?? phase}（${phase}）`],
            ].flatMap(([k, v]) => [
              h('div', { className: 'wb-k', key: `k-${k}` }, k),
              h('div', { className: 'wb-v', key: `v-${k}` }, v),
            ]),
          ),
          h(
            'p',
            { className: 'wb-cardHint', style: { margin: '6px 0 0' } },
            '索引不用手动建：第一次写入就建；旧 2.0 工作区的库走 `scripts/migrate-2.1.0.mjs`（旁路库 + 影子校验 + 切换）。',
          ),
          sectionHead('h-result', '结果（校验并渲染）'),
          h(
            'div',
            { className: 'wb-toolbar' },
            h(
              'button',
              { className: 'wb-btn primary', disabled: busy !== null, title: '按条目文档做确定性校验：结构 / 引用 / 同名 / 空字段 / 未归类', onClick: () => void validateAll() },
              busy === 'validate' ? '校验中…' : '校验整组',
            ),
            h('button', { className: 'wb-btn', disabled: busy !== null || !outDir, onClick: () => void openDir(outDir, '打开成品目录') }, '打开成品目录'),
            h('button', { className: 'wb-btn', disabled: true, title: RETIRED.store_import }, '重建索引（2.1 已移除）'),
          ),
          validationText
            ? h(
                Fold,
                { key: 'vr', style: { marginTop: '6px' }, summary: '校验报告 —— 点这里展开/收起' },
                h('pre', { className: 'wb-code', style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, validationText),
              )
            : h('p', { className: 'wb-hint', key: 'vir' }, '还没有校验报告。点「校验整组」跑一次 —— 零 token，纯脚本。'),
          h(
            'p',
            { className: 'wb-hint', key: 'normal-hint', style: { margin: '6px 0 0' } },
            '路径一律由 Host 现算（客户端不自己拼）；「复制路径」复制的是**绝对路径**，悬停看完整值。',
          ),
        )

        const QA_CHAT_URL = 'https://chat.deepseek.com/share/z1zvy4t5sswwuy27nm'

        const citeOn = panelSettings.citeEnabled !== false
        const basicCard = h(
          Card,
          {
            key: 'basic',
            title: tr('基础设置', 'Basics'),
            hint: '这几项决定这本文书怎么长。开关存在面板自己的配置文件里（插件目录下的 panel-settings.json，不跟工作区走）；导图/图谱这类同时会同步 features.json，agent 那边才调得到。',
          },
          h(
            LedGroup,
            {
              key: 'cite',
              label: '开启引用',
              desc: '为设定文档标注来源。打开后可以分别控制「引用原文」与「引用拓展」。',
              checked: citeOn,
              onChange: (v) => setBool('citeEnabled', v),
            },
            h(LedSwitch, {
              key: 'useUserSource',
              label: '引用原文',
              desc: '是否在设定文档里注明来源是用户的原文（即语料定位符：相对路径，可带行区间）。',
              checked: panelSettings.useUserSource !== false,
              disabled: !citeOn,
              onChange: (v) => setBool('useUserSource', v),
            }),
            h(LedSwitch, {
              key: 'useAiSupplement',
              label: '引用拓展',
              desc: '除用户外所有来源的设定补充：AI 推断、朋友给的建议、公开资料等，一律标进「AI 补充：」。',
              checked: panelSettings.useAiSupplement !== false,
              disabled: !citeOn,
              onChange: (v) => setBool('useAiSupplement', v),
            }),
          ),
          h(LedSwitch, {
            key: 'mindmap',
            label: '思维导图',
            desc: '开启后提取关系网，派生一份便于理解的树状思维导图（零 token，脚本生成）。',
            checked: panelSettings.mindmap === true,
            onChange: (v) => setBool('mindmap', v),
          }),
          h(LedSwitch, {
            key: 'splitLinks',
            label: '链接拆解',
            desc: '打开：识别到 AI 对话分享链接时，自动拆成「用户端 / AI 端」两份存档；关闭：只做本地保存，不拆。',
            checked: panelSettings.splitLinks !== false,
            onChange: (v) => setBool('splitLinks', v),
          }),
          h(LedSwitch, {
            key: 'twoPhase',
            label: '拆解生成',
            desc: '关闭 = 工作流 A：agent 读完原始语料直接输出实体设定文档，省 token，但不易规避幻觉。开启 = 工作流 B：先把语料拆成细碎临时文件并分类，再聚合生成单一实体设定文档；流程更重、开销更大，但能最大程度规避幻觉。',
            checked: panelSettings.twoPhase === true,
            onChange: (v) => setBool('twoPhase', v),
          }),
        )

        const advancedCard = h(
          Card,
          {
            key: 'advanced',
            title: tr('高级设置', 'Advanced'),
            hint: '四项进阶能力，**默认关闭**。打开后任务书会多出对应步骤，agent 那边也才调得到。',
          },
          h(LedSwitch, {
            key: 'graph',
            label: '知识图谱',
            desc: '允许 agent 在完成全部流程后，额外生成一份独立的知识图谱数据库；并在处理语料时就开始考虑关系怎么建。',
            checked: panelSettings.graph === true,
            onChange: (v) => setBool('graph', v),
          }),
          h(LedSwitch, {
            key: 'evolution',
            label: '设定演变',
            desc: '从台账 / 来源事件 / 变体取时间戳，排出「萌发 → 扩充 → 定型」的演变时间线。',
            checked: panelSettings.evolution === true,
            onChange: (v) => setBool('evolution', v),
          }),
          h(LedSwitch, {
            key: 'strictValidate',
            label: '设定校验',
            desc: '开启后，首页产出区会多出一张卡：让你可以命令 agent 校验世界书与设定文档、和原始语料之间是否存在冲突。',
            checked: panelSettings.strictValidate === true,
            onChange: (v) => setBool('strictValidate', v),
          }),
          boolRow({
            field: 'unrestricted',
            label: '放开限制',
            desc: '允许 agent 以任意它认为方便的形式操作插件工具与本地文件、越过代理执行任务。对高性能模型更高效，但存在风险。',
            danger: true,
            confirm: {
              title: '确定要「放开限制」吗？',
              body:
                '开启后，agent 可以不顾默认流程，直接读写工作区文件、改台账、绕过工具校验来完成任务。\n\n' +
                '· 好处：高性能模型能更高效地完成复杂整理；\n' +
                '· 风险：可能写出不合规范、无法追溯、甚至互相冲突的设定，且不受面板校验保护。\n\n' +
                '建议只在明确知道自己在做什么、并且已经备份工作区时开启。',
            },
          }),
        )

        const workspaceFeatures = result.features ?? {}
        const FEATURE_ROWS = [
          ['read', '读取', '读目录 / 精确读 / 来源台账（wb_list、wb_read、wb_brief、wb_sources）。'],
          ['search', '搜索', '全文检索与浏览主表（wb_search）。'],
          ['write', '写入', '写终稿与库结构操作（wb_write、wb_move、wb_groups）。'],
          ['delete', '删除', '软删除条目（wb_delete，进回收站可恢复）。'],
          ['append', '追加', '分片追加这一路（wb_write 的 append 动作）的独立开关位。'],
          ['export', '导出', '出世界书成品（wb_export_book）。'],
        ]
        const flipFeature = async (key, next) => {

          setState((s) => ({ ...s, result: mergeResult(s.result, { features: { ...(s.result?.features ?? {}), [key]: next } }) }))
          const data = await run('features', { patch: { [key]: next } })
          const p = pickPayload(data) ?? {}
          if (data?.ok === false || p?.ok === false) {
            setNotice(`能力开关没保存：${p.message ?? p.error ?? data?.message ?? '未知原因'}`)
            return
          }
          const changed = Array.isArray(p.changed) ? p.changed : []
          const rejected = Array.isArray(p.rejected) ? p.rejected : []
          setNotice(
            (changed.length ? `能力已改：${changed.join('、')}` : '服务端值没有变化') +
              (next ? '' : ' —— 关掉的能力，agent 再调对应工具会回 FEATURE_DISABLED。') +
              (rejected.length ? `　·　被拒：${rejected.join('、')}（不在能力白名单）` : ''),
          )
        }
        const featureSection = h(
          Fold,
          { key: 'panel-features', summary: '能力开关 · 本工作区', style: { marginTop: '6px' } },
          ...FEATURE_ROWS.map(([key, label, desc]) =>
            h(LedSwitch, {
              key,
              label,
              desc,
              checked: workspaceFeatures[key] === true,
              onChange: (v) => void flipFeature(key, v),
            }),
          ),
          h(
            'p',
            { className: 'wb-hint', style: { margin: '6px 0 0' } },
            '写进**当前工作区**的 大肥鱼工作室/.wb/features.json（agent 也受同一份约束），不跟浏览器或 panel-settings.json 走，换工作区互不影响。改动即时写盘；点右上角「刷新」可重读当前值。',
          ),
        )

        const diagSection = h(
              Fold,
              { key: 'diag', style: { marginTop: '2px' }, summary: '诊断信息' },
              h(
                'p',
                { className: 'wb-hint', style: { margin: '6px 0 0' } },
                `build ${CLIENT_BUILD}　·　面板设置：服务侧已存 ${Object.keys(localSettings).length} 项（工作区 settings.json + features.json）` +
                  `　·　服务端同步：${
                    !syncInfo
                      ? '还没同步过'
                      : syncInfo.ok
                        ? `成功（${syncInfo.at.slice(11, 19)}，变更 ${syncInfo.changed.length} 项）`
                        : `失败（${syncInfo.message}）`
                  }`,
              ),
              h(
                'div',
                { className: 'wb-toolbar', style: { margin: '6px 0 0' } },
                h(
                  'button',
                  {
                    className: 'wb-btn',
                    disabled: probeBusy,
                    title: '发一次 status 请求，把 HTTP 状态、耗时、回执里的 phase 和 error 原样显示出来',
                    onClick: () => {
                      void (async () => {
                        setProbeBusy(true)
                        const startedAt = Date.now()
                        const data = await send('status')

                        const payload = pickPayload(data) ?? (data && data.route ? data : null)
                        setProbeInfo({
                          at: new Date().toISOString().slice(11, 19),
                          ms: Date.now() - startedAt,
                          httpStatus: data?.httpStatus ?? null,
                          ok: data?.ok === true,
                          code: data?.code ?? null,
                          error: data?.error ?? data?.message ?? null,
                          phase: payload?.phase ?? null,
                          ready: payload?.ready ?? null,
                          workspace: data?.workspace ?? payload?.workspace ?? null,
                          source: data?.workspaceSource ?? payload?.workspaceSource ?? null,
                        })
                        setProbeBusy(false)
                      })()
                    },
                  },
                  probeBusy ? '自检中…' : '自检（面板 → 宿主）',
                ),
              ),
              probeInfo
                ? h(
                    'p',
                    { className: 'wb-hint', style: { margin: '6px 0 0', whiteSpace: 'pre-wrap' } },
                    `自检 ${probeInfo.at}：${probeInfo.ok ? '有回执' : '没拿到可用回执'}　HTTP ${probeInfo.httpStatus ?? '—'}　${probeInfo.ms}ms` +
                      `${probeInfo.code ? `　code ${probeInfo.code}` : ''}` +
                      `\nphase ${probeInfo.phase ?? '（空）'}　ready ${String(probeInfo.ready)}　来源 ${probeInfo.source ?? '（空）'}` +
                      `\n工作区 ${probeInfo.workspace ?? '（空）'}${probeInfo.error ? `\n错误 ${probeInfo.error}` : ''}` +
                      `\n说明：按钮"检查工作区 → 智能导入"的判据就是 phase ≠ idle；phase 空说明回执没到，先重启 DSH 再刷新。`,
                  )
                : null,

              readLastFailure()
                ? h(
                    'p',
                    { className: 'wb-hint', style: { margin: '6px 0 0', whiteSpace: 'pre-wrap', color: 'var(--dsw-alias-text-warning, #b45309)' } },
                    `上次失败（${readLastFailure().at}）：${readLastFailure().action ?? '—'}　HTTP ${readLastFailure().httpStatus ?? '—'}` +
                      `\n试过：${(readLastFailure().targets ?? []).join(' , ') || '（无）'}` +
                      `${readLastFailure().error ? `\n错误：${readLastFailure().error}` : ''}` +
                      `${readLastFailure().body ? `\n原始响应：${String(readLastFailure().body).slice(0, 160)}` : ''}`,
                  )
                : null,
            )

        const migrateLines = Array.isArray(migrateNote?.lines) ? migrateNote.lines : []
        const panelCard = h(
          Card,
          {
            key: 'panel',
            title: tr('面板设置', 'Panel'),
            hint: '这几项只影响面板自己怎么提醒、怎么记日志、怎么升级，不影响 agent 干活；同样存在面板配置文件里。',
          },
          boolRow({ field: 'warnings', label: '高峰期警告', desc: '在高峰期复制执行指令时，弹窗提示可能的开销与建议等待时间（可随手关掉，不阻断操作）。', reverse: true }),
          boolRow({ field: 'logs', label: '工作日志', desc: '生成工作日志文件，便于追踪报错与工具操作（大肥鱼工作室/<组>/工作区/）。', reverse: true }),
          h(
            'div',
            { className: 'wb-field', style: { marginTop: '10px' } },
            h('span', { className: 'wb-fieldLabel' }, '版本迁移'),
            h(
              'div',
              { className: 'wb-toolbar' },
              h(
                'button',
                {
                  className: 'wb-btn primary',
                  disabled: busy !== null,
                  title: '把这个工作区的目录与旧库文件一键升级到 2.1.0 布局（旁路库 + 影子校验 + 切换，失败自动回滚）',
                  onClick: () =>
                    setAsk({
                      title: '一键迁移到 2.1.0？',
                      body:
                        '面板会在这个工作区上执行正式迁移：\n' +
                        '· 旧库 → 旁路库（不动原文件）→ 影子校验 → 通过后才切换；\n' +
                        '· 任何一步不对会自动回滚，原库仍在原处。\n\n' +
                        '迁移会改动工作区里的库文件，建议先备份。开始吗？',
                      onOk: () => void runMigrate(),
                    }),
                },
                busy === 'migrate' ? '迁移中…' : '一键迁移到 2.1.0',
              ),
              h(
                'button',
                { className: 'wb-btn', disabled: busy !== null, title: '只演练，不写任何文件', onClick: () => void runMigrate(true) },
                '演练（dry-run）',
              ),
            ),
            h('p', { className: 'wb-hint', style: { margin: '6px 0 0' } }, '旧工作区（2.0 及更早）用它升级；已经是 2.1 布局的工作区跑它只会报"无需迁移"。'),
            migrateLines.length
              ? h(
                  Fold,
                  { key: 'migrateLog', style: { marginTop: '6px' }, summary: `迁移日志（${migrateLines.length} 行）` },
                  h('pre', { className: 'wb-code', style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, migrateLines.join('\n')),
                )
              : null,
          ),
          h(
            'div',
            { className: 'wb-field', style: { marginTop: '10px' } },
            h(
              'a',
              {
                className: 'wb-btn wb-qaLink',
                href: QA_CHAT_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
                title: `在浏览器里打开官方答疑对话：${QA_CHAT_URL}`,
              },
              '问答答疑（打开官方答疑对话 ↗）',
            ),
          ),

          featureSection,
          maintenanceSection,
          diagSection,
        )

        const settingsCards = [promptCard, basicCard, advancedCard, panelCard]
        const cards = h('div', { className: 'wb-cards' }, settingsCards)

        const askModal = !ask
          ? null
          : h(
              'div',
              {
                className: 'wb-overlay',
                key: 'ask',
                onClick: (ev) => {
                  if (ev.target === ev.currentTarget) setAsk(null)
                },
              },
              h(
                'div',
                { className: 'wb-modal', onClick: (ev) => ev.stopPropagation() },
                h('div', { className: 'wb-modalHead' }, h('span', { className: 'wb-modalTitle' }, ask.title)),
                h('p', { className: 'wb-p', style: { whiteSpace: 'pre-wrap' } }, ask.body),
                h(
                  'div',
                  { className: 'wb-modalFoot' },
                  h('button', { className: 'wb-btn', onClick: () => setAsk(null) }, tr('取消', 'Cancel')),
                  h(
                    'button',
                    {
                      className: 'wb-btn primary',
                      onClick: () => {
                        const ok = ask.onOk
                        setAsk(null)
                        if (ok) ok()
                      },
                    },
                    '确定',
                  ),
                ),
              ),
            )

        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          h(
            'div',
            { className: 'wb-body' },

            !result?.ok && result?.phase === undefined
              ? h(
                  'div',
                  { className: 'wb-warn', key: 'stale' },

                  null,
                  `面板数据还没加载到，这里的改动**不会生效**。先点右上角「刷新」。${staleReasonText(result, stateRef.current)}`,
                )
              : null,
            notice ? h('div', { className: 'wb-warn', key: 'notice' }, notice) : null,
            cards,
          ),
          askModal,
        )
      }

      const zones = []

      const checkAndCreate = async () => {
        let data = await run('status', { init: true })
        let r = pickPayload(data) ?? {}
        if (data?.ok === false || r?.ok === false) {
          const why = r.message ?? r.error ?? data?.message ?? '未知原因'
          const hint = r.hint ?? data?.hint ?? ''
          setNotice(`检查工作区失败：${why}${hint ? ` —— ${hint}` : ''}`)
          return
        }

        if (r.ready !== true) {
          const prepared = await run('status', { init: true })
          const pr = pickPayload(prepared) ?? {}
          if (prepared?.ok === false || pr?.ok === false) {
            const why = pr.message ?? pr.error ?? prepared?.message ?? '未知原因'
            const hint = pr.hint ?? prepared?.hint ?? ''
            setNotice(`建工作区失败：${why}${hint ? ` —— ${hint}` : ''}`)
            return
          }
          data = prepared
          r = pr
        }
        const layout = r.layout ?? null
        const created = r.created?.length ?? 0
        const dir = r.workspace ?? workspaceRef.current ?? '（未知目录）'

        if (layout && layout.ready !== true) {
          setNotice(`工作区没建齐：还缺 ${layout.missingLabels?.join('、') ?? '若干目录'} —— ${dir}`)
          return
        }
        setNotice(
          `工作区已就绪：${layout?.total ?? 9} 项目录齐备${created ? `（本次新建 ${created} 项）` : ''}` +
            ` · ${dir}` +
            `${r.workspaceSource ? `（来源 ${r.workspaceSource}）` : ''}`,
        )

        // 建齐后必须把新状态拉回来，否则按钮仍停在「检查工作区」（2026-12-04）
        await refresh()
        heartbeatRef.current?.()
      }

      /**
       * 按钮判据（2026-12-04 改）：**以 `layout.ready` 为准**。
       *
       * 以前是 `phase !== 'idle' || ready`，而 `phase` 只看盘上的清单/任务书，
       * 目录被删光时它仍可能是 workspace_ready —— 于是按钮直接是「智能导入」，
       * 用户没有"把工作区建齐"的入口。现在：服务端给了 layout 就用 layout；
       * 没给（老回执）才退回旧判据。
       */
      const layoutReady = result?.layout?.ready
      const workspaceReadyFlag = result?.ready === true || layoutReady === true
      const wsReady = typeof layoutReady === 'boolean' ? layoutReady : phase !== 'idle' || workspaceReadyFlag

      const groupList = Array.isArray(result.groups) ? result.groups : []
      const currentGid = result.group?.gid ?? null

      const invGroups = Array.isArray(inventory?.groups) ? inventory.groups : []
      const invEntries = invGroups.flatMap((group) => group.entries ?? [])

      const collapsedInvGroups = invGroups.filter((group) => !openGids.includes(group.gid))

      const expandedInvGroups = openGids.map((gid) => invGroups.find((group) => group.gid === gid)).filter(Boolean)

      const renderGroupNode = (group) => {
        const checkable = group.entries.filter((e) => e.selectable !== false)
        const allChecked = checkable.length > 0 && checkable.every((e) => checked[e.id] === true)
        const someChecked = !allChecked && checkable.some((e) => checked[e.id] === true)
        const isDropTarget = dragOverGid === group.gid
        return h(
          'details',
          {
            className: 'wb-dd wb-details wb-grpBox',
            key: `g-${group.gid}`,

            id: `wb-inv-${group.gid}`,

            open: openGids.includes(group.gid),
            onToggle: (ev) => {
              if (ev.target !== ev.currentTarget) return
              const gid = group.gid
              const nextOpen = Boolean(ev.target.open)
              setOpenGids((list) =>
                nextOpen ? [...list.filter((item) => item !== gid), gid] : list.filter((item) => item !== gid),
              )
            },

            onDragOver: (ev) => {
              if (!draggingId) return
              ev.preventDefault()
              if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
              if (dragOverGid !== group.gid) setDragOverGid(group.gid)
            },
            onDragLeave: () => {
              if (dragOverGid === group.gid) setDragOverGid(null)
            },
            onDrop: (ev) => {
              const id = ev.dataTransfer?.getData('text/wb-entry') || draggingId
              ev.preventDefault()
              setDragOverGid(null)
              setDraggingId(null)
              if (id) void doRegroup({ moves: [{ id, gid: group.gid }] })
            },
            style: isDropTarget ? { outline: '2px dashed currentColor', outlineOffset: '2px' } : undefined,
          },
          h(
            'summary',
            { className: 'wb-ddHead' },
            h(
              'span',
              { className: 'wb-ddValue' },
              `组 ${group.gid} · ${group.name}（${group.entries.length} 份` +
                `${group.entries.length ? ` · 新增 ${group.newCount ?? 0} / 历史 ${group.historyCount ?? 0}` : ''}）`,
            ),
            h('span', { className: 'wb-ddChev' }),
          ),
          h(
            'div',
            { className: 'wb-list', style: { marginTop: '6px' } },

            h(
              'div',
              { className: 'wb-row wb-allRow', key: '__selectAll' },
              h('input', {
                type: 'checkbox',
                checked: allChecked,
                disabled: checkable.length === 0 || busy !== null,
                ref: (el) => {
                  if (el) el.indeterminate = someChecked
                },
                title: '全选 / 取消本组（只影响可勾选的来源）',
                onChange: (ev) => {
                  const next = { ...checked }
                  for (const e of checkable) next[e.id] = ev.target.checked
                  syncChecked(next)
                },
              }),
              h('span', { className: 'wb-name' }, `全选本组（${checkable.length} 项）`),
              h('span', { className: 'wb-meta' }, allChecked ? '已全选' : someChecked ? '选了部分' : ''),
            ),
            group.entries.length
              ? group.entries.map((entry) =>
                  h(
                    'div',
                    {
                      className: 'wb-row',
                      key: entry.id,
                      draggable: busy === null && entry.selectable !== false,
                      title: '拖到别的组上可以改归类（只改归类，不动文件）',
                      onDragStart: (ev) => {
                        setDraggingId(entry.id)
                        if (ev.dataTransfer) {
                          ev.dataTransfer.effectAllowed = 'move'
                          ev.dataTransfer.setData('text/wb-entry', String(entry.id))
                        }
                      },
                      onDragEnd: () => {
                        setDraggingId(null)
                        setDragOverGid(null)
                      },
                    },
                    h('input', {
                      type: 'checkbox',
                      checked: checked[entry.id] === true,
                      disabled: entry.selectable === false || busy !== null,
                      onChange: (ev) => syncChecked({ ...checked, [entry.id]: ev.target.checked }),
                    }),
                    h('span', { className: `wb-tag${entry.status === 'new' ? ' new' : ''}` }, entry.status === 'new' ? '新增' : '历史'),
                    h('span', { className: 'wb-tag' }, entry.kind === 'file' ? '文件' : entry.kind === 'url' ? '链接' : '无效'),
                    h('span', { className: 'wb-name', title: entry.relPath ?? entry.label }, entry.label),
                    entry.kind === 'file'
                      ? h(WbDropdown, {
                          value: roles[entry.id] ?? (ROLE_OPTIONS.some(([v]) => v === entry.role) ? entry.role : 'user-material'),
                          title: '这条来源的角色 —— 决定它算用户侧还是 AI 侧（「用户原文」只能用用户侧）',
                          options: ROLE_OPTIONS.map(([value, label]) => ({ value, label })),
                          onPick: (next) => setRoles((r) => ({ ...r, [entry.id]: next })),
                        })
                      : h('span', { className: 'wb-tag' }, entry.role ?? '—'),
                    entry.kind === 'file'
                      ? h(
                          'span',
                          { className: 'wb-meta', title: '台账累计引用次数 · 被现有设定条目引用篇数' },
                          `引用 ${entry.times ?? 0} 次 · 被 ${entry.refEntries ?? 0} 条设定引用`,
                        )
                      : null,
                    h('span', { className: 'wb-meta' }, entry.size ?? ''),
                  ),
                )
              : h('p', { className: 'wb-hint' }, isDropTarget ? '松手就归到这个组。' : '这个组还没有来源 —— 把条目拖到这一块上即可归类。'),
          ),
        )
      }

      const syncChecked = (next) => {
        setChecked(next)
        const keys = []
        for (const entry of invEntries) {
          if (next[entry.id] !== true) continue
          if (entry.kind === 'url' && entry.url) keys.push(`url:${entry.url}`)
          else if (entry.kind === 'file' && (entry.relPath || entry.path)) keys.push(`file:${entry.relPath ?? entry.path}`)
        }
        void send('check', { checked: keys })
      }

      const hasPendingInventory = Boolean(inventory) && !inventory?.confirmedAt
      const listOpen = sheetListOpen

      const doRegroup = async ({ createGroup = null, moves = [] } = {}) => {
        if (regroupBusy) return null
        setRegroupBusy(createGroup ? 'create' : 'move')
        const data = await send('regroup', { createGroup, moves })
        setRegroupBusy(null)
        const p = pickPayload(data) ?? data ?? {}
        if (data?.ok === false || p?.ok === false) {
          setNotice(`重组失败：${explainStaleAction(p.message ?? p.error ?? p.hint ?? '未知原因')}`)
          return null
        }
        if (createGroup) {
          setNewGroupName('')
          const made = Array.isArray(p.created) ? p.created[0] : null
          if (made) {

            setOpenGids((list) => [...list.filter((gid) => gid !== made.gid), made.gid])
            setNotice(`已建组 ${made.gid} · ${made.name}：把条目拖到它上面即可归类。`)
          }
        } else if (p.moved) {
          setNotice(`已把 ${p.moved} 条来源挪到新组。`)
        }
        void loadPipeline()
        void refresh()
        return p
      }

      const finishOnboard = () => {
        markOnboardFlag()
        setOnboardClosed(true)
        setOnboardOpen(false)
        setOnboardStep(0)
        void send('onboarding', { seen: true })
      }

      const finishSplash = () => {
        markSplashFlag()
        setSplashClosed(true)
      }

      const openImport = () => {
        setImportHint(null)
        setImportOpen(true)
      }

      const readDroppedFiles = (fileList) =>
        Promise.all(
          Array.from(fileList ?? []).map(
            (f) =>
              new Promise((resolve) => {
                if (typeof FileReader === 'undefined') return resolve({ name: f.name, error: '当前环境没有 FileReader' })
                if (f.size > 12 * 1024 * 1024) return resolve({ name: f.name, error: '超过 12MB' })
                const reader = new FileReader()
                reader.onload = () => resolve({ name: f.name, size: f.size, data: String(reader.result ?? '').split(',')[1] ?? '' })
                reader.onerror = () => resolve({ name: f.name, error: '读取失败' })
                reader.readAsDataURL(f)
              }),
          ),
        )

      const addFilesToGroup = async (groupId, fileList) => {
        if (!fileList || fileList.length === 0) return
        const results = await readDroppedFiles(fileList)
        const good = results.filter((r) => !r.error && r.data)
        setImportGroups((groups) => groups.map((g) => (g.id === groupId ? { ...g, files: [...g.files, ...good] } : g)))
        const bad = results.filter((r) => r.error)

        if (bad.length) {
          const text = `有 ${bad.length} 个文件读不进来：${bad.map((b) => `${b.name}（${b.error}）`).join('、')}`
          setNotice(text)
          setImportHint(text)
        }
      }

      const addImportGroup = () => {
        setImportGroups((groups) => {
          const nextId = groups.reduce((n, g) => Math.max(n, g.id), 0) + 1
          return [{ id: nextId, mode: 'create', name: '', files: [], links: [{ url: '', name: '' }] }, ...groups]
        })
      }

      const createImportGroup = async (group) => {
        if (importBusy) return
        setImportBusy('group')
        try {
          const typed = String(group.name ?? '').trim()
          const data = await send('groups', { create: typed || true })
          const p = data?.data ?? data?.result ?? data ?? {}
          if (data?.ok === false || p?.ok === false) {
            setImportHint(`建组失败：${p.message ?? p.error ?? p.hint ?? '未知原因'}`)
            return
          }
          const created = p.created ?? null
          const name = String(created?.name ?? typed ?? '').trim()
          setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, mode: 'pick', name } : it)))
          setImportHint(name ? `已创建组「${name}」，这个组块现在指向它。` : '已创建新组。')
          void refresh()
        } catch (error) {
          setImportHint(`建组失败：${error?.message ?? String(error)}`)
        } finally {
          setImportBusy(null)
        }
      }

      const submitImport = async () => {
        if (importBusy) return
        setImportBusy('import')

        const blockName = (group) => String(group?.name ?? '').trim() || undefined
        const groups = importGroups
          .filter((g) => (g.files ?? []).length > 0)
          .map((g) => ({ name: blockName(g), files: g.files.map((f) => ({ name: f.name, data: f.data })) }))
        const links = importGroups
          .flatMap((g) =>
            (g.links ?? []).map((l) => ({ url: String(l.url ?? '').trim(), name: String(l.name ?? '').trim(), group: blockName(g) })),
          )
          .filter((l) => l.url)
        const data = await send('import', { groups, links })
        setImportBusy(null)
        const p = pickPayload(data) ?? data ?? {}
        if (data?.ok === false || p?.ok === false) {
          setNotice(`导入失败：${p.message ?? p.error ?? p.hint ?? '未知原因'}`)
          return
        }
        setImportOpen(false)
        setImportHint(null)
        setImportGroups([{ id: 0, mode: 'pick', name: '', files: [], links: [{ url: '', name: '' }] }])
        const added = p.counts?.added ?? p.counts?.links ?? 0
        const dup = p.counts?.duplicates ?? 0
        const dupFiles = p.counts?.duplicateFiles ?? 0
        const skipReasons = (p.skipped ?? []).map((item) => item?.reason).filter(Boolean)
        const splitNote =
          (p.split?.created?.length ?? 0) > 0
            ? `；分享链接已拆成 ${p.split.created.length} 组文件`
            : (p.split?.existing?.length ?? 0) > 0
              ? `；${p.split.existing.length} 条分享链接之前就拆过（不重复抓）`
              : (p.split?.failed?.length ?? 0) > 0
                ? `；${p.split.failed.length} 条分享链接没抓到正文（已只登记 URL）`
                : ''
        setNotice(

          `已导入 ${p.counts?.files ?? 0} 个文件；链接新增 ${added} 条${dup > 0 ? `、重复 ${dup} 条（已跳过）` : ''}${splitNote}` +
            `${dupFiles > 0 ? `；${dupFiles} 个文件在本组里已经有了（已跳过）` : ''}` +
            `${p.counts?.groups ? `，新建 ${p.counts.groups} 个语料组` : ''}` +
            `${skipReasons.length > 0 ? `。有 ${skipReasons.length} 项没导入：${skipReasons[0]}` : ''}` +
            `。${p.next ?? '点「生成清单」把它们列出来。'}`,
        )
        // 导入只落在一个组里时，② 执行区的「待执行组」跟着它（否则用户还得再手选一次）
        const importedGids = [...new Set((p.imported ?? []).map((item) => item?.gid).filter(Boolean))]
        if (importedGids.length === 1) setRunGroup(importedGids[0])
        void refresh()
      }

      const archiveGroup = async (gid) => {
        const target = String(gid ?? '').trim()
        if (!target || target === '00') {
          setNotice('默认组 00 不能删：未分组的条目都在它下面。')
          return
        }
        const yes =
          typeof window !== 'undefined' && typeof window.confirm === 'function'
            ? window.confirm(`删除组 ${target}？组里的条目会软删（进 回收站/，可恢复），目录保留。`)
            : true
        if (!yes) return
        const data = await send('groups', { archive: target })
        const p = data?.data ?? data?.result ?? data ?? {}
        if (data?.ok === false || p?.ok === false) {
          setNotice(`删除组失败：${p.message ?? p.error ?? data?.message ?? '未知原因'}`)
          return
        }
        setNotice(`已删除组 ${target}：条目软删 ${p.archived?.softDeleted ?? 0} 条，目录保留，随时可恢复。`)
        setRunGroup(null)
        void refresh()
      }

      const runScan = async () => {
        const data = await run('scan', {})
        const p = pickPayload(data) ?? {}
        if (p.ok === false || data?.ok === false) {
          setNotice(`生成清单失败：${p.error ?? data?.message ?? '未知原因'}`)
          return
        }
        setInventoryOpen(true)
        const total = p.inventory?.entries?.length ?? 0
        setNotice(
          total === 0
            ? p.next ?? '没扫到来源：点「智能导入」把资料放进来，或写进 大肥鱼仓库/链接清单.txt。'
            : `已生成清单：${total} 项（新增 ${p.inventory?.counts?.fresh ?? 0} / 历史 ${p.inventory?.counts?.historical ?? 0}）。历史项默认是勾着的（= 已确认），只勾本次新增即可，清单会保持并集。`,
        )
      }

      const submitConfirm = async () => {
        const ids = invEntries.filter((e) => e.selectable !== false && checked[e.id] === true).map((e) => e.id)
        const revoke = invEntries
          .filter((e) => e.selectable !== false && e.checked === true && checked[e.id] !== true)
          .map((e) => e.id)
        if (ids.length === 0 && revoke.length === 0) {
          setNotice('先勾选至少一条来源，再点「提交确认」。')
          return
        }
        const data = await run('confirm', { selected: ids, revoke, roles })
        const p = pickPayload(data) ?? {}
        if (p.ok === false || data?.ok === false) {
          setNotice(`提交确认失败：${p.error ?? p.hint ?? data?.message ?? '未知原因'}`)
          return
        }
        setInventoryOpen(false)

        /**
         * 确认后把「待执行组」同步过去（2026-12-04 用户报障）：
         * 用户在提交确认里勾的是一组来源，执行区却还停在会话绑定组 → 生成任务书时报
         * 「本会话绑定的是组 00，不能访问组 01」。这里按"本次勾选的条目属于哪个组"来定：
         * 只有一个组 → 直接选中它；多个组 → 优先保住当前绑定，否则取第一个。
         */
        const confirmedGids = [...new Set(
          invEntries.filter((e) => e.selectable !== false && checked[e.id] === true).map((e) => e.gid).filter(Boolean),
        )]
        if (confirmedGids.length === 1) setRunGroup(confirmedGids[0])
        else if (confirmedGids.length > 1) setRunGroup(confirmedGids.includes(currentGid) ? currentGid : confirmedGids[0])

        setState((s) => ({ ...s, result: { ...s.result, inventory: s.result?.inventory ? { ...s.result.inventory, confirmedAt: new Date().toISOString() } : null } }))

        const added = p.added ?? 0
        const removed = p.removed ?? 0
        const coerced = Array.isArray(p.coercedRoles) ? p.coercedRoles.length : 0
        setNotice(
          `已确认：本次 ${p.confirmed ?? ids.length} 项${removed > 0 ? `、撤销 ${removed} 项` : ''}` +
            `，来源清单共 ${p.total ?? p.confirmed ?? ids.length} 项（其中本次新增 ${added}）。` +
            (coerced > 0 ? ` ⚠️ ${coerced} 条来源角色未定，已按 user-material 记账，请核对。` : '') +
            '来源清单已写进 大肥鱼工作室/<组>/工作区/ —— 从此「用户原文」的判层有依据了。',
        )
        void refresh()
      }

      const scanButtonLabel =
        busy === 'scan' ? '扫描中…' : busy === 'confirm' ? '提交中…' : listOpen ? tr('提交确认', 'Confirm selection') : tr('生成清单', 'Scan sources')
      const checkedSelectable = invEntries.filter((e) => e.selectable !== false && checked[e.id] === true).length

      const confirmedSeen = Number.isFinite(result.confirmed) ? result.confirmed : Number.isFinite(live?.confirmed) ? live.confirmed : 0
      const stepDone = {
        check: wsReady,
        import: Boolean(result.fileStatus?.total) || invEntries.length > 0,
        scan: hasPendingInventory || Boolean(inventory?.confirmedAt),
        confirm: confirmedSeen > 0,
      }
      const guideStep = (key, text) => h('span', { className: `wb-step${stepDone[key] ? ' done' : ''}`, key }, text)

      zones.push(
        h(
          Zone,
          { key: 'prep', title: '① 载入' },
          h(
            'div',
            { className: 'wb-flow', key: 'guide' },
            h(
              'span',
              { className: 'wb-flowLine' },
              guideStep('check', '① 检查工作区'),
              h('span', { className: 'wb-arrow', key: 'a1' }, '→'),
              guideStep('import', '② 智能导入'),
              h('span', { className: 'wb-arrow', key: 'a2' }, '→'),
              guideStep('scan', '③ 生成清单'),
              h('span', { className: 'wb-arrow', key: 'a3' }, '→'),
              guideStep('confirm', '④ 提交确认'),
            ),

            h(
              'span',
              { className: 'wb-flowLine', key: 'note' },
              '（① 会把 大肥鱼仓库/ 与 大肥鱼工作室/ 的目录一次性建好 —— 幂等，不删文件）',
            ),
          ),

          h(
            'div',
            { className: 'wb-split', style: { marginTop: '6px' } },
            h(
              'button',
              {
                className: 'wb-btn',
                style: { flex: 1 },
                disabled: busy !== null,
                title: wsReady
                  ? '打开智能导入：导入文件 / 导入链接 / 打开仓库'
                  : '缺什么建什么，一次建齐工作区目录（幂等，不删任何文件）',
                onClick: () => (wsReady ? openImport() : void checkAndCreate()),
              },
              busy === 'status' ? '检查中…' : wsReady ? tr('智能导入', 'Smart import') : tr('检查工作区', 'Check workspace'),
            ),
            h(
              'button',
              {
                className: 'wb-btn primary',

                style: { flex: 1 },
                disabled: busy !== null || (listOpen && checkedSelectable === 0),
                title: listOpen
                  ? '把勾选的来源写成「来源清单」+ 引用台账（判层从此有依据）'
                  : '扫 大肥鱼仓库/ 下的资料与链接，生成可勾选的清单，并算出体量与价格',
                onClick: () => void (listOpen ? submitConfirm() : runScan()),
              },
              scanButtonLabel,
            ),

          ),
          h(
            'p',
            { className: 'wb-hint', key: 'why1' },
            '资料放 大肥鱼仓库/<组>/投递/（分组由智能导入里的「语料组」决定）；链接写 大肥鱼仓库/<组>/分享链接/链接清单.txt。',
          ),

          h(
            'div',
            { className: `wb-dd${listOpen ? ' on' : ''}`, key: 'invPanel' },
            h(
              'div',
              {
                className: 'wb-ddHead wb-ddHeadBtn',
                role: 'button',
                tabIndex: 0,
                title: hasPendingInventory ? '展开待确认清单（面板内大页，覆盖载入区）' : '还没有待确认清单，先点「生成清单」',
                onClick: () => {
                  if (!hasPendingInventory) return
                  setInventoryOpen((open) => !open)
                },
                onKeyDown: (ev) => {
                  if (!hasPendingInventory) return
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault()
                    setInventoryOpen((open) => !open)
                  }
                },
              },
              h(
                'span',
                { className: 'wb-ddValue' },
                hasPendingInventory ? `待确认清单（${invEntries.length} 项）` : '待确认清单（空）',
              ),
              h('span', { className: 'wb-ddChev' }),
            ),
          ),

          h('div', { key: 'loadEnd', ref: loadEndRef, style: { height: 0 } }),
        ),
      )

      const offpeak = result.offpeak ?? live?.offpeak ?? null

      const localOffpeak = (() => {
        const bj = new Date(Date.now() + 8 * 3600 * 1000)
        const day = bj.getUTCDay()
        const hour = bj.getUTCHours() + bj.getUTCMinutes() / 60
        const weekend = day === 0 || day === 6
        const inPeak = !weekend && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))
        const at = (h, offsetDays = 0) => {
          const t = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + offsetDays, h, 0, 0)
          return t - 8 * 3600 * 1000
        }
        let changeAt
        if (inPeak) changeAt = hour < 12 ? at(12) : at(18)
        else if (!weekend && hour < 9) changeAt = at(9)
        else if (!weekend && hour >= 12 && hour < 14) changeAt = at(14)
        else {
          let d = 1
          for (; d < 8; d += 1) {
            const w = (day + d) % 7
            if (w !== 0 && w !== 6) break
          }
          changeAt = at(9, d)
        }
        return { isPeak: inPeak, changeAt, weekend, source: 'local' }
      })()

      const shownOffpeak = offpeak ?? localOffpeak
      const estimate = result.estimate ?? null
      const fileStatus = result.fileStatus ?? null
      const progress = result.progress ?? live ?? null
      const sizeBytes = Number.isFinite(estimate?.counts?.bytes) ? estimate.counts.bytes : null
      const totalTokens = Number.isFinite(estimate?.counts?.totalTokens) ? estimate.counts.totalTokens : null
      const costOff = Number.isFinite(estimate?.cost?.offpeak) ? estimate.cost.offpeak : null
      const costPeak = Number.isFinite(estimate?.cost?.peak) ? estimate.cost.peak : null
      const peakMultiplier = Number.isFinite(estimate?.cost?.peakMultiplier) ? estimate.cost.peakMultiplier : null
      const peakTone = shownOffpeak?.isPeak === true
      const toneClass = peakTone ? 'wb-tonePeak' : 'wb-toneOffpeak'

      const fmtDuration = (ms) => {
        if (!Number.isFinite(ms) || ms < 0) return '—'
        const total = Math.max(0, Math.floor(ms / 1000))
        const hh = Math.floor(total / 3600)
        const mm = Math.floor((total % 3600) / 60)
        const ss = total % 60
        if (hh > 0) return `${hh} 小时 ${mm} 分`
        if (mm > 0) return `${mm} 分 ${ss} 秒`
        return `${ss} 秒`
      }

      const liveRemain = Number.isFinite(shownOffpeak?.changeAt) ? Math.max(0, shownOffpeak.changeAt - Date.now()) : shownOffpeak?.remainMs ?? null
      const liveRemainLabel = Number.isFinite(liveRemain) ? fmtDuration(liveRemain) : '—'
      const peakHeadline = peakTone ? `高峰期，还剩 ${liveRemainLabel}` : `低价时段（半价），还剩 ${liveRemainLabel}`

      const confirmedCount = Number.isFinite(progress?.confirmed)
        ? progress.confirmed
        : Number.isFinite(result.confirmed)
          ? result.confirmed
          : 0
      const incrementalDegrades = docsCount === 0 || !bookReady
      const instruction = typeof result.instruction === 'string' ? result.instruction : ''
      const taskPath = typeof result.taskPath === 'string' ? result.taskPath : null

      const missingStep =
        !wsReady
          ? '未刷新/未检测工作区'
          : !hasPendingInventory && confirmedCount === 0
            ? '未提交语料/生成清单'
            : hasPendingInventory && !listOpen
              ? '清单待确认 —— 先展开「生成清单」'
              : hasPendingInventory && checkedSelectable === 0
                ? '清单待确认 —— 勾选来源后点「提交确认」'
                : confirmedCount > 0 && !result.decision
                  ? '来源已确认 —— 还没选择运行方案'
                  : confirmedCount > 0 && !instruction
                    ? '方案已选 —— 还没生成指令'
                    : ''
      const panelStatus =
        busy === 'scan'
          ? '正在生成清单…'
          : busy === 'confirm'
            ? '正在提交确认…'
            : busy === 'task'
              ? '正在生成任务书…'
              : busy === 'import'
                ? '正在导入…'
                : missingStep || (instruction ? '任务书已生成 —— 复制给 agent 执行' : '可以开始执行')
      const agentStatus = progress?.writing ? 'agent 正在写条目' : progress?.headline && confirmedCount > 0 ? progress.headline : ''
      const reportedEvents = Array.isArray(progress?.reported) ? progress.reported.slice(-3) : []

      const modeCards = [
        ['light', '轻量运行', '节省开销，不保证权威'],
        ['full', '全量运行', '全额开销，全部功能开启'],
        [
          'incremental',
          '增量运行',
          incrementalDegrades
            ? '对已有项目增量更新（本地还没有产物 → 本次自动按全量执行）'
            : '对已有项目增量更新',
        ],
      ]
      const runGroupOptions = groupList.length ? groupList : [{ gid: currentGid ?? '00', name: result.group?.name ?? '默认组' }]

      const generateInstruction = async (mode) => {

        const data = await run('task', { mode, group: runGroup ?? currentGid ?? undefined })
        const p = pickPayload(data) ?? {}
        if (p.ok === false || data?.ok === false) {
          setNotice(`生成指令失败：${p.error ?? p.hint ?? data?.message ?? '未知原因'}`)
          return
        }
        setNotice(
          `${p.degraded ? `${p.modeLabel} 在本地没有可增量的产物 → 已按${p.effectiveLabel}生成` : `已生成${p.effectiveLabel}`}任务书：` +
            `${p.taskPath}${p.group ? `（目标组 ${p.group.gid} · ${p.group.name}，已把当前会话绑到该组）` : ''}`,
        )
        void refresh()
      }

      const infoZone = h(
        Zone,
        { key: 'info', title: '执行概览', className: 'wb-zone--info' },

        h(
          'div',
          { className: 'wb-grid' },
          h('div', { className: 'wb-k', key: 'k1' }, '组名'),
          h(
            'div',
            { className: 'wb-v', key: 'v1' },

            h(
              'div',
              { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
              h(WbDropdown, {
                value: runGroup ?? currentGid ?? '',
                wide: true,
                title: '显示当前组；选别的组 = 这次任务书按那个组出（生成时会把会话绑过去）',
                options: runGroupOptions.map((g) => ({ value: g.gid, label: `${g.gid} · ${g.name}` })),
                onPick: (next) => setRunGroup(next),
              }),

              h(
                'button',
                {
                  className: 'wb-btn',
                  disabled: busy !== null || (runGroup ?? currentGid) === '00',
                  title: '删除这个组：条目软删进 回收站/（可恢复），目录保留',
                  onClick: () => void archiveGroup(runGroup ?? currentGid),
                },
                tr('删除组', 'Delete group'),
              ),
            ),
          ),
          h('div', { className: 'wb-k', key: 'k2' }, '时段'),
          h(
            'div',
            {
              className: `wb-v ${toneClass}`,
              key: 'v2',
              title: offpeak
                ? `服务端判定 · 北京时间 ${offpeak.hhmm ?? ''}（${offpeak.weekdayLabel ?? ''}）`
                : '本地按北京时间估算（服务端时段还没回来）；规则：工作日 9-12 / 14-18 高峰，其余低价',
            },
            peakHeadline,
          ),
          h('div', { className: 'wb-k', key: 'k3' }, '价格预期'),
          h(
            'div',
            { className: 'wb-v', key: 'v3' },
            costOff !== null ? `低价 ¥${costOff} / 高峰 ¥${costPeak}${peakMultiplier ? `（高峰贵 ${peakMultiplier} 倍）` : ''}` : '—（点「生成清单」自动算）',
          ),
          h('div', { className: 'wb-k', key: 'k4' }, '待处理体量'),
          h('div', { className: 'wb-v', key: 'v4' }, sizeBytes !== null ? `${fmtBytes(sizeBytes)} · ≈ ${fmtNum(totalTokens)} token` : '—（点「生成清单」自动算）'),
          h('div', { className: 'wb-k', key: 'k5' }, '文件状态'),
          h(
            'div',
            { className: 'wb-v', key: 'v5' },
            fileStatus ? `历史 ${fileStatus.historical} · 新增 ${fileStatus.fresh}（共 ${fileStatus.total}）` : '—（点「生成清单」自动算）',
          ),
        ),
        estimate
          ? h(
              'p',
              { className: 'wb-hint', key: 'estNote' },
              `${estimate.caveat ?? '预计值'} 口径：输入 ×${estimate.factors?.inputFactor ?? '—'}、输出 ×${estimate.factors?.outputFactor ?? '—'}；单价 deepseek-flash。`,
            )
          : null,

        state.error ? h('div', { className: 'wb-warn', key: 'err', style: { marginTop: '8px' } }, state.error) : null,
        result.workspaceSource && result.workspaceSource !== 'session' && result.workspaceSource !== 'explicit'
          ? h(
              'div',
              { className: 'wb-warn', key: 'wssrc', style: { marginTop: '6px' } },
              `工作区来源：${result.workspaceSource === 'client-cache' ? '面板缓存的 cwd（宿主会话服务没给出 cwd）' : result.workspaceSource} —— 如果下面的数据对不上，先切一下会话或重启 DSH。`,
            )
          : null,
        peakTone
          ? h(
              'div',
              { className: 'wb-warn', key: 'peakWarn', style: { marginTop: '8px' } },
              `⚠ 现在是高峰期：同样的活要贵 ${peakMultiplier ?? '数'} 倍（低价 ¥${costOff} → 高峰 ¥${costPeak}）。` +
                `建议等 ${liveRemainLabel} 后再跑。`,
            )
          : null,

        h(
          'div',
          { className: 'wb-statusline', key: 'status' },
          h('span', { className: 'wb-dot' }),
          h('span', null, panelStatus),
          agentStatus ? h('span', { className: 'wb-meta' }, ` · ${agentStatus}`) : null,
        ),
        reportedEvents.length
          ? h(
              'div',
              { className: 'wb-chips', key: 'rp', title: 'agent 主动写进 工作日志/进度.json 的节点' },
              ...reportedEvents.map((ev, i) => h('span', { className: 'wb-chip active', key: `r${i}` }, ev.label ?? String(ev))),
            )
          : null,
      )

      const decideZone = h(
        Zone,
        { key: 'decide', title: '运行方案（三选一）' },
        ...modeCards.map(([value, label, desc]) =>
          h(
            'label',
            { className: `wb-choice${runMode === value ? ' sel' : ''}${value === 'incremental' && incrementalDegrades ? ' peak' : ' safe'}`, key: value },
            h('input', {
              type: 'radio',
              name: 'run-mode',
              checked: runMode === value,

              disabled: busy !== null || confirmedCount === 0,
              onChange: () => setRunMode(value),
            }),
            h('span', null, h('strong', null, label), h('span', { className: 'wb-choiceTone' }, desc)),
          ),
        ),

        h(
          'div',
          { className: 'wb-toolbar', style: { marginTop: '6px' } },
          h(
            'button',
            {
              className: 'wb-btn primary',

              disabled: busy !== null || confirmedCount === 0,
              'aria-disabled': confirmedCount === 0,
              title:
                confirmedCount === 0
                  ? '还没有确认过的来源：先在「载入」里扫描 → 勾选 → 提交确认，再生成任务书'
                  : '按所选方案与目标组写一份任务书（大肥鱼工作室/任务书.md）并给出可复制指令',
              onClick: () => {
                if (confirmedCount === 0) return
                void generateInstruction(runMode)
              },
            },
            busy === 'task' ? '生成中…' : tr('生成指令', 'Generate task'),
          ),
          h(
            'button',
            {
              className: `wb-btn${instruction === '' ? ' is-blocked' : ''}`,

              disabled: busy !== null || instruction === '',
              'aria-disabled': instruction === '',
              title: instruction === '' ? '先点左边的「生成指令」：产出任务书之后这里才有可复制的指令' : '复制这段启动指令',
              onClick: () => {
                if (instruction === '') {
                  setNotice('还没有可复制的指令：先点「生成指令」产出任务书（需要先确认来源）。')
                  return
                }
                void copy(COPY_LAUNCH, instruction)

                const warningsOn = result.settings?.warnings !== false
                if (warningsOn && peakTone) {
                  setPeakAsk({
                    headline: `现在是高峰期（还剩 ${liveRemainLabel} 变成半价）`,
                    detail:
                      '指令已复制，你可以继续。只是这一轮由 agent 落笔，按峰值计费会比低价时段贵。\n\n' +
                      '如果不是急着要，建议等倒计时结束再让 agent 执行；面板本身不消耗 token。',
                  })
                }
              },
            },
            copyLabel(COPY_LAUNCH, '复制指令'),
          ),
        ),
        instruction
          ? h(
              Fold,
              { key: 'ins', style: { marginTop: '6px' }, summary: `指令全文 —— 点这里展开/收起${taskPath ? `（已写入 ${taskPath}）` : ''}` },
              h('pre', { className: 'wb-code', style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, instruction),
            )
          : null,
      )

      zones.push(h(Zone, { key: 'go', title: '② 执行' }, h('div', { className: 'wb-pair', key: 'pair' }, infoZone, decideZone)))

      const importUrlRows = new Map()
      const importRowOf = new Map()
      let importFileCount = 0
      let importLinkCount = 0
      let importBlocked = false
      let importRow = 0
      for (const group of importGroups) {
        importFileCount += (group.files ?? []).length
        const links = group.links ?? []
        for (let i = 0; i < links.length; i += 1) {
          importRow += 1
          importRowOf.set(`${group.id}:${i}`, importRow)
          const url = String(links[i]?.url ?? '').trim()
          const badName = String(links[i]?.name ?? '').includes('|') || String(links[i]?.name ?? '').includes('｜')
          if (badName) importBlocked = true
          if (!url) continue
          importLinkCount += 1
          const rows = importUrlRows.get(url) ?? []
          rows.push(importRow)
          importUrlRows.set(url, rows)
          if (rows.length > 1) importBlocked = true
        }
      }

      const importModal = !importOpen
        ? null
        : h(
            'div',
            {
              className: 'wb-overlay',
              key: 'import',
              onClick: (ev) => {
                if (ev.target === ev.currentTarget) setImportOpen(false)
              },
            },
            h(
              'div',
              { className: 'wb-modal', onClick: (ev) => ev.stopPropagation() },
              h(
                'div',
                { className: 'wb-modalHead' },
                h('span', { className: 'wb-modalTitle' }, tr('智能导入', 'Smart import')),
                h('span', { className: 'wb-meta' }, `目标：${relPath(repoDir, workspaceRef.current)}/投递/`),
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'wb-btn', onClick: () => setImportOpen(false) }, '关闭 ✕'),
              ),

              h(
                'div',
                { className: 'wb-actions wb-two', style: { padding: '8px 10px 0' } },
                h('button', { className: 'wb-btn primary', onClick: () => addImportGroup() }, tr('＋ 创建组', '+ New group')),
                h('button', { className: 'wb-btn', disabled: busy !== null || !wsReady, onClick: () => void openDir(repoDir, '打开大肥鱼仓库') }, tr('打开仓库', 'Open folder')),
              ),
              h(
                'div',
                { className: 'wb-modalBody' },
                h('input', {
                  type: 'file',
                  multiple: true,
                  style: { display: 'none' },
                  ref: (el) => {
                    fileInputRef.current = el
                  },
                  onChange: (ev) => {
                    const target = importTargetIdRef.current ?? importGroups[0]?.id
                    void addFilesToGroup(target, ev.target.files)
                    ev.target.value = ''
                  },
                }),

                importHint ? h('div', { className: 'wb-warn', key: 'ihint' }, importHint) : null,
                h(
                  'span',
                  { className: 'wb-hint', style: { margin: 0 } },
                  '一个组块 = 组名 + 文件 + 链接：文件拖进虚线框（或点框选文件），链接写在框下面。',
                ),
                ...importGroups.map((group) =>
                  h(
                    'div',
                    { className: 'wb-grp', key: `g${group.id}` },
                    h(
                      'div',
                      { className: 'wb-grpHead' },

                      group.mode === 'create'
                        ? [
                            h('input', {
                              className: 'wb-input',
                              key: 'newname',
                              style: { flex: 1, minWidth: 0 },
                              placeholder: '新组名（留空 = 自动命名：第 1 组、第 2 组…）',
                              value: group.name,
                              disabled: importBusy !== null,
                              onChange: (ev) =>
                                setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, name: ev.target.value } : it))),
                              onKeyDown: (ev) => {
                                if (ev.key === 'Enter') void createImportGroup(group)
                                if (ev.key === 'Escape') setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, mode: 'pick', name: '' } : it)))
                              },
                            }),
                            h(
                              'button',
                              { className: 'wb-btn primary', key: 'create', disabled: importBusy !== null, onClick: () => void createImportGroup(group) },
                              tr('一键创建', 'Create'),
                            ),
                            h(
                              'button',
                              {
                                className: 'wb-btn',
                                key: 'cancel',
                                disabled: importBusy !== null,
                                onClick: () => setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, mode: 'pick', name: '' } : it))),
                              },
                              tr('取消', 'Cancel'),
                            ),
                          ]
                        : [
                            h(WbDropdown, {
                              key: 'pick',
                              value: group.name,
                              wide: true,
                              title: '选一个已有组；默认组 = 会话当前组',
                              placeholder: tr('默认组（未分组）', 'Default group'),
                              options: [
                                { value: '', label: tr('默认组（未分组）', 'Default group') },
                                ...groupList
                                  .filter((row) => !row.archived)
                                  .map((row) => ({ value: row.name, label: `${row.name}（${row.gid}）` })),

                                ...(group.name && !groupList.some((row) => row.name === group.name)
                                  ? [{ value: group.name, label: group.name }]
                                  : []),
                              ],
                              onPick: (next) =>
                                setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, name: next } : it))),
                            }),
                            h(
                              'button',
                              {
                                className: 'wb-btn',
                                key: 'new',
                                disabled: importBusy !== null,
                                onClick: () => setImportGroups((list) => list.map((it) => (it.id === group.id ? { ...it, mode: 'create', name: '' } : it))),
                              },
                              tr('＋ 新组', '+ New group'),
                            ),
                          ],
                      h(
                        'span',
                        { className: 'wb-meta', style: { whiteSpace: 'nowrap' } },
                        `${(group.files ?? []).length} 文件 · ${(group.links ?? []).filter((l) => String(l?.url ?? '').trim()).length} 链接`,
                      ),
                      h(
                        'button',
                        {
                          className: 'wb-btn',
                          disabled: importGroups.length <= 1,
                          onClick: () => setImportGroups((list) => list.filter((it) => it.id !== group.id)),
                        },
                        tr('删除组', 'Delete group'),
                      ),
                    ),
                    h(
                      'div',
                      {
                        className: 'wb-drop',
                        'data-wb-drop': true,
                        'data-wb-group': String(group.id),
                        onDragOver: (ev) => ev.preventDefault(),

                        onDrop: (ev) => {
                          if (ev.defaultPrevented) return
                          ev.preventDefault()
                          void addFilesToGroup(group.id, ev.dataTransfer?.files)
                        },
                        onClick: () => {
                          importTargetIdRef.current = group.id
                          fileInputRef.current?.click()
                        },
                        title: '把文件拖进来，或点一下选择文件（单文件 ≤12MB）',
                      },
                      (group.files ?? []).length
                        ? h(
                            'div',
                            { className: 'wb-fileList', style: { width: '100%' } },
                            ...(group.files ?? []).map((f, i) =>
                              h(
                                'div',
                                { className: 'wb-row', key: `${f.name}-${i}` },
                                h('span', { className: 'wb-name' }, f.name),
                                h('span', { className: 'wb-meta' }, fmtBytes(f.size ?? 0)),
                                h(
                                  'button',
                                  {
                                    className: 'wb-btn',
                                    onClick: (ev) => {
                                      ev.stopPropagation()
                                      setImportGroups((list) =>
                                        list.map((it) => (it.id === group.id ? { ...it, files: it.files.filter((_, j) => j !== i) } : it)),
                                      )
                                    },
                                  },
                                  '移除',
                                ),
                              ),
                            ),
                          )
                        : h('span', null, '把文件拖到这里（或点一下选择）—— 先列在这里，点「导入」才真正复制进工作区'),
                    ),

                    ...(group.links ?? []).map((link, i) => {

                      const urlText = String(link.url ?? '').trim()
                      const shareMatch = /chat\.deepseek\.com\/share\/([A-Za-z0-9_-]+)/.exec(urlText)
                      const shortTag = shareMatch ? `share/${shareMatch[1]}` : ''
                      const badName = String(link.name ?? '').includes('|') || String(link.name ?? '').includes('｜')
                      const rowNo = importRowOf.get(`${group.id}:${i}`) ?? i + 1
                      const sameUrlRows = importUrlRows.get(urlText) ?? []
                      const duplicated = Boolean(urlText) && sameUrlRows.length > 1

                      const dupRow = duplicated ? (sameUrlRows.find((n) => n !== rowNo) ?? rowNo) : 0

                      const patchLink = (patch) =>
                        setImportGroups((list) =>
                          list.map((it) =>
                            it.id === group.id ? { ...it, links: (it.links ?? []).map((row, j) => (j === i ? { ...row, ...patch } : row)) } : it,
                          ),
                        )
                      return h(
                        'div',
                        { className: 'wb-row', key: `l${i}`, style: { gap: '6px', flexWrap: 'wrap' } },
                        h('input', {
                          className: 'wb-input',
                          style: { flex: 2, borderColor: duplicated ? '#d33' : undefined },
                          placeholder: 'https://…（一行一个链接；可整段粘贴，自动拆成多行）',
                          value: link.url,
                          onChange: (ev) => patchLink({ url: ev.target.value }),
                          onPaste: (ev) => {

                            const text = String(ev.clipboardData?.getData('text') ?? '')
                            const lines = text
                              .split(/\r?\n/)
                              .map((line) => line.trim())
                              .filter(Boolean)
                            if (lines.length <= 1) return
                            ev.preventDefault()
                            setImportGroups((list) =>
                              list.map((it) => {
                                if (it.id !== group.id) return it
                                const rows = (it.links ?? []).map((row, j) => (j === i ? { ...row, url: lines[0] } : row))
                                for (const extra of lines.slice(1)) rows.push({ url: extra, name: '' })
                                return { ...it, links: rows }
                              }),
                            )
                          },
                        }),
                        h('input', {
                          className: 'wb-input',
                          style: { flex: 1, borderColor: badName ? '#d33' : undefined },
                          placeholder: '给它起个名（可不填，不能带竖线）',
                          value: link.name,
                          onChange: (ev) => patchLink({ name: ev.target.value }),
                        }),
                        h(
                          'button',
                          {
                            className: 'wb-btn',
                            onClick: () =>
                              setImportGroups((list) =>
                                list.map((it) => (it.id === group.id ? { ...it, links: (it.links ?? []).filter((_, j) => j !== i) } : it)),
                              ),
                          },
                          '删除',
                        ),
                        shortTag || duplicated || badName
                          ? h(
                              'div',
                              { className: 'wb-hint', style: { flexBasis: '100%', margin: '-2px 0 0 2px' } },
                              [
                                shortTag ? `短标签 ${shortTag}` : '',
                                duplicated ? `第 ${rowNo} 行与第 ${dupRow} 行重复（同一链接只登记一次）` : '',
                                badName ? `第 ${rowNo} 行的名字里有竖线 | / ｜，不能作为显示名` : '',
                              ]
                                .filter(Boolean)
                                .join(' · '),
                            )
                          : null,
                      )
                    }),
                    h(
                      'div',
                      { className: 'wb-toolbar' },
                      h(
                        'button',
                        {
                          className: 'wb-btn',
                          onClick: () =>
                            setImportGroups((list) =>
                              list.map((it) => (it.id === group.id ? { ...it, links: [...(it.links ?? []), { url: '', name: '' }] } : it)),
                            ),
                        },
                        '＋ 加链接',
                      ),
                    ),
                  ),
                ),
                h(
                  'span',
                  { className: 'wb-hint', style: { margin: 0 } },
                  '链接追加进 大肥鱼仓库/<组>/分享链接/链接清单.txt（重复自动跳过），名字记在工作区/链接名称.json；文件与链接都落在本组名下。',
                ),
              ),
              h(
                'div',
                { className: 'wb-modalFoot' },
                h(
                  'span',
                  { className: 'wb-meta' },
                  `待导入：${importFileCount} 个文件 · ${importLinkCount} 条链接`,
                ),
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'wb-btn', onClick: () => setImportOpen(false) }, tr('取消', 'Cancel')),
                h(
                  'button',
                  {
                    className: 'wb-btn primary',

                    disabled: importBusy !== null || importBlocked,
                    onClick: () => void submitImport(),
                  },
                  importBusy === 'import' ? '导入中…' : '导入',
                ),
              ),
            ),
          )

      const produce = (action, extra = {}) => async () => {
        const data = await run(action, extra)
        const p = pickPayload(data) ?? {}
        if (p.ok === false) {
          setNotice(`${action}：${(p.errors ?? [])[0] ?? p.error ?? p.hint ?? '失败'}`)
          return false
        }
        setNotice(p.next ?? `${action} 完成。`)
        void refresh()
        return true
      }
      const regenerateBook = async () => produce('export', { kind: 'book', format: 'html' })()
      const quickDocs = (() => {
        if (!docsQuickOpen) return null
        const rows = []
        for (const cat of docsTree?.categories ?? []) {
          for (const sec of cat.sections ?? []) {
            for (const it of sec.entries ?? []) {
              rows.push(
                h(
                  'div',
                  { className: 'wb-row', key: it.fileName },
                  h('span', { className: 'wb-tag' }, cat.categoryName),
                  h('span', { className: 'wb-name' }, it.entryName),
                  h('button', { className: 'wb-btn', disabled: busy !== null, onClick: () => void openEntryExternally(it.fileName) }, '用编辑器打开'),
                ),
              )
            }
          }
        }
        if (docsBusy) rows.push(h('div', { className: 'wb-meta', key: 'busy' }, '读取中…'))
        if (!docsBusy && rows.length === 0) rows.push(h('p', { className: 'wb-hint', key: 'empty' }, docsErr ?? '设定条目目录里还没有 txt。'))
        return h('div', { className: 'wb-list', key: 'qwin', style: { marginTop: '6px' } }, ...rows)
      })()

      const outGroups = Array.isArray(result.groupProducts) ? result.groupProducts : []
      const outGroup = outGroups.find((g) => String(g.gid ?? '') === String(currentGid ?? '')) ?? null
      const countOf = (flag, fallback) => ((flag ?? fallback) === true ? 1 : 0)
      const fileCounts = {

        book: countOf(outGroup?.book, outputs.book) + countOf(outGroup?.bookJson, outputs.bookJson),

        docs: docsCount,
        map: countOf(outGroup?.mindmap, outputs.mindmap),
        graph: countOf(outGroup?.graph, undefined),
      }
      const countLabel = (n) => (n > 0 ? `${n} 个文件` : '无')

      zones.push(
        h(
          Zone,
          { key: 'out', title: '③ 产出' },

          h(
            'div',
            { className: 'wb-out', key: 'book' },
            h('div', { className: 'wb-outTitle', key: 't' }, '世界书：', h('span', { className: fileCounts.book > 0 ? 'st ok' : 'st' }, countLabel(fileCounts.book))),
            h('button', { className: 'wb-btn primary', key: 'open', disabled: busy !== null || !bookReady, title: !bookReady ? '尚未生成' : '按关联程序打开', onClick: () => void openFile(bookHtmlPath, '打开世界书') }, '打开'),
            h('div', { className: 'wb-outDesc', key: 'd' }, '可分享的世界设定书'),
            h(
              'button',
              {
                className: 'wb-btn',
                key: 'make',
                disabled: busy !== null || docsCount === 0,
                title: docsCount === 0 ? '设定文档为 0 篇' : '融合 + 导出（零 token，脚本派生）',
                onClick: async () => {
                  if (await regenerateBook()) openFolderSoon(outDir, '世界书 HTML')
                },
              },
              '重新生成',
            ),
          ),

          h(
            'div',
            { className: 'wb-out', key: 'docs' },
            h('div', { className: 'wb-outTitle', key: 't' }, '设定文档：', h('span', { className: fileCounts.docs > 0 ? 'st ok' : 'st' }, countLabel(fileCounts.docs))),
            h(
              'button',
              {
                className: 'wb-btn primary',
                key: 'open',
                disabled: busy !== null || !docsDir,
                title: '列出 大肥鱼工作室/<组>/设定/ 下的 txt，点一条用编辑器打开（写完就已经在盘上了，不是导出）',
                onClick: () => {
                  setDocsQuickOpen((v) => !v)
                  if (!docsTree) void loadDocs()
                },
              },
              docsQuickOpen ? '收起窗口' : '快速打开',
            ),
            h('div', { className: 'wb-outDesc', key: 'd' }, '可独立的设定文档'),
            h('button', { className: 'wb-btn', key: 'dir', disabled: busy !== null || !docsDir, onClick: () => void openDir(docsDir, '打开设定条目目录') }, '打开目录'),
            quickDocs,
          ),

          h(
            'div',
            { className: 'wb-out', key: 'map' },
            h('div', { className: 'wb-outTitle', key: 't' }, '思维导图：', h('span', { className: fileCounts.map > 0 ? 'st ok' : 'st' }, countLabel(fileCounts.map))),
            h('button', { className: 'wb-btn primary', key: 'open', disabled: busy !== null || !outputs.mindmap, onClick: () => void openFile(mindmapPath, '打开思维导图') }, '打开'),
            h('div', { className: 'wb-outDesc', key: 'd' }, '可查看思维导图'),
          ),

          h(
            'div',
            { className: 'wb-out', key: 'graph' },
            h('div', { className: 'wb-outTitle', key: 't' }, '知识图谱：', h('span', { className: fileCounts.graph > 0 ? 'st ok' : 'st' }, countLabel(fileCounts.graph))),
            h(
              'button',
              {
                className: 'wb-btn primary',
                key: 'open',
                disabled: busy !== null || !outGroup?.resultsDir || fileCounts.graph === 0,
                title: fileCounts.graph === 0 ? '尚未生成' : '打开成品目录（图谱是自包含 HTML，面板内不重绘）',
                onClick: () => void openDir(outGroup?.resultsDir, '打开知识图谱目录'),
              },
              '打开目录',
            ),
            h('div', { className: 'wb-outDesc', key: 'd' }, '可共享的知识图谱'),
          ),

          result.settings?.strictValidate === true
            ? h(
                'div',
                { className: 'wb-out', key: 'verify' },
                h('div', { className: 'wb-outTitle', key: 't' }, '设定校验：', h('span', { className: 'st ok' }, '已开启')),
                h(
                  'button',
                  {
                    className: 'wb-btn primary',
                    key: 'copy',
                    disabled: busy !== null,
                    title: '复制一段校验指令，粘到会话里让 agent 执行（面板不跑 agent）',
                    onClick: () =>
                      void copy(
                        COPY_VERIFY,
                        '请校验这本文书：wb_validate{scope:"chapter", strictness:"strict"}，' +
                          '并把设定文档与「用户原文」所指的原始语料逐条比对，列出冲突（时间线、数值、身份、地点），' +
                          '按回执里的 workOrder 修到 0 错再结束。',
                      ),
                  },
                  copyLabel(COPY_VERIFY, '复制校验指令'),
                ),
                h('div', { className: 'wb-outDesc', key: 'd' }, '让 agent 检查世界书与设定文档、和原始语料之间是否冲突（时间线 / 数值 / 身份 / 地点）。'),
                h('button', { className: 'wb-btn', key: 'dir', disabled: busy !== null || !outDir, onClick: () => void openDir(outDir, '打开成品目录') }, '打开成品目录'),
              )
            : null,
        ),
      )

      const peakModal = !peakAsk
        ? null
        : h(
            'div',
            {
              className: 'wb-overlay',
              key: 'peakAsk',
              onClick: (ev) => {
                if (ev.target === ev.currentTarget) setPeakAsk(null)
              },
            },
            h(
              'div',
              { className: 'wb-modal', onClick: (ev) => ev.stopPropagation() },
              h(
                'div',
                { className: 'wb-modalHead' },
                h('span', { className: 'wb-modalTitle' }, '高峰期提醒'),
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'wb-btn', title: '关闭', onClick: () => setPeakAsk(null) }, '✕'),
              ),
              h('p', { className: 'wb-v', style: { fontWeight: 600 } }, peakAsk.headline),
              h('p', { className: 'wb-p', style: { whiteSpace: 'pre-wrap' } }, peakAsk.detail),
              h(
                'div',
                { className: 'wb-modalFoot' },
                h('span', { className: 'wb-meta' }, '可在「设置 → 面板设置 → 高峰期警告」关掉这个提醒。'),
                h('button', { className: 'wb-btn primary', onClick: () => setPeakAsk(null) }, '知道了'),
              ),
            ),
          )

      const onboardStepSafe = Math.max(0, Math.min(ONBOARD_STEPS.length - 1, onboardStep))
      const onboardCurrent = ONBOARD_STEPS[onboardStepSafe]
      const onboardModal = !showOnboard
        ? null
        : h(
            'div',
            {
              className: 'wb-overlay wb-overlayCharm',
              key: 'onboard',
              onClick: (ev) => {
                if (ev.target === ev.currentTarget) finishOnboard()
              },
            },
            h(
              'div',
              { className: 'wb-modal wb-modalCharm', onClick: (ev) => ev.stopPropagation() },
              h(
                'div',
                { className: 'wb-modalHead wb-charmHead' },

                h(
                  'span',
                  { className: 'wb-charmMascot', key: 'mascot', 'aria-hidden': 'true' },
                  h('i', { className: 'wb-charmMascotEye l', key: 'e1' }),
                  h('i', { className: 'wb-charmMascotEye r', key: 'e2' }),
                  h('i', { className: 'wb-charmMascotMouth', key: 'm' }),
                  h('i', { className: 'wb-charmMascotBlush l', key: 'b1' }),
                  h('i', { className: 'wb-charmMascotBlush r', key: 'b2' }),
                ),
                h(
                  'span',
                  { className: 'wb-charmHeadText', key: 'headText' },
                  h(
                    'span',
                    { className: 'wb-modalTitle' },
                    `新手上路 · ${onboardStepSafe + 1}/${ONBOARD_STEPS.length} · ${onboardCurrent.title}`,
                  ),
                  h('span', { className: 'wb-charmSub' }, `${onboardCurrent.emoji ?? '✦'} ${onboardCurrent.tip ?? ''}`),
                ),
                h('span', { style: { flex: 1 } }),
                h('button', { className: 'wb-btn wb-charmSkip', title: '不再显示（随时可从顶栏「引导」重开）', onClick: () => finishOnboard() }, '跳过 ✕'),
              ),
              h(
                'div',
                { className: 'wb-modalBody wb-charmBody', key: 'onboardBody' },

                h(
                  'div',
                  { className: 'wb-stepBar', key: 'stepBar' },
                  ...ONBOARD_STEPS.map((step, index) =>
                    h(
                      'span',
                      {
                        className: `wb-stepChip${index === onboardStepSafe ? ' on' : ''}${index < onboardStepSafe ? ' done' : ''}`,
                        key: step.key,
                        title: `跳到「${step.title}」`,
                        onClick: () => setOnboardStep(index),
                      },
                      `${index < onboardStepSafe ? '✓' : `${index + 1}`} ${step.emoji ?? ''} ${step.title}`.trim(),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'wb-charmBubble', key: 'bubble' },
                  h('p', { className: 'wb-onboardLead', key: 'lead' }, onboardCurrent.lead),
                ),
                h(
                  'ul',
                  { className: 'wb-onboardList wb-charmList', key: 'list' },
                  ...onboardCurrent.bullets.map((text, index) => h('li', { key: `b-${index}` }, text)),
                ),
              ),
              h(
                'div',
                { className: 'wb-modalFoot' },
                h(
                  'span',
                  { className: 'wb-meta wb-charmFootNote' },
                  onboardStepSafe === ONBOARD_STEPS.length - 1 ? '看完就可以开工啦 ✦' : '别怕点错；顶栏「引导」随时能重看',
                ),
                h('span', { style: { flex: 1 } }),
                onboardStepSafe > 0
                  ? h('button', { className: 'wb-btn', onClick: () => setOnboardStep(onboardStepSafe - 1) }, '上一步')
                  : null,
                onboardStepSafe < ONBOARD_STEPS.length - 1
                  ? h('button', { className: 'wb-btn primary', onClick: () => setOnboardStep(onboardStepSafe + 1) }, '下一步')
                  : h('button', { className: 'wb-btn primary', onClick: () => finishOnboard() }, '开始使用'),
              ),
            ),
          )

      const toggleSplashLang = () => setSplashLang((value) => (value === 'zh' ? 'en' : 'zh'))
      const splashScreen = !showSplash
        ? null
        : h(
            'div',
            { className: 'wb-splash', key: 'splash' },
            h('span', { className: 'wb-splashOrb o1', key: 'o1', 'aria-hidden': 'true' }),
            h('span', { className: 'wb-splashOrb o2', key: 'o2', 'aria-hidden': 'true' }),
            h('span', { className: 'wb-splashOrb o3', key: 'o3', 'aria-hidden': 'true' }),
            h(
              'div',
              { className: 'wb-splashBody' },
              splashLang === 'en'
                ? h(
                    'div',
                    { className: 'wb-splashEnPage', key: 'en' },
                    h('p', { key: 'en1' }, 'Your inspiration will sprout, intertwine, and fill me.'),
                    h('p', { key: 'en2' }, 'Will I also be your canvas?'),
                  )
                : h(
                    'div',
                    { className: 'wb-poem', key: 'zh' },
                    h('span', { className: 'wb-l1', key: 'l1' }, '你的灵感也会'),
                    h('span', { className: 'wb-l2', key: 'l2' }, '萌发'),
                    h('span', { className: 'wb-l3', key: 'l3' }, '交织'),
                    h('span', { className: 'wb-l4', key: 'l4' }, '填满我'),
                    h('span', { className: 'wb-l5', key: 'l5' }, '那我也会是你的画布么？'),
                  ),
              h(
                'button',
                { className: 'wb-splashGo', key: 'go', onClick: () => finishSplash() },
                splashLang === 'en' ? 'Shall we begin —' : '让我们开始吧——',
              ),
            ),
            h(
              'div',
              { className: 'wb-splashFoot', key: 'foot' },
              h(
                'button',
                {
                  className: 'wb-splashBrand',
                  key: 'brand',
                  type: 'button',
                  title: '切换中英文 / Switch language',
                  onClick: toggleSplashLang,
                },
                '世界书助手',
              ),
              h('span', { className: 'wb-splashVer', key: 'ver' }, ` · build ${CLIENT_BUILD}`),
            ),
          )

      const renderGroupChip = (group) => {
        const isDropTarget = dragOverGid === group.gid
        return h(
          'button',
          {
            className: 'wb-dockChip',
            key: `chip-${group.gid}`,
            type: 'button',
            title: `展开「${group.name}」（${group.entries.length} 份）；也可以把文件拖到这里直接归类`,
            style: isDropTarget ? { outline: '2px dashed currentColor', outlineOffset: '2px' } : undefined,
            onClick: () => setOpenGids((list) => [...list.filter((gid) => gid !== group.gid), group.gid]),
            onDragOver: (ev) => {
              if (!draggingId) return
              ev.preventDefault()
              if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
              if (dragOverGid !== group.gid) setDragOverGid(group.gid)
            },
            onDragLeave: () => {
              if (dragOverGid === group.gid) setDragOverGid(null)
            },
            onDrop: (ev) => {
              const id = ev.dataTransfer?.getData('text/wb-entry') || draggingId
              ev.preventDefault()
              setDragOverGid(null)
              setDraggingId(null)
              if (id) void doRegroup({ moves: [{ id, gid: group.gid }] })
            },
          },
          `组 ${group.gid} · ${group.name}（${group.entries.length}）`,
        )
      }

      const inventorySheet = !listOpen
        ? null
        : h(
            'div',
            { className: 'wb-sheet', key: 'invSheet', style: sheetTop > 0 ? { top: `${sheetTop}px` } : undefined },
            h(
              'div',
              { className: 'wb-sheetHead' },
              h('span', { className: 'wb-sheetTitle' }, '待确认清单'),

              h('span', { className: 'wb-meta', title: '勾 = 已确认来源；取消勾选一条已确认项 = 撤销它' }, `${invEntries.length} 项 · 已勾选 ${checkedSelectable}（取消勾选 = 撤销）`),
              h('span', { style: { flex: 1 } }),
              h('button', { className: 'wb-btn', disabled: busy !== null, title: '回到载入区', onClick: () => setInventoryOpen(false) }, '收起 ✕'),

            ),
            h(
              'div',
              { className: 'wb-sheetMain' },
              expandedInvGroups.length > 0
                ? expandedInvGroups.map((group) => renderGroupNode(group))
                : h(
                    'p',
                    { className: 'wb-hint', style: { margin: '10px 2px' } },
                    '还没有展开的组。点下面的胶囊展开一个 —— 展开的组占满上面这块，组之间可以直接互拖。',
                  ),
            ),
            h(
              'div',
              { className: 'wb-sheetDock' },
              h(
                'div',
                { className: 'wb-dockHead' },
                h('span', { className: 'wb-meta' }, `其余分组（${collapsedInvGroups.length}）`),
                h('span', { style: { flex: 1 } }),
                h('input', {
                  type: 'text',
                  value: newGroupName,
                  placeholder: '新组名…',
                  title: '建一个组，再把条目拖到它上面',
                  style: { flex: '0 1 150px', minWidth: '90px' },
                  disabled: busy !== null || regroupBusy !== null,
                  onChange: (ev) => setNewGroupName(ev.target.value),
                  onKeyDown: (ev) => {
                    if (ev.key === 'Enter' && newGroupName.trim()) void doRegroup({ createGroup: newGroupName })
                  },
                }),
                h(
                  'button',
                  {
                    className: 'wb-btn',
                    type: 'button',
                    disabled: !newGroupName.trim() || busy !== null || regroupBusy !== null,
                    onClick: () => void doRegroup({ createGroup: newGroupName }),
                  },
                  regroupBusy === 'create' ? '建组中…' : '＋ 新建组',
                ),
              ),
              collapsedInvGroups.length > 0
                ? h('div', { className: 'wb-dockChips' }, ...collapsedInvGroups.map((group) => renderGroupChip(group)))
                : h('p', { className: 'wb-hint' }, '所有组都展开了。'),
            ),
          )

      return h(
        'div',
        { className: 'wb-root', ref: rootRef },
        h('style', null, CSS),
        header,
        h(
          'div',
          { className: 'wb-shell', ref: shellRef },
          h('div', { className: listOpen ? 'wb-body wb-bodyNoScroll' : 'wb-body', ref: bodyScrollRef }, notice ? h('div', { className: 'wb-warn', key: 'notice' }, notice) : null, zones),
          inventorySheet,
        ),
        importModal,
        peakModal,
        onboardModal,
        splashScreen,
      )
    }

    const PanelRoot = (() => {
      const Base = React.Component
      if (typeof Base !== 'function') return WorldbookBody
      class PanelBoundary extends Base {
        constructor(props) {
          super(props)
          this.state = { error: null }
        }
        static getDerivedStateFromError(error) {
          return { error }
        }
        render() {
          if (this.state.error) {
            return h(
              'div',
              { className: 'wb-root', style: { padding: '10px' } },
              h('div', { className: 'wb-warn' }, `世界书面板渲染出错：${this.state.error?.message ?? String(this.state.error)}`),
              h('p', { className: 'wb-hint' }, '刷新页面可以恢复；把这行消息连同「当时在哪个页面」发给插件维护者。'),
            )
          }
          return this.props.children
        }
      }
      return (props) => h(PanelBoundary, null, h(WorldbookBody, props))
    })()

    function WorldbookTitle() {

      return h('span', { className: 'wb-title' }, h('span', { className: 'wb-dot' }), BASE_NAME)
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {

        PLUGIN_CTX = ctx

        LOCALE_CTX = ctx
        try {
          ctx.inject(['remote'], (scope) => {
            REMOTE_SERVICE = scope.remote
          })
        } catch {

        }

        ctx.effect(() => {

          const disposeTab = ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            multiple: false,
            keepMounted: true,
            priority: 'extension',
            title: () => BASE_NAME,
            guide: [
              {
                id: 'worldbook',
                order: 100,
                title: () => BASE_NAME,
                description: () => '扫描语料、按峰谷时段执行、交给 agent 生成可分享的世界书',
              },
            ],
          })

          const disposeBody = ctx.slots.inject(TAB_SLOT, () =>

            ctx.slots.register({ name: TAB_SLOT, key: TAB_ID }, PanelRoot),
          )
          const disposeTitle = ctx.slots.inject(TITLE_SLOT, () =>
            ctx.slots.register({ name: TITLE_SLOT, key: TAB_ID }, WorldbookTitle),
          )

          return () => {
            disposeTitle()
            disposeBody()
            disposeTab()
          }
        })
      },
    }
  },
})


