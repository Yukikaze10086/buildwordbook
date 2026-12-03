// 世界书助手 —— 浏览器半包（右侧栏页签）。
// 结构：三块流程（载入 / 校验 / 产出）+ 设置六张卡（提示词 / 基础 / 高级 / 能力开关 / 面板 / 普通）。
// 为什么这么排、与 2.0 的差异、会话与路径的两套口径，见 docs/代码解析.md#client
window.__ModuleLoader__.load({
  id: 'dsh-worldbook',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /**
     * 可见文案的取词口（2026-12-02）：**先走宿主 Client locale 服务，服务缺席就回退中文**。
     *
     * rc.5 提供 `ctx.locale.resolveText({ zh, en })`（见 @deepseek-ai/dsh-client-locale 的
     * LocaleRuntime.resolveText）；rc.3 没有这个服务。所以这里必须 try + 兜底 ——
     * 这就是「匹配 rc.5、同时兼容 rc.3」的全部要害：有服务就用服务，没有就照旧中文，
     * 任何一侧都不该白屏。
     *
     * 语言切换后的实时刷新需要 ctx.slots.installLocale（本面板暂未接）：切换语言后
     * 重开面板即可看到新语言的已翻译文案；未翻译的文案本来就走中文兜底。
     */
    let LOCALE_CTX = null
    const tr = (zh, en) => {
      try {
        const resolve = LOCALE_CTX && LOCALE_CTX.locale && LOCALE_CTX.locale.resolveText
        if (typeof resolve === 'function') return LOCALE_CTX.locale.resolveText({ zh: zh, en: en })
      } catch {
        /* 服务形态变了就当没有：回退中文，绝不让面板挂掉 */
      }
      return zh
    }

    const ROUTE = 'api/worldbook' // 文档相对形式（不带前导斜杠）
    /**
     * 面板入口候选（按可信度排序）。
     *
     * 为什么要看 DSH 的启动信息：桌面端渲染进程不一定与 HTTP 服务同源，
     * 只靠 location.origin 拼出来的地址可能压根没有这个路由（表现为"无响应"）。
     * 宿主把启动信息注在 window 的启动对象里，凡是看着像服务地址的字符串都试一次；
     * 然后才是同源绝对路径与文档相对路径。
     *
     * 实现刻意只用字符串判断（不写正则/模板字面量）：客户端渲染冒烟用的是
     * "花括号配平"式提取，正则与模板会把它带偏，机器好读比语法糖重要。
     */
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
        /* 宿主没注入就跳过 */
      }
      try {
        push(new URL('/api/worldbook', window.location.origin).toString())
      } catch {
        /* 没有 location（测试环境）就只用相对路径 */
      }
      push(ROUTE)
      return out
    }
    const TAB_SLOT = 'sidebar.right.pane.tab'
    const TITLE_SLOT = 'sidebar.right.pane.tab.title'
    const TAB_ID = 'dsh-worldbook/pane'
    const TAB_KIND = 'worldbook'
    /**
     * 面板标题（带版本号）。
     *
     * 版本号**从 Host 的 GET 载荷现读**（`body.version`，源头是 package.json），
     * 客户端不抄一份 —— 抄了必然出现「面板写 v1.4、实际跑 1.5」这种骗人的状态。
     * 拿不到版本时退回不带版本号的名字（而不是显示一个猜的）。
     */
    const BASE_NAME = '世界书助手'
    /**
     * 客户端构建号。**每次改 client.js 都要往上加**。
     *
     * 为什么需要它：client.js 是当静态资源发给浏览器的，DSH 重启**不会**改变它的 URL ——
     * 浏览器命中缓存时，你看到的是旧面板，而后端已经是新代码。症状是"我明明改了它却没变"。
     * 面板标题里带上这个号，一眼就能判断"浏览器到底跑的是哪一版"。
     */
    const CLIENT_BUILD = '2026-12-03.66'

    /**
     * W-16：只留**真实会出现的四个**阶段。
     * 2.0 的 cost_ready / offpeak_decided / running / deferred / done 在 2.1 永远不会出现，
     * 留着它们等于在界面上编一份不存在的进度（对应分支全是死分支，已一并删掉）。
     */
    const PHASE_LABEL = {
      idle: '未开始',
      workspace_ready: '工作区就绪',
      inventory_ready: '待确认清单已生成',
      confirmed: '已确认来源',
      task_ready: '任务书已生成',
    }

    /** 结果区里可复制的目标：启动指令 / 提示词。 */
    const COPY_LAUNCH = 'launch'
    const COPY_PROMPT = 'prompt'
/** 2026-11-26：产出区的「设定校验」卡复制的那段指令 */
const COPY_VERIFY = 'verify'
/**
 * 面板设置存在浏览器里（localStorage）—— 它是**权威**。
 * 需要服务端配合的请求（生成任务书 / 扫描 / 导入）都把它带上，服务端按这份口径干活。
 */
const LOCAL_SETTINGS_KEY = 'dsh-worldbook:settings'
function readLocalSettings() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem?.(LOCAL_SETTINGS_KEY) : null
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
/**
 * 最近一次**请求失败**的现场（落 localStorage，刷新后还在）。
 *
 * 为什么单独记：面板拿不到数据时，`state` 只活在内存里，用户一刷新就没了；
 * 而"按钮为什么不变成智能导入"这类问题，唯一线索就是那一次请求的 HTTP/错误原文。
 * 记下来之后「诊断信息」里能直接看到，不必再开控制台。
 */
const LAST_FAIL_KEY = 'dsh-worldbook:last-fail'
/**
 * 新手引导看过没有（2026-11-29）。
 *
 * 两份来源，任一为"看过"就不弹：
 *   · 服务端 `dataDir/onboarding.json`（profile 级，换浏览器也记得）；
 *   · 本机 localStorage（服务端还没回来之前先别闪一下）。
 */
const ONBOARD_KEY = 'dsh-worldbook:onboarded'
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
    /* 存不进去不影响引导本身 */
  }
}

/**
 * 开屏（2026-12-03）：**只属于插件面板**的第一层幕。
 *
 * 与新手引导分开记：开屏是"这插件长什么样"的仪式，引导是"这插件怎么用"的说明。
 * 看过开屏不等于学会用 —— 两份标记互不覆盖，顶栏「引导」也只管引导。
 *
 * 存**版本戳**而不是布尔：换一版开屏文案时把 `SPLASH_VERSION` 加一，老用户会重新看到一次；
 * 想彻底不再打扰就把版本戳留着不动。
 *
 * 设计出处：`session-5ce80b2f`（首次启动开屏方案）。那里的结论是「两张图怎么进包」未定，
 * 且面板没有图片引用机制（内联一张 1.2MB，单文件 client.js 会翻几倍）——所以这里用
 * **纯 CSS 画背景**（零资源、跟主题走），文案与版式按那轮量出来的参数：中文两行 + 英文回声，
 * 第二段整体缩进，文字块落在竖向 38%–52%。
 */
const SPLASH_KEY = 'dsh-worldbook:splash'
const SPLASH_VERSION = '2026-12-03.1'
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
    /* 存不进去就当每次都放：开屏失败不该拦住面板 */
  }
}

/**
 * 「未知的面板动作」几乎只有一种成因：**面板是新的，插件服务端还是旧的**。
 *
 * 面板（client.js）由宿主按请求读盘，所以改完就生效；而插件服务端（src/**）是宿主启动时
 * 加载进内存的 ESM 模块 —— 不重启就不会重新读。撞上时用户看到的是一句"未知的面板动作"，
 * 完全联想不到"要重启"，所以这里把结论直接写进提示里。
 */
function explainStaleAction(text) {
  const message = String(text ?? '')
  if (!message.includes('未知的面板动作')) return text
  return `${message} —— 面板已更新、插件服务端还是启动时加载的旧代码：**重启 DSH（或重载插件）**后才认这个动作；这不是操作失误。`
}

/**
 * 新手引导的正文（2026-11-29）。
 *
 * 分四步，对应插件真正的使用顺序：**导入 → 面板 → 设置 → 交活**。
 * 每条都写成"点哪里、会发生什么"，不写抽象说明——引导页最容易犯的错就是把文档抄一遍。
 */
const ONBOARD_STEPS = [
  {
    key: 'import',
    emoji: '📥',
    title: '导入',
    tip: '先把料交给我',
    lead: '嗨～第一步最简单：把资料放进来，我负责把它们变成一本书。',
    bullets: [
      '资料放 `大肥鱼仓库/投递/`（扁平放就好，分组可以晚点再归）；链接写进 `大肥鱼仓库/链接清单.txt`，一行一个。',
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
    /* 存不进去就算了，不能因此让请求失败变得更糟 */
  }
}
function readLastFailure() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem?.(LAST_FAIL_KEY) : null
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}
function clearLastFailure() {
  try {
    window.localStorage?.removeItem?.(LAST_FAIL_KEY)
  } catch {
    /* ignore */
  }
}

    /**
     * 来源角色（与 Host 侧 src/source-roles.mjs 的 SOURCE_ROLES 一一对应）。
     * 面板只做**纠正**：脚本给的自动判据实测会误判，最终以用户选的为准。
     */
    const ROLE_OPTIONS = [
      ['user-material', '用户资料'],
      ['assistant-restate', 'AI 整理'],
      ['assistant-output', 'AI 输出'],
      ['assistant-reasoning', 'AI 推理'],
      ['conversation', '对话记录'],
      ['exclude', '排除'],
    ]

    /**
     * 2.1 **不再提供**的面板动作 → 一句人话原因。必须与 Host 的
     * `src/server/index.mjs`（`RETIRED_ACTIONS`）**一模一样**（9 条）；r16 有一条守卫
     * 比对两张表的键集合，漂了就会红。
     *
     * 为什么要两处都有：Host 侧保证旧缓存/手写请求也拿到一条说得清的回执；
     * 客户端侧保证按钮**根本点不到**，并在旁边显示原因（用户要求：灰掉 + 一行原因，不许点了报错）。
     *
     * 注意：`scan_sources` / `confirm` / `task` **不在**这里 —— 用户 2026-11-25 要求把
     * 「检查工作区 → 生成清单 → 提交确认」三步工作流接回来，它们现在是真能用的
     * （扫描/确认/生成任务书，见 `src/panel/pipeline.mjs`）。
     */
    const RETIRED = {
      estimate: '2.1 不做 token / 费用预估：峰谷时段与计费规则整体移除。',
      check_offpeak: '2.1 移除了峰谷时段与计费规则。',
      prompt: '2.1 的生成指令由插件自带的 SKILL 与工具契约承担，不再往工作区存提示词。',
      defer: '2.1 没有「择期执行」状态机。',
      run: '面板唤不醒 agent（2.0 也只是给一段可复制的指令）：2.1 改为在会话里直接用 wb_* 工具。',
      store_import: '旧库导入走 scripts/migrate-2.1.0.mjs（旁路库 + 影子校验 + 切换），面板不执行。',
      clear_temp_docs: '草稿/ 里是被拒收与截断抢救的原文 —— 删它等于删证据。',
      export_entry: '2.1 只导出整组（单条导出会绕开校准与台账）：单条 txt 直接在创作台/设定条目/ 里。',
      export_ai_library: 'AI文库是 2.0 施工里的死码，2.1 不保留。',
    }
    /**
     * ⚠️ 这份表必须与 Host 的 `RETIRED_ACTIONS` **一模一样**（12 条）。
     *
     * `store_init` 不在这里：它在 Host 侧是"可对齐"（→ status，自动建库幂等），
     * 只是面板上没有这个按钮。放进这张表会让客户端拦掉一个 Host 本来接受的调用 —— 两套口径就不一致了。
     */

    const CSS = `
.wb-root{--wb-ctl-h:24px;display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:var(--dsw-font-xs-13)}
.wb-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
/* 世界书视图的二级顶部栏（用户指定）：左「以条目查看」/ 右「刷新世界书」 */
.wb-bar2{display:flex;align-items:center;gap:6px;padding:6px 8px;flex:none;
  border-bottom:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
/* 整本视图里可点的条目行 */
.wb-secItem{display:flex;align-items:baseline;gap:6px;width:100%;text-align:left;padding:3px 6px;border:0;
  background:transparent;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);cursor:pointer;border-radius:var(--dsw-radius-sm)}
.wb-secItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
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
.wb-pairBody{flex:1 1 auto;min-height:0;max-height:260px;overflow:auto}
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
/* 载入区顶部的常驻状态条：一行说清「设定存哪、有没有问题」 */
.wb-status{display:flex;align-items:center;gap:6px;padding:5px 8px;margin:0 0 8px;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-bg-layer-2);font:var(--dsw-font-xxxs-11);line-height:1.6;flex-wrap:wrap}
.wb-status .ok{color:var(--dsw-alias-state-success-primary);font-weight:600}
.wb-status .bad{color:var(--dsw-alias-state-error-primary);font-weight:600}
.wb-status .muted{color:var(--dsw-alias-label-quaternary)}
.wb-status>.wb-btn{height:20px;padding:0 6px;font:var(--dsw-font-xxxs-11)}
/* 设置里的行内数字输入（分批阈值） */
/* 路径清单：每行「复制路径 → 项目名称 → 相对路径」 */
/* 「重新估算」与两个执行选项垂直对齐：左栏选项、右栏按钮，中线对齐 */
/* 低版本工作区警示（红）：只在检测到旧结构时出现，取代原来的常驻状态条 */
.wb-legacyWarn{display:flex;align-items:center;gap:8px;padding:7px 9px;margin:0 0 8px;border-radius:var(--dsw-radius-sm);
  border:.5px solid var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxxs-11);line-height:1.6}
.wb-legacyIcon{color:var(--dsw-alias-state-error-primary);font-size:14px;flex:none}
.wb-legacyWhy{display:block;margin-top:2px;color:var(--dsw-alias-label-tertiary)}
.wb-decideRow{display:flex;gap:8px;align-items:center}
/* 概览底部的居中操作条（「重新估算」）：按钮水平居中，与上面左对齐的数字行区分开 */
.wb-centerBar{display:flex;justify-content:center;align-items:center;margin-top:8px;flex:none}
.wb-decideOpts{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}.wb-pathList{display:flex;flex-direction:column;gap:4px}
.wb-pathRow{display:grid;grid-template-columns:auto 1fr auto;gap:6px;align-items:center;
  padding:3px 0;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-pathRow:last-child{border-bottom:0}
.wb-pathRow>.wb-btn{height:22px;padding:0 8px;font:var(--dsw-font-xxxs-11);min-width:64px}
.wb-pathName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxs-12)}
.wb-pathRel{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-all;text-align:right;max-width:150px}.wb-inlineNum{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11)}
/* 设置项一行 = 普通开关（2026-11-26 第二次修正）：
   这些项没有"可展开的内容"，一句说明而已，所以不再是折叠控件。
   样式统一用 .wb-led（指示灯 + 轨道滑块 + 标题/说明）。 */
.wb-numInput{width:90px} /* 尺寸与字号由 CSS 末尾的控件规范统一 */
@media (max-width:560px){.wb-actions.wb-four{grid-template-columns:repeat(2,1fr)}}
/* 勾选清单**并入**「扫描并生成清单」控件：用左侧竖线表示它挂在上面那排控件下，
   不再单独做一个折叠控件（新增需求 4）。 */
.wb-attached{margin-top:6px;padding-left:8px;border-left:2px solid var(--dsw-alias-border-l3)}
/* 视图内的次级工具条：打开对应文件 + 显示真实路径（新增需求 3） */
.wb-subbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-bottom:6px;margin-bottom:6px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-path{flex:1;min-width:0;word-break:break-all;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
/* 思维导图两级树（面板内联渲染，零 token） */
.wb-tree{margin:2px 0 10px}
.wb-treeCat{margin:6px 0 2px;font-weight:600;color:var(--dsw-alias-state-business-primary)}
.wb-treeSec{margin:2px 0 2px 12px;padding-left:8px;border-left:2px solid var(--dsw-alias-border-l3)}
.wb-treeEntry{margin:1px 0 1px 12px}
.wb-treeChild{margin:1px 0 1px 26px;color:var(--dsw-alias-label-secondary)}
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
.wb-err{color:var(--dsw-alias-state-error-primary)}
.wb-title{display:inline-flex;align-items:center;gap:5px}
.wb-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-business-primary);flex:none}
.wb-entry{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:8px 10px;margin:0 0 8px}
.wb-canon{margin-top:6px;padding:6px 8px;border-left:3px solid var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2);white-space:pre-wrap}
.wb-label{display:block;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);margin-bottom:3px}
.wb-secName{font-weight:600;margin:6px 0 4px}
/* details 的触发头统一由 .wb-ddHead 负责（不要在别处再定义一套） */
.wb-sub{margin:6px 0 0;padding-top:6px;border-top:.5px solid var(--dsw-alias-border-l3)}
.wb-copyBtn{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
/* 「问答答疑」是一个真链接（a）伪装成按钮：能新开标签页、能右键、能复制、能中键 */
.wb-qaLink{display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
/* ── 「只看单文件」：把面板**整块高度**用起来，并把原文按块排版 ──
   原来目录 34vh + 正文 52vh 两个固定高度叠在同一个滚动容器里，
   正文只占约三分之二、且是整篇 pre 一块到底，读起来很累。
   现在：这个视图自己滚（.wb-fill），正文 flex:1 吃掉剩余高度，
   内容按「条目名 / 子条目 / 字段」分块，行号收成右上角的小徽标。 */
.wb-body.wb-fill{overflow:hidden}
.wb-fileView{flex:1;min-height:0;display:flex;flex-direction:column;gap:6px}
.wb-fileBody{flex:1;min-height:0;overflow:auto;padding-right:2px}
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
/* ── 常驻状态条 ── */
.wb-status{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:4px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
.wb-badge{flex:none;padding:1px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11)}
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
.wb-tab{height:26px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer}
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
/* ⚠️ 输入 / 下拉**不在这张"上色"表里**（2026-11-26）：控件配色统一在 CSS 末尾那一份
   规范里定义。以前这里给它们补了一套琥珀色，与基础规则互相覆盖，同一个下拉出现两种配色。 */
/* 可折叠块 / 可点的摘要 / 页签：同属"能点" */
.wb-tab{ color:#9dc1ff }
.wb-tab:hover{ color:#e8f1ff; background:rgba(63,116,214,.20) }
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
.wb-outHead{display:flex;align-items:baseline;gap:6px}
.wb-outName{flex:1;min-width:0;font:var(--dsw-font-xxs-12);font-weight:600}
.wb-outAct{display:flex;gap:4px;flex:none;margin-top:4px;flex-wrap:wrap}
.wb-outAct>.wb-btn{flex:1 1 auto;min-width:0}
.wb-hint{margin:4px 0 0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);line-height:1.75}
.wb-outPath{margin:3px 0 0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-all;line-height:1.6}
.wb-tools{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
/* 竖向堆叠：生成任务（整行）+ 紧贴其下的两个复制按钮（平分整行，左右边缘自动对齐） */
.wb-stack{flex-direction:column;align-items:stretch;gap:0}
.wb-stack>.wb-btn.big{flex:none;width:100%}
.wb-stack>.wb-tools{margin-top:4px;flex-wrap:nowrap}
.wb-stack>.wb-tools>.wb-btn{flex:1;min-width:0}
/* ── 查看条目（v1.1）：单实体 ↔ 整本世界书 ── */
.wb-seg{display:flex;gap:4px;margin:0 0 6px}
.wb-seg>.wb-btn{flex:1;min-width:0}
.wb-list{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);max-height:38vh;overflow:auto;margin-bottom:8px}
.wb-listCat{padding:3px 8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11);position:sticky;top:0}
.wb-listItem{display:block;width:100%;text-align:left;padding:4px 8px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);cursor:pointer;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.wb-listItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wb-listItem.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font-weight:600}
.wb-listItem .n{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);margin-left:6px}
/* ── 顶部卡片：两行控件（用户指定的次序）──
   第一行「返回世界书 / 刷新世界书」左右各占一半、把整行填满；
   第二行「打开目录」是**横跨整行的常驻下拉**。
   上一版把目录画成自绘列表，和正文挤在同一列里，分不清哪是目录哪是正文、
   27 条条目也认不出边界 —— 改成原生下拉后它常驻一行、不占正文高度，
   层级靠 optgroup 表达，还白拿了键盘操作和长列表滚动。 */
.wb-topCard{display:flex;flex-direction:column;gap:6px;padding:8px;flex:none;
  background:var(--dsw-alias-bg-layer-1);border-bottom:.5px solid var(--dsw-alias-border-l2)}
/* 两个按钮各占一半、把整行填满（用户要的「左右对齐填充」） */
.wb-bar2Fill{display:flex;align-items:stretch;gap:6px;padding:0;width:100%}
/* 目录下拉 = .wb-dd（wide），视觉与尺寸统一在 CSS 末尾的"展开/下拉"规范里（这里不要重写颜色） */
.wb-bar2Fill>.wb-btn{flex:1;min-width:0;justify-content:center;text-align:center}
/* 正文与顶部卡片之间的分隔：一条实线 + 正文自己的上留白 */
.wb-fileBody{border-top:1px solid var(--dsw-alias-border-l2);padding-top:8px}
.wb-fld{margin:8px 0}
.wb-fld>h4{margin:0 0 4px;font:var(--dsw-font-xxxs-11);font-weight:600;color:var(--dsw-alias-label-tertiary);letter-spacing:.04em}
.wb-fld>pre{margin:0;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);white-space:pre-wrap;word-break:break-word;font:var(--dsw-font-xxs-12);line-height:1.7}
.wb-kid{margin:8px 0;padding:6px 8px;border-left:3px solid var(--dsw-alias-border-l2)}
.wb-kid>summary{cursor:pointer;font:var(--dsw-font-xxs-12);font-weight:600;color:var(--dsw-alias-state-business-primary)}
.wb-tl{margin-top:14px;border-top:.5px solid var(--dsw-alias-border-l3);padding-top:8px}
.wb-tlItem{margin:8px 0;padding-left:8px;border-left:2px solid var(--dsw-alias-border-l2)}
.wb-tlHead{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-quaternary)}
.wb-tlRev{font-weight:700;color:var(--dsw-alias-state-business-primary)}
.wb-tlWhy{margin-top:2px;font:var(--dsw-font-xxs-12);line-height:1.7}
.wb-tlDelta{margin-top:2px;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);word-break:break-word;max-height:4.8em;overflow:hidden}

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
:where(.wb-numInput):active:not(:disabled){ background-color:var(--dsw-alias-bg-layer-2) }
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
  animation:wbSplashIn .34s ease both;
}
.wb-splash::after{
  content:''; position:absolute; inset:0; pointer-events:none; opacity:.55;
  background-image:repeating-linear-gradient(45deg, rgba(127,127,127,.055) 0 1px, transparent 1px 3px);
}
.wb-splashOrb{
  position:absolute; border-radius:50%; pointer-events:none; filter:blur(12px); opacity:.6;
  background:radial-gradient(circle at 34% 30%, rgba(255,255,255,.92), rgba(255,158,196,.50) 46%, rgba(255,158,196,0) 72%);
}
.wb-splashOrb.o1{ width:128px; height:128px; left:-34px; top:14%; animation:wbFloat 9s ease-in-out infinite }
.wb-splashOrb.o2{ width:84px;  height:84px;  right:-18px; top:34%; animation:wbFloat 11s ease-in-out infinite reverse }
.wb-splashOrb.o3{ width:64px;  height:64px;  left:16%; bottom:8%; animation:wbFloat 13s ease-in-out infinite }
.wb-splashBody{
  position:relative; z-index:3; width:100%; display:flex; flex-direction:column; justify-content:center;
  padding:22px 24px 30px; gap:4px;
}
/**
 * 开屏文字（2026-12-03 布局定稿）：
 *
 *   Your inspiration will sprout, intertwine, and fill me.
 *   你的灵感也会
 *              萌发、交织、填满我，
 *   那我也会是你的画布么？
 *                      Will I also be your canvas?
 *
 * 中文用**屏幕黑体**（清晰优先，正文不用衬线）：PingFang / 微软雅黑 UI Light / 思源黑体。
 * 英文用**系统自带花体**（Gabriola 最像手写花体，其次 Segoe Script / Lucida Handwriting），
 * 叠一层柔光 + 模糊入场，做出"做梦"的感觉；不联网、不引字体文件。
 */
.wb-splashZh{
  margin:0; color:var(--wb-splash-ink);
  font-family:"PingFang SC","Microsoft YaHei UI Light","Microsoft YaHei UI","Source Han Sans SC","Noto Sans SC","Hiragino Sans GB",sans-serif;
  font-size:22px; line-height:1.95; font-weight:300; letter-spacing:.04em;
  text-shadow:0 1px 0 rgba(0,0,0,.12);
  animation:wbSplashRise .6s .14s both;
}
.wb-splashZhIndent{ margin-left:2.6em; animation-delay:.30s }
.wb-splashZh2{ animation-delay:.44s }
.wb-splashEn{
  margin:0; color:var(--wb-splash-dim); opacity:.88;
  font-family:"Gabriola","Segoe Script","Lucida Handwriting","Brush Script MT","Palatino Linotype",cursive;
  font-style:italic; font-size:15px; line-height:1.65; letter-spacing:.015em;
  text-shadow:0 0 14px rgba(185,166,255,.42), 0 0 26px rgba(255,158,196,.18);
  animation:wbSplashDream .9s .05s both;
}
.wb-splashFoot{
  display:flex; align-items:center; gap:8px; margin-top:24px;
  color:var(--wb-splash-dim); font:var(--dsw-font-xxxs-11);
  animation:wbSplashRise .55s .52s both;
}
.wb-splashFoot::before{ content:'✦'; color:var(--wb-cute-1) }
.wb-splashGo{
  align-self:flex-start; margin-top:16px; height:34px; padding:0 20px; border:0; border-radius:999px;
  color:#3a1f2b; font:var(--dsw-font-xxs-12); font-weight:700; cursor:pointer;
  background:linear-gradient(135deg, var(--wb-cute-1), var(--wb-cute-2));
  box-shadow:0 8px 22px rgba(255,143,177,.36);
  transition:transform .14s ease, box-shadow .14s ease;
  animation:wbSplashRise .55s .60s both;
}
.wb-splashGo:hover{ transform:translateY(-2px) rotate(-1.2deg); box-shadow:0 12px 26px rgba(255,143,177,.46) }
.wb-splashGo:active{ transform:translateY(0) scale(.98) }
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

@keyframes wbSplashIn{ from{ opacity:0 } to{ opacity:1 } }
@keyframes wbSplashRise{ from{ opacity:0; transform:translateY(8px) } to{ opacity:1; transform:none } }
/* 英文花体的入场：先糊再清（做梦的感觉） */
@keyframes wbSplashDream{
  0%{ opacity:0; filter:blur(7px); transform:translateY(7px) }
  60%{ opacity:.9; filter:blur(.5px) }
  100%{ opacity:.88; filter:blur(0); transform:none }
}
@keyframes wbFloat{ 0%,100%{ transform:translate3d(0,0,0) } 50%{ transform:translate3d(0,-14px,0) } }
@keyframes wbMascotBob{ 0%,100%{ transform:translateY(0) rotate(-2deg) } 50%{ transform:translateY(-3px) rotate(2deg) } }
@keyframes wbCharmPop{ from{ opacity:0; transform:translateY(10px) scale(.96) } to{ opacity:1; transform:none } }
@media (prefers-reduced-motion: reduce){
  .wb-splash, .wb-splashZh, .wb-splashEn, .wb-splashFoot, .wb-splashGo,
  .wb-charmMascot, .wb-modalCharm, .wb-charmList>li{ animation:none !important }
  .wb-splashOrb{ animation:none !important }
}
`

    /* ------------------------------ 通信 ------------------------------ */

    /**
     * 某个面板元素属于哪个会话 —— **从 DOM 现读**，拿不到返回 null。
     *
     * 为什么不能只信 props：页签是 `keepMounted` 的，切到新工作区时组件不重新挂载，
     * `props.sessionId` 可能仍是上一个会话的。旧 id 发给 Host 后，`resolveWorkspace()`
     * 会解析出**旧工作区**并去那里建目录 —— 实测症状就是
     * 「在新工作区打开插件，却在老工作区生成文件夹」。
     *
     * DSH 的右侧栏把每个 pane 挂在带 `data-sidebar-right-session` 的容器里
     * （见 dsh-client-ui-sidebar-right 的 `sidebarTargetFromElement`），
     * 所以 DOM 上那个属性才是权威来源。
     */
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

    /** 兜底：props 里记下的会话 id（DOM 拿不到时用）。每次渲染都会刷新。 */
    let SESSION_ID = null

    /**
     * ⚠️ 这里**故意不再存任何"手选工作区"**（2026-11-26 用户裁决）。
     *
     * 之前有一张「选工作区」卡片 + localStorage 持久化，用户判定完全无用：
     * 2.0 的用法就是「朝会话对齐 + 点刷新重新读 cwd」。所以现在：
     *   · 工作区只来自 Host 的解析（会话 → 会话登记表 → 上次对齐的目录，四级兜底在服务端）；
     *   · 客户端只记住**Host 刚回的**那个 cwd（内存，不落盘、不跨会话），
     *     点「刷新」会重新问一次 Host —— 这就是"手动刷新 cwd"。
     */

    /**
     * 把"为什么没加载到"翻译成一句可执行的话。
     * 2026-11-27：用户在面板上只看到"还没加载到 + 刷新"，无法判断是登录、路由还是宿主没重启。
     */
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

    /** 上一次观察到的会话 id：用来检测「切了工作区」。 */
    let SEEN_SESSION = null

    /**
     * 发请求。`sessionId` 由调用方**当场现读**后传进来。
     *
     * 不要在函数内部去读某个"最后一个挂载的面板"的模块级变量：面板可能有多个挂载点
     * （keepMounted + 每个会话一个 pane），那个变量会在两个会话之间来回跳。
     */
    /**
     * 发请求：失败自动重试两次（面板首次挂载、宿主刚重启时最常见的"还没加载到"）。
     *
     * 2026-11-27 故障复盘：原来只发一次，遇到宿主正在重启/路由还没挂上就直接判定失败，
     * 面板顶部只留一句"数据还没加载到"，用户完全不知道是 401、404 还是宿主没加载新代码。
     * 现在：① 失败重试（400ms / 1200ms）；② 回包含 httpStatus 与 code，提示条据此说话。
     */
    async function callAction(action, extra = {}, sessionId) {
      const delays = [0, 400, 1200]
      const TIMEOUT_MS = 8000
      // 候选入口：宿主注入的服务地址 → 同源绝对 → 文档相对（见 apiTargets）
      const targets = apiTargets()
      let last = null
      for (const delay of delays) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
        /**
         * 每次尝试都有超时。2026-11-27 实测：宿主里请求**挂着不返回**时，
         * 面板既没有错误也没有数据（状态一直是 null），顶部只剩一句"还没加载到" ——
         * 加超时后它会变成一条明确的"请求超时"，用户至少知道该重启宿主。
         */
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null
        const startedAt = Date.now()
        // 每次尝试按顺序试所有目标路径；返回 JSON 就用，非 JSON 继续下一个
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
          // 服务端明确说鉴权失败/路由不存在：重试无意义，直接回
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
        // 两个路径都不是 JSON：把最后一次的非 JSON 结果带回去（含 HTTP 与原始响应）
        if (sawNonJson) {
          last = sawNonJson
          // 4xx 不重试（重试也不会变），5xx 才继续下一轮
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

    /**
     * 路径显示的两套口径，必须分清楚（用户问过"这到底是相对还是绝对"）：
     *
     *   · **值本身是绝对路径** —— 后端用 `path.join(cwd, …)` 拼出来的，`<盘符>:\<工作区>\…`
     *   · **显示用「相对工作区」的路径** —— 可跨机器、可以直接贴给 agent
     *   · 「复制路径」复制的是**绝对路径**（拿去粘到终端/资源管理器才用得上）
     *
     * ⚠️ 这里以前只取「末两段」，却被文案叫成「项目相对路径」——
     * 于是 `D:\a\…\工作区\条目文档` 和 `D:\b\…\工作区\条目文档` 显示成同一个字符串，
     * 用户既分不出来、也不能拿它去定位。现在：
     *   · 在工作区内 → 给出**真正的相对路径**（`大肥鱼工作室/创作台/设定条目`）
     *   · 不在工作区内（或还不知道工作区）→ 用 `…/` 开头，明说"这不是完整相对路径"
     */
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
    /**
     * 阶段记录的 `detail` → 一句人话。
     *
     * v1.7.28 之前这里直接 `JSON.stringify`，于是用户在「工作日志」里看到的是
     * `{"files":1,"urls":0,"phaseRefused":{"want":"confirmed",…}}` 这种原始对象，
     * 既看不懂、又像报错。两件事要分开处理：
     *   · `files` / `urls` 是**这一轮扫到了什么** —— 报数字就够；
     *   · `phaseRefused` 是**阶段没往前走** —— 必须翻译成一句能行动的话。
     */
    function fmtLogDetail(detail) {
      if (!detail || typeof detail !== 'object') return ''
      const parts = []
      if (Number.isInteger(detail.files) || Number.isInteger(detail.urls)) {
        parts.push(`文件 ${detail.files ?? 0} · 链接 ${detail.urls ?? 0}`)
      }
      const r = detail.phaseRefused
      if (r && typeof r === 'object') {
        parts.push(`⚠ 阶段没变（停在「${PHASE_LABEL[r.from] ?? r.from ?? '?'}」）：${r.reason ?? '不允许的转移'}`)
      } else if (typeof r === 'string' && r) {
        parts.push(`⚠ 阶段没变：${r}`)
      }
      if (!parts.length) {
        // 兜底：其余键做成 `k=v`，最多三个，避免又把整坨对象倒出来
        for (const [k, v] of Object.entries(detail).slice(0, 3)) {
          if (v === null || typeof v === 'object') continue
          parts.push(`${k}=${v}`)
        }
      }
      const text = parts.join(' · ')
      return text ? `  ${text}` : ''
    }

    /** 倒计时用：把毫秒渲染成「1 小时 23 分」。 */
    function fmtMs(ms) {
      if (ms === null || ms === undefined || !isFinite(ms)) return '—'
      const total = Math.max(0, Math.floor(ms / 1000))
      const hh = Math.floor(total / 3600)
      const mm = Math.floor((total % 3600) / 60)
      const ss = total % 60
      if (hh > 0) return `${hh} 小时 ${mm} 分`
      if (mm > 0) return `${mm} 分 ${ss} 秒`
      return `${ss} 秒`
    }

    /** 千分位：token 数量级大，读起来才不费劲。 */
    function fmtNum(n) {
      if (typeof n !== 'number' || !isFinite(n)) return '—'
      return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /** 文件大小。口径与 Host 侧 estimate.mjs 的 describeSize 保持一致。 */
    function fmtBytes(n) {
      if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '—'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(2)} MB`
    }

    /** 复制到剪贴板，返回是否成功。旧接口兜底：面板可能在非安全上下文里跑。 */
    async function writeClipboard(text) {
      if (text === '') return false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        /* 继续走兜底 */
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

    /* ------------------------- 打开本地目录 ------------------------- */

    /**
     * 打开一个本地目录：走 DSH 官方的 open-in-app 路由。
     *
     *   GET  open-in-app/apps → { apps: ['explorer', ...] }（只列本平台探测到的）
     *   POST open-in-app/open → body { app, path }
     *
     * **`path` 必须是已存在的目录**：主机源码里硬校验 isDirectory，传文件会返回
     * `path must be an absolute directory path`。所以打开**文件**不能走这条 ——
     * 文件的通道是 Session Remote 的 `openWorkspacePath({ path })`（省略 action 时
     * 按文件类型关联打开，文档明确写了含 HTML）。这里先只做目录。
     */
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
          /* 保留状态码描述 */
        }
        return { ok: false, reason }
      } catch (error) {
        return { ok: false, reason: error?.message ?? '打开请求失败' }
      }
    }

    /** 所在目录（打开文件失败时退而求其次，用它兜底）。 */
    function dirOf(p) {
      if (typeof p !== 'string' || p === '') return null
      const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
      return cut > 0 ? p.slice(0, cut) : null
    }

    /* ------------------------- 打开本地文件 ------------------------- */

    /**
     * 会话远程服务（`ctx.remote`）：**打开文件**的唯一官方通道。
     *
     * `open-in-app/open` 那条路由只收目录（主机源码硬校验 isDirectory，传文件 400），
     * 文件要走 Session Remote 的 `session.openWorkspacePath({ path })` ——
     * 省略 `action` 时按文件类型关联打开，文档明确写了含 HTML。
     *
     * 这个服务是可选的：拿不到就降级（打开所在目录 + 复制路径），绝不白屏。
     */
    let REMOTE_SERVICE = null
    let PLUGIN_CTX = null

    function getRemote() {
      if (REMOTE_SERVICE && REMOTE_SERVICE.session) return REMOTE_SERVICE
      try {
        const viaGet = PLUGIN_CTX?.get?.('remote')
        if (viaGet && viaGet.session) return viaGet
      } catch {
        /* 服务不可用：交给降级链 */
      }
      return null
    }

    /** 用会话远程打开一个路径（文件或目录）。 */
    async function openPathViaSession(pathToOpen, { reveal = false } = {}) {
      if (typeof pathToOpen !== 'string' || pathToOpen === '') return { ok: false, reason: '没有可用路径' }
      const remote = getRemote()
      const api = remote?.session
      if (!api || typeof api.openWorkspacePath !== 'function' || api.canOpenWorkspacePath?.() === false) {
        return { ok: false, reason: '当前宿主没有可用的会话远程通道' }
      }
      try {
        const res = await api.openWorkspacePath(reveal ? { path: pathToOpen, action: 'reveal' } : { path: pathToOpen })
        // Remote 调用可能返回 { ok, value } 包装，也可能直接返回结果
        if (res && res.ok === false) {
          return { ok: false, reason: res.error?.message ?? res.error?.code ?? '会话远程未打开该路径' }
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, reason: error?.message ?? '会话远程调用失败' }
      }
    }

    /**
     * 给用户直接可复制的启动指令。
     *
     * 触发条件只用 `taskMdPath`（仅由 task / status 提供），**不能**用 `result.task`：
     * 那其实是 task 动作写进状态文件的**任务正文对象**（title/prompt/sources…），
     * 它没有 `path` 字段，拿它判断必然为假 —— 复制按钮就永远不出现。
     * 有 `launchPrompt`（Host 在 task 动作里给的原文）就用它，避免两处口径漂移。
     */
    function makeLaunchPrompt(result) {
      const md = result?.taskMdPath
      if (typeof md !== 'string' || md === '') return ''
      if (typeof result.launchPrompt === 'string' && result.launchPrompt !== '') return result.launchPrompt
      /**
       * 兜底口令。
       *
       * 原来这里是「读取 <路径> 并按其要求完成世界书；完成后用 worldbook 工具（action=run）
       * 带上 worldbook 路径校验并渲染。」—— 那是一句**照抄的面板解释**，不是给 agent 的活。
       * `action=run` 的校验渲染属于已废弃的四层式流程（见 `废弃/README.md`），
       * 条目文档路径下成品由 `重新生成` 零 token 派生，agent 不该被要求去跑它。
       */
      return `读取 ${md} 并按其要求完成世界书。`
    }

    /**
     * 取数路由的响应形状（Host 侧 `json({ ok, action, workspace, result })`）：
     *   POST → 载荷在 `result` 里；`result: null`（尚无世界书快照）时不能把外壳丢掉。
     *   GET  → `{ ok, route, count, builds, worldbook, ... }`，没有 `result` 键。
     * 两种形状都要能取到「本次操作的结果」，否则面板的阶段与清单永远不会刷新。
     */
    function pickPayload(data) {
      if (!data || typeof data !== 'object') return null
      const inner = data.result
      // 包装形状：{ ok, action, workspace, result }。result 为 null 时不能把外壳丢掉，
      // 否则这次响应里的 phase / launchPrompt / taskMdPath 会被整条丢弃。
      if (inner && typeof inner === 'object') return inner
      if (typeof data.action === 'string') return data
      if ('route' in data) return null // GET 快照：是世界书预览，不是一条操作结果
      return data
    }

    /**
     * 把一个条目文档的原文拆成**可读的块**（纯展示用）。
     *
     * 为什么要在面板里再解析一遍：
     *   `src/shortdoc.mjs` 的 `parseBody()` 是**语义解析器**（校验、归属、字段归一）；
     *   这里只做「把连续文本切成带行号的小段」，好让面板排版。
     *   两者目标不同，所以没有复用 —— 但也因为如此，**这里不许做任何语义判断**
     *   （比如"这个字段该不该存在"），那是校验器的事。
     *
     * 输出每块：`{ kind: 'entry'|'child'|'field', name, from, to, lines: string[] }`
     * 行号是 1 起的闭区间，给「改第几行」用。
     */
    function splitDocBlocks(text) {
      const lines = String(text ?? '').split(/\r?\n/)
      const blocks = []
      const FIELD_RE = /^(简介|详情|用户原文|来源|AI\s?补充)\s*[：:]\s*(.*)$/

      let cur = null // 当前「条目/子条目」块
      let field = null // 当前字段块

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
        if (!cur) continue // 第一个标题之前的散行：忽略（校验器会告警）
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

      // 收尾：去掉字段块首尾的空行，空的字段块整个不画（`简介：` 后面什么都没写）
      for (const b of blocks) {
        for (const f of b.fields) {
          while (f.lines.length && f.lines[0].trim() === '') f.lines.shift()
          while (f.lines.length && f.lines[f.lines.length - 1].trim() === '') f.lines.pop()
        }
        b.fields = b.fields.filter((f) => f.lines.length > 0)
      }
      return blocks
    }

    /** 字段正文 → 普通段落 + 引用行 + 定位符（都是纯展示，不解释语义）。 */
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
        // 定位符：URL 或带 `#行区间` 的路径 —— 短、等宽、弱化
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

    /** 一块 → DOM。行区间收成右上角的小徽标。 */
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

    /**
     * 合并一条操作结果进面板状态。
     *
     * 为什么要「合并」而不是覆盖：不同 action 返回的字段集合并不一样 ——
     * `status` 给全量（时段、倒计时、清单、估算），
     * `prompt` / `task` 只给几个字段，而它们都会经过这里。
     * 若直接覆盖：点一次「保存提示词」就会把时段、倒计时、清单、估算全抹掉
     * （面板会退回「尚未查询」），执行后刚出现的启动指令也会被一次刷新抹掉。
     * 所以：新值里**没带的键**从旧状态继承，明确的 `null` 仍然算新值。
     */
    function mergeResult(prev, next) {
      if (!prev) return next
      if (!next) return prev
      const out = { ...next }
      for (const k of Object.keys(prev)) {
        if (out[k] === undefined) out[k] = prev[k]
      }
      return out
    }

    /* ---------------------------- 小件 ---------------------------- */

    function Zone(props) {
      return h(
        'section',
        { className: `wb-zone${props.className ? ` ${props.className}` : ''}` },
        h('h4', { className: 'wb-zoneHead' }, props.title),
        props.children,
      )
    }

    /**
     * 设置视图里的卡片：标题 + 控件 + 可选说明（用户要求「简洁美观」）。
     *
     * ⚠️ **`order` 必须传到 DOM**。原来这里只给了 `className`，把 `props.order` 丢了 ——
     * 于是所有 `<Card order={n}>` 都是**惰性属性**，视觉顺序永远等于源码顺序。
     * 我连续两轮报「已按重要度重排」，实际一次都没生效（用户两次反馈才查到）。
     *
     * `.wb-cards` 是 `display:flex; flex-direction:column`，所以 `order` 生效。
     */
    /**
     * 指示灯开关（2026-11-26 用户指定设计）。
     *
     * 一行 = 轨道滑块 + 标题/说明；点击整行切换（输入框铺满整行）。
     * 开/关的差异：滑块右移 + 轨道主色 + 标题加粗；不是只换个文字颜色。
     * 用户 2026-11-26 明确：加了滑块之后指示灯是多余的，删掉。
     */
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

    /**
     * 「开启引用」这种**有子项**的开关（2026-11-26 用户要求：可下拉展开双设置）。
     *
     * 与下拉/折叠块同一套 `.wb-dd` 外形；触发头左边是父开关（点它只切父项，不展开），
     * 右边是自绘箭头（点它展开/收起两个子项）。父项关掉时子项置灰不可点。
     */
    function LedGroup(props) {
      const { label, desc, checked, onChange, children } = props
      return h(
        'details',
        { className: 'wb-dd wb-details wb-ledGroup', key: label },
        h(
          'summary',
          {
            className: 'wb-ddHead',
            // 点触发头空白处=展开/收起；点开关本身不展开（开关自己有自己的点击）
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

    /**
     * 设置页卡片 = **可折叠面板**（2026-11-26 重写）。
     *
     * 以前是 `<section class="wb-card">`：永远展开，和面板里其它"点开看更多"是两种形态。
     * 现在统一成 `<details class="wb-dd card">`：头是 `.wb-ddHead`（同高、同箭头、同 hover），
     * 体是 `.wb-ddBody`。**默认展开**（保持原来的版面），点标题仍可收起。
     */
    function Card(props) {
      const [open, setOpen] = React.useState(props.defaultOpen !== false)
      return h(
        'details',
        {
          className: 'wb-dd card',
          style: typeof props.order === 'number' ? { order: props.order } : undefined,
          'data-order': typeof props.order === 'number' ? String(props.order) : undefined,
          open,
          /**
           * ⚠️ `toggle` 在 React 里是会**冒泡**的：卡片里如果再嵌一个 `<details>`，
           * 收里面那个时这里也会收到事件，于是父卡片跟着一起收（用户实测到的问题）。
           * 只处理"事件源就是自己"的情况。
           */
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

    /* 旧的行开关组件已删除（2026-11-26）：勾选项统一由 LedSwitch 承担，见下方组件区 */

    function Choice(props) {
      return h(
        'label',
        { className: `wb-choice${props.selected ? ' sel' : ''}` },
        h('input', { type: 'radio', name: props.name, checked: props.selected, onChange: () => props.onSelect() }),
        h('span', null, h('strong', null, props.title), h('div', { className: 'wb-p' }, props.desc)),
      )
    }

    /**
     * 下拉（唯一组件，2026-11-26）。
     *
     * 以前这里有 `h('select')` 原生下拉：各平台箭头不同、选中态不可控、宽度靠 inline 硬改。
     * 现在统一成 `<details>`：触发头与"折叠块/设置卡片"是同一套 `.wb-ddHead`，
     * 展开面板是同一套 `.wb-ddBody`，选项是同一套 `.wb-ddOption`（选中打 ✓）。
     *
     * 它是个**子组件**，自己的 hooks 不会影响主组件的 hook 顺序（黑屏守门只盯主组件）。
     */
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
        // Esc 关闭：原生下拉的行为，自绘也要有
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
            // 只认自己的 toggle（嵌套 details 的 toggle 会冒泡上来，用户实测把父面板一起收了）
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

    /**
     * 折叠块：点标题展开/收起，**收起时不占高度**。
     *
     * 面板里最长的就是「清单」和「条目明细」两块。用 details 而不是自定义开关：
     * 原生元素自带展开状态、键盘可达、无障碍语义正确，也不需要额外的状态槽
     * （面板的 useState 桩渲染测试里，越少状态越不容易假通过）。
     * 展开状态是 DOM 自己的（非受控），所以不需要任何 props 回传。
     */
    function Fold(props) {
      return h(
        'details',
        { className: `wb-dd wb-details${props.className ? ` ${props.className}` : ''}`, style: props.style },
        h('summary', { className: 'wb-ddHead' }, h('span', { className: 'wb-ddValue' }, props.summary), h('span', { className: 'wb-ddChev' })),
        h('div', { className: 'wb-ddBody' }, props.children),
      )
    }

    /* ------------------------------ 主面板 ------------------------------ */

    /**
     * 按声明顺序重排一组卡片（v1.6.7）。
     *
     * 为什么不用 CSS `order`：那条路我**验不到**。`panel-render` 只能断言
     * "`order` 落到了 `style` 上"（桩不执行函数组件、也拿不到浏览器算好的样式），
     * 而**浏览器有没有照它排只有浏览器知道** —— 用户实测就是没照
     * （`order: 5.2` 的工作日志跑到了最前面）。
     * 这是「props 有值 ≠ 到了 DOM」的下一代：**`style` 有值 ≠ 浏览器照它排**。
     *
     * 重排数组没有这一层不确定性：**DOM 顺序 = 数组顺序**，而数组顺序本地断言得了。
     * `order`（= 每个卡片节点自己的 `props.key`）对不上时当场 `console.warn`，
     * 让"顺序写错了"在开发期就出声，而不是等用户发现。
     */
    function sortCards(nodes, order) {
      const list = [...(nodes ?? [])].filter(Boolean)
      const rank = (n) => {
        const i = order.indexOf(n?.props?.key)
        return i < 0 ? order.length : i
      }
      const sorted = list.slice().sort((a, b) => rank(a) - rank(b))
      const actual = sorted.map((n) => n?.props?.key)
      if (actual.length !== order.length || actual.some((k, i) => k !== order[i])) {
        // eslint-disable-next-line no-console
        console.warn('[worldbook] 设置卡片顺序与声明不一致：', actual, order)
      }
      return sorted
    }

    function WorldbookBody(props) {
      const sessionId = props?.sessionId ?? null
      if (sessionId && sessionId !== SESSION_ID) SESSION_ID = sessionId

      /**
       * 自己的根元素。用 `useState(() => ({current}))` 当 ref 容器，而不是模块级变量：
       * 面板可能有多个挂载点（keepMounted + 每个会话一个 pane），模块级"最后一个"
       * 会在两个会话之间来回跳。
       */
      const [elRef] = React.useState(() => ({ current: null }))
      const rootRef = (el) => {
        elRef.current = el ?? null
      }

      /** 发请求时现读自己这个面板的会话：DOM 优先，props 兜底。 */
      const sidOf = () => domSessionId(elRef.current) ?? SESSION_ID

      /**
       * 已确认的工作区（**只来自 Host 的响应**，不落盘、不跨会话、不可手选）。
       *
       * `resolveWorkspace` 的等级仍然是「会话 → 会话登记表 → 上次对齐的目录」。
       * 这里学到的 cwd 只是**回带**给 Host 当第三条（面板缓存）用；
       * 点「刷新」= 重新问一次 Host（status），会话换了 cwd 就跟过去 —— 2.0 的手感。
       */
      const [workspaceRef] = React.useState(() => ({ current: null }))

      /**
       * 统一出口：带上已知的工作区（**不带 `cwdExplicit`**）。
       *
       * 不带显式标记是有意的：Host 侧优先级仍是"会话 > 登记表 > 面板缓存"，
       * 这样用户在 DSH 里换工作区、点一下刷新就跟过去了；
       * 而"会话解析不到"由服务端的四级兜底负责，不需要面板自己指定目录。
       */
      const send = (action, extra = {}) =>
        callAction(
          action,
          {
            cwd: workspaceRef.current ?? undefined,
            ...extra,
          },
          sidOf(),
        )

      /**
       * 渲染期现读的会话 id（只为「变化检测」用，DOM 拿不到就是 null）。
       * 这里**不 setState** —— 变化交给下面按值触发的 effect，
       * 一秒一次的重渲染不会碰它。
       */
      const liveSession = domSessionId(elRef.current)

      const [state, setState] = React.useState({ busy: null, error: null, phase: 'idle', result: null })
      /**
       * 心跳专用的**旁路状态**（时段 / 进度）。
       *
       * 为什么单独一格：这些信息每 3 秒变一次，而 `result` 代表"上一次动作的真实回执"。
       * 两者混在一个对象里，就会出现"心跳把回执覆盖成半成品"这类毛病。
       */
      const [live, setLive] = React.useState(null)
      /** 纯本地的秒级节拍：只为了让「还剩多久变价」这类倒计时重算，不发任何请求 */
      const [, setClockTick] = React.useState(0)
      /**
       * 心跳重启钩子（2026-11-28）：用户点「刷新」或「检查工作区」之后，
       * 立刻取一次服务端时段、并重新起 1 秒倒计时，保证"从现在开始数"。
       */
      const heartbeatRef = React.useRef(null)
      /**
       * 面板设置**本地权威**（localStorage）。服务端那份只是"给 agent 看的口径来源"，
       * 这里存的是用户点出来的真实偏好 —— 立刻生效、刷新/重启都还在。
       */
      const [localSettings, setLocalSettings] = React.useState(() => {
        try {
          const raw = window.localStorage?.getItem?.(LOCAL_SETTINGS_KEY)
          const parsed = raw ? JSON.parse(raw) : null
          return parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
          return {}
        }
      })
      /** 最近一次服务端同步的结果（设置页诊断行用它说明"到底存没存上"） */
      const [syncInfo, setSyncInfo] = React.useState(null)
      /**
       * 「自检」结果：点一下就知道"面板 → 宿主"这条链通不通。
       *
       * 为什么要有：用户报"检查工作区后按钮没变成智能导入"时，唯一判据是
       * `state.phase`，而 phase 只能来自服务端回执 —— 回执没到，按钮就永远不变。
       * 光看界面分不清是"没拿到数据"还是"拿到了但没渲染"，所以把原始三件事摊开：
       * HTTP 状态 / 耗时 / 回执里的 phase 与 error 原文。
       */
      const [probeInfo, setProbeInfo] = React.useState(null)
      const [probeBusy, setProbeBusy] = React.useState(false)
      const patchLocalSettings = React.useCallback((patch) => {
        setLocalSettings((prev) => {
          const next = { ...prev, ...patch }
          try {
            window.localStorage?.setItem?.(LOCAL_SETTINGS_KEY, JSON.stringify(next))
          } catch {
            /* 存不进就只保留内存里的（不影响这次会话） */
          }
          return next
        })
      }, [])
      const [checked, setChecked] = React.useState({})
      /** 清单里每条来源的角色（可改；提交确认时写回来源清单） */
      const [roles, setRoles] = React.useState({})
      /** 清单是否展开（= 「生成清单」按钮是否已变成「提交确认」） */
      const [inventoryOpen, setInventoryOpen] = React.useState(false)
      /**
       * 待确认清单里"展开了哪几组"（数组顺序 = 展开顺序）。
       *
       * 展开的组会被排到清单**底部**（见下面的 orderedInvGroups），拖拽时目标就在手边；
       * 最后展开的那个在最下面，也就离鼠标最近。
       */
      const [openGids, setOpenGids] = React.useState([])
      /**
       * 大页的定位（2026-11-30 用户要求"贴着载入区底部展开"）：
       * 在载入区末尾放一个 0 高度的锚点，量它到 `.wb-shell` 的偏移，直接写成大页的 top。
       * 量不到（测试桩没有 DOM）就退回 CSS 里的 40% 默认值。
       */
      const shellRef = React.useRef(null)
      const loadEndRef = React.useRef(null)
      const bodyScrollRef = React.useRef(null)
      const [sheetTop, setSheetTop] = React.useState(0)
      /**
       * 展开某个组之后，它会被挪到清单底部 —— 顺手把它滚进视野，否则用户点完还得自己找。
       * 只滚最后展开的那个；测试桩没有 DOM，忽略即可。
       */
      React.useEffect(() => {
        const last = openGids[openGids.length - 1]
        if (!last) return
        try {
          const el = typeof document !== 'undefined' ? document.getElementById(`wb-inv-${last}`) : null
          if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
        } catch {
          /* 没有 DOM 的环境（单测桩）：忽略 */
        }
      }, [openGids.join(',')])
      /** 运行方案：light / full / incremental */
      const [runMode, setRunMode] = React.useState('full')
      /** 条目文档的「快速打开窗口」 */
      const [docsQuickOpen, setDocsQuickOpen] = React.useState(false)
      /** 悬浮导入面板：是否打开、语料组块、正在导入 */
      const [importOpen, setImportOpen] = React.useState(false)
      /**
       * 组是**容器**（用户 2026-11-28）：一个块里同时装组名、文件、链接。
       * 链接不再是一串独立的行（各带一个组下拉），而是挂在各自组的 `links` 里。
       */
      /**
       * 智能导入的组块（2026-12-02 改）：
       *   `mode: 'pick'`（默认）= 下拉选**已有组**（默认组排第一，空值 = 落到默认组）；
       *   `mode: 'create'`   = 下拉被替换成"新组命名 + 一键创建"（名字留空 = 服务端自动命名 第 N 组）。
       */
      const [importGroups, setImportGroups] = React.useState([{ id: 0, mode: 'pick', name: '', files: [], links: [{ url: '', name: '' }] }])
      const [importBusy, setImportBusy] = React.useState(null)
      /** 浮层内的提示（`notice` 画在面板正文里，被浮层盖住时看不见） */
      const [importHint, setImportHint] = React.useState(null)
      /**
       * 待确认清单里的重组操作（2026-11-29）：
       *   · 新组名 + 正在提交的标记；
       *   · 被拖动的条目 id / 当前悬停的组 gid —— 只用于高亮落点，真正归组走服务端 `regroup`。
       */
      const [newGroupName, setNewGroupName] = React.useState('')
      const [regroupBusy, setRegroupBusy] = React.useState(null)
      const [draggingId, setDraggingId] = React.useState(null)
      const [dragOverGid, setDragOverGid] = React.useState(null)
      /** ③ 产出区的四个格：book / docs / map / graph */
      const [prodTab, setProdTab] = React.useState('book')
      /** 运行方案里选的目标组（任务书按它出，并把会话绑过去） */
      const [runGroup, setRunGroup] = React.useState(null)
      /** 世界书页的四个格 + 当前"看哪个组"（只看，不改当前组） */
      const [wbTab, setWbTab] = React.useState('book')
      const [wbGid, setWbGid] = React.useState(null)
      /**
       * 页内搜索（2026-11-27 用户指定：世界书页统一布局，左 75% 搜索框、右 25% 组下拉）。
       * 只搜**当前这一格**已经渲染出来的内容，命中处滚动到屏幕中间并加高亮框；
       * 回车在多个命中之间循环（不打断用户输入）。
       */
      const [pageQuery, setPageQuery] = React.useState('')
      const pageHitRef = React.useRef(-1)
      /**
       * ⚠️ 这两个 ref 必须在**所有视图分支之前**声明。
       *
       * 它们原先写在悬浮导入面板那一段（流程视图里），而 book / settings 视图会提前 return ——
       * 于是切页面时 hook 数量变了，React 直接抛 "Rendered fewer hooks than expected"，
       * 面板从那一刻起永久黑屏（用户实测：重启后只有第一次操作能显示）。
       */
      const fileInputRef = React.useState(() => ({ current: null }))[0]
      const importTargetIdRef = React.useState(() => ({ current: null }))[0]
      const [prompt, setPrompt] = React.useState('')
      const [promptTouched, setPromptTouched] = React.useState(false)
      /** 提示词库：当前这份的名字（输入框里那行；空=自动命名） */
      const [promptName, setPromptName] = React.useState('')
      /* bookPath / setBookPath 随「校验并渲染」输入框一起移除（v1.6.4）——
       * 那是四层式的写盘入口，会绕过条目文档链路写 HTML。面板不再需要这个 state。 */
      const [worldbook, setWorldbook] = React.useState(null)
      /**
       * 顶部栏两个「查看」控件（新增需求 3）：flow | book | map。
       * 三个视图共用同一套 header / 状态条，切换时不重新请求状态机。
       */
      const [view, setView] = React.useState('flow')
      /** GET 路由回来的**成品文件通道**：路径 + 存在性 + 导图两级树 */
      const [products, setProducts] = React.useState(null)
      /** Host 报上来的版本号（源头是 package.json）—— 标题显示用 */
      const [hostVersion, setHostVersion] = React.useState(null)
      /**
       * v1.1「查看条目」视图的状态。
       *
       * 这是**只读**视图：面板不提供任何编辑入口，用户想改就跟 agent 说。
       * 所以这里只有「选中 / 读出来 / 看台账 / 导出」四件事，没有输入框。
       */
      /**
       * 世界书视图的状态（v1.6.14 重做）。
       *
       * 用户给的结构是三件套：
       *   `打开目录`     —— 读出**磁盘上**的条目文档，生成「大分类 → 子分类 → 条目」可点列表
       *   `只看单文件`   —— 正文区只显示一个 `.txt` 的原文，用目录在文件之间跳
       *   `刷新世界书`   —— 重读成品 + 重读磁盘清单（agent 改完不一定立刻反映出来）
       *
       * 为什么读磁盘、不读库：库可能不存在 / 是空库 / 和 txt 不同步。
       * 用户要读的是**他手边那几个 txt**（他打开、他改），所以 `list_shortdocs` /
       * `read_shortdoc` 是直接读磁盘的。404 工作区实测就是"有库但空库"。
       */
      const [fileMode, setFileMode] = React.useState(false) // 只看单文件
      const [docsTree, setDocsTree] = React.useState(null) // buildShortdocTree() 的结果
      const [docsBusy, setDocsBusy] = React.useState(false)
      const [docsErr, setDocsErr] = React.useState(null)
      const [docFile, setDocFile] = React.useState(null) // read_shortdoc() 的结果
      /** W-08：修订时间线（null=没打开；[]=打开过但这条还没修订） */
      const [revs, setRevs] = React.useState(null)
      /**
       * ⚙ 设置里的两个显示选项（**拆开、各自默认勾选**）。
       *
       * 拆成两项是因为它们是两件事：有人只关心「这批文件多大」，有人只关心「要花多少 token」。
       * 默认勾上是因为概览里没有它们，用户就得先去设置里找一次 —— 默认给出来更省事。
       */
      /**
       * 显示项（v1.5）。
       *
       * ⚠️ v1.4 这里是 `useState(true)` —— **纯面板内存，刷新就丢**。
       * 用户改完以为存上了，其实下次打开又回到默认。现在从工作区设置派生，
       * 定义位置在下面 `settings` 拿到之后（见「工作区设置」那一段）。
       */
      /** 复制反馈：记录刚复制的是哪一条，2 秒后自动回落 */
      const [copied, setCopied] = React.useState(null)
      /** 打开目录失败等一次性提示 */
      const [notice, setNotice] = React.useState(null)
      /**
       * 危险设置项的二次确认（2026-11-26：用户要求「放开限制」勾选时弹窗警告）。
       * `{ title, body, onOk }`；关闭即清空。面板里唯一一个通用确认弹窗。
       */
      const [ask, setAsk] = React.useState(null)
      /**
       * 高峰期复制执行指令时的提示弹窗（2026-11-26 用户要求「可以直接 X 掉」）。
       * `{ headline, detail }`；不阻断操作，复制已经发生。
       */
      const [peakAsk, setPeakAsk] = React.useState(null)
      /**
       * 新手引导（2026-11-29）：首次安装弹一次，分「导入 → 面板介绍 → 设置介绍 → 开始使用」四步。
       * 是否"已经看过"由服务端 profile 标记（`dataDir/onboarding.json`）与本机 localStorage 共同决定，
       * 顶栏「引导」按钮可以随时重看。
       */
      const [onboardOpen, setOnboardOpen] = React.useState(false)
      const [onboardClosed, setOnboardClosed] = React.useState(false)
      /** 开屏是否已被本次挂载关掉（跨刷新由 localStorage 的版本戳管）。 */
      const [splashClosed, setSplashClosed] = React.useState(false)
      const [onboardStep, setOnboardStep] = React.useState(0)      /**
       * 重建索引的进度/结果（v1.3）。
       * 迁移是**一条链**（建库 → 导入 → 验证），所以要有地方报告「现在走到第几步」——
       * 只给一个转圈的话，用户不知道慢在哪一步、也不知道失败在哪一步。
       */
      const [migrateNote, setMigrateNote] = React.useState(null)
      /**
       * 每秒重渲染一次（2.1 保留，**不是**为了倒计时）。
       *
       * `liveSession` 是在**渲染期**从 DOM 现读的（`domSessionId(elRef.current)`），
       * 只有发生过一次重渲染，下面的 `[liveSession]` effect 才有机会发现"会话换了"。
       * 页签是 keepMounted 的，切会话不会重新挂载 —— 没有这个 tick，切了工作区面板不会自己重置。
       */
      const [, tick] = React.useState(0)

      React.useEffect(() => {
        /**
         * 页面不可见时**不做**这每秒一次的全量重渲染（2026-11-27）。
         *
         * tick 的唯一作用是"让渲染期读到的 liveSession 有机会被发现变化"，而面板挂在
         * keepMounted 的页签上 —— 用户切走之后，每秒重渲染整棵面板树纯属白烧 CPU；
         * 后台标签页还会被浏览器节流成随机时刻，反而更抖。
         * 恢复可见时立刻补一次，"切了会话要重置面板"这条判断不会因此漏掉。
         */
        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
        /**
         * 1 秒一次的**会话探测**，不是"每秒重渲染"（2026-11-28 修）。
         *
         * 旧实现每秒 `tick(n+1)` 一次，等于把整棵面板树重渲染一遍 —— 面板挂在 keepMounted
         * 页签上，用户离开时它还在烧 CPU，而且任何"渲染期读 state"的地方都会被这种节奏
         * 反复触发。现在只在**会话 id 真的变了**的时候才 bump 一次；读 DOM 属性本身是零成本的。
         */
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

      /**
       * W-19（26a）：Esc 关「智能导入」浮层；里面填了东西就先问一句再关。
       *
       * ⚠️ 必须挂在组件顶部（第一个 `if (view === …)` 之前）：页签 keepMounted，
       * 视图分支后 hook 数量一变 React 就卸载子树，之后永久黑屏。
       */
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
       * 拖拽接管（2026-11-28 用户要求）：浮层开着时，拖进来的文件由面板处理。
       *
       * 为什么挂在 window 的**捕获段**：DSH 自己的拖入监听也在这两个节点上，
       * 不抢在它前面 preventDefault / stopPropagation，文件就变成"用户输入附件"，
       * 插件这块虚线框永远收不到（用户原话：成了一个滚木功能）。
       *
       * 为什么落点内**直接取文件**、而不是放行给 .wb-drop 的 onDrop：
       * 捕获段一 stopPropagation，事件就到不了 React 根容器，onDrop 根本不会触发，
       * "挡住 DSH" 与 "交给 onDrop" 只能留一个 —— 留挡住 DSH。onDrop 保留作兜底。
       */
      React.useEffect(() => {
        if (!importOpen) return undefined
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const TYPES = ['dragenter', 'dragover', 'dragleave', 'drop']
        const zoneOf = (target) =>
          target && typeof target.closest === 'function' ? target.closest('.wb-drop, [data-wb-drop]') : null
        const onDrag = (ev) => {
          // 一律挡默认行为：浏览器会把拖进来的 pdf/图片直接当页面打开
          if (typeof ev.preventDefault === 'function') ev.preventDefault()
          const zone = zoneOf(ev.target)
          const stop = () => {
            if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
          }
          if (!zone) {
            stop()
            // 拖到框外不要静默吞掉：说一句，别让人以为面板没反应
            if (ev.type === 'drop') setImportHint('请把文件拖到组下面的虚线框内 —— 松手在框外不算导入。')
            return
          }
          if (ev.type === 'dragover' && ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'
          if (ev.type !== 'drop') return
          stop()
          const gid = Number(zone.getAttribute ? zone.getAttribute('data-wb-group') : NaN)
          if (!Number.isFinite(gid)) return
          setImportHint(null)
          void addFilesToGroup(gid, ev.dataTransfer?.files)
        }
        for (const type of TYPES) window.addEventListener(type, onDrag, true)
        return () => {
          for (const type of TYPES) window.removeEventListener(type, onDrag, true)
        }
      }, [importOpen])

      /**
       * 切了工作区就重置面板。
       *
       * **按值触发**：deps 是字符串，只有真的换了会话 effect 才跑。
       * 早先用 `setInterval` 每秒轮询一次会话，只要判断稍有抖动就变成
       * "每秒重置一次" —— 界面频闪，用户没法用。轮询这种活绝不能挂在渲染循环上。
       */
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
        // 换了工作区：这两个"选中的组"必须清掉，否则会拿着上一个工作区的 gid 去查
        setWbGid(null)
        setRunGroup(null)
        /**
         * 也把**面板记住的工作区**清掉：会话变了要重新按新会话解析一次。
         * 清掉之后 refresh() 会重新问 Host（会话 → 登记表 → 上次对齐的目录，逐级兜底）。
         */
        workspaceRef.current = null
        // 切会话/切工作区：立刻按新工作区回读清单（否则 3 秒内可能拿着上一个工作区的清单）
        void loadPipeline()
        setWorldbook(null)
        setNotice(null)
        setState({ busy: null, error: null, phase: 'idle', result: null })
        void refresh()
        // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh 已由 SEEN_SESSION 去重
      }, [liveSession])

      /**
       * ⚠️ v2.1.0：**时段轮询整块移除**。
       *
       * 2.0 这里每跨过一个峰谷切换点就 `callAction('check_offpeak')` 补一次查询。
       * 2.1 把峰谷时段与计费规则整体删掉了（施工 §1），`check_offpeak` 现在是
       * 「不再提供的动作」—— 留着这段只会让面板每次打开都打一次注定失败、
       * 而且没人读的请求。
       *
       * 同理，`countdown` / `liveRemain` 的每日倒计时在 2.1 没有消费方；
       * 倒计时只在常驻状态条里用过，而那条在 2.1 已经不存在了。
       */

      const copy = React.useCallback(async (kind, text) => {
        const ok = await writeClipboard(String(text ?? ''))
        setCopied(ok ? kind : `fail:${kind}`)
        setTimeout(() => setCopied((c) => (c === kind || c === `fail:${kind}` ? null : c)), 2000)
      }, [])

      const applyResult = React.useCallback((data) => {
        if (!data) return
        const p = pickPayload(data)
        // 学到工作区就记下来（只记 Host 回的，不落盘）：后续请求回带它当"面板缓存"
        const learned = data.workspace ?? p?.workspace
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        // 工作区是"按上次对齐的目录沿用"时说出来（否则用户以为它在按会话走）
        const inferred = Array.isArray(data.warnings) ? data.warnings.find((warning) => warning?.code === 'WORKSPACE_INFERRED') : null
        if (inferred) setNotice(inferred.message ?? String(inferred))
        setState((s) => ({
          ...s,
          busy: null,
          phase: p?.phase ?? s.phase,
          // 路由把操作结果包在 result 里；这里同时接纳两种形状，并保住任务文件信息
          result: mergeResult(s.result, p),
          error: data.ok === false ? explainStaleAction(data.error ?? p?.error ?? data.message ?? '执行失败') : null,
        }))
        const entries = p?.inventory?.entries
        if (Array.isArray(entries)) {
          const next = {}
          for (const e of entries) next[e.id] = e.checked === true
          setChecked(next)
          // 角色只补缺：用户已经改过的行不覆盖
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
          /**
           * 兜底闸：死动作**不发请求**。
           *
           * 面板上对应控件已经 `disabled` 了，但少一个 setTimeout / 一个漏禁的按钮
           * 就会真的打出去 —— 而那种请求在 2.1 只会回 `ACTION_RETIRED`。
           * 在这里拦下来，用户看到的是那一句人话原因，而不是"执行失败"。
           */
          const why = RETIRED[action]
          if (why) {
            setState((s) => ({ ...s, busy: null }))
            setNotice(`「${action}」在 2.1 已移除：${why}`)
            return { ok: false, action, code: 'ACTION_RETIRED', result: { ok: false, error: why, code: 'ACTION_RETIRED' } }
          }
          setState((s) => ({ ...s, busy: action, error: null }))
          // 带上已学到的工作区：Host 侧 `cwd` 的优先级高于 sessionId
          const data = await send(action, extra)
          applyResult(data)
          return data
        },
        [applyResult, workspaceRef],
      )

      const refresh = React.useCallback(async () => {
        /**
         * ① 先清掉"面板记住的 cwd"：这样 status 里的 cwd 是空的，
         *    服务端只能按**会话 → 登记表 → 上次对齐**的顺序重新解析（2.0 的动线）。
         */
        workspaceRef.current = null
        const data = await send('status')
        const p = pickPayload(data)
        const learned = data?.workspace ?? p?.workspace
        const previous = workspaceRef.current
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        /**
         * ② 工作区变了就把面板**挂过去**：清掉跨工作区的临时状态，四格按新目录重读。
         *    只更新状态不重读，会看到"路径变了、内容还是上一个工作区的"。
         */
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
          // 回执没带 phase 时**保留上一次**，不要退回 idle：否则任何一次残缺响应都会把
          // 「智能导入」按钮打回「检查工作区」（3 秒心跳一次，用户会以为"点了没用"）
          phase: p?.phase ?? s.phase,
          // status 不带 task：合并保留，避免刷新抹掉刚生成的启动指令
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
        // 只在用户还没动过文本框时回填，避免覆盖正在输入的内容
        if (!promptTouched && typeof p?.prompt === 'string') setPrompt(p.prompt)
        /**
         * ③ 用户点了「刷新」= 重新对齐一次时间轴（2026-11-28 用户要求）：
         * 立刻向宿主取一次当前时段，并从这一刻重新起 1 秒倒计时节拍。
         * 为什么不在 refresh 里塞 offpeak 就完事：`changeAt` 是绝对时刻，
         * 本地倒计时需要"从刚拿到的这一秒"开始走，否则显示会有半拍偏差。
         */
        heartbeatRef.current?.()
      }, [promptTouched])

      /**
       * 校验整组（2.0 的 `verify_store` → 2.1 的 `wb_validate` 同一套 core）。
       *
       * 定义在视图分支**之前**：⚙ 设置（维护仓库 → 结果）与 ② 校验两处都要用它，
       * 而设置视图在流程视图之前就 return 了 —— 放在后面的区块里会落进 TDZ。
       */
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
          // 带上**现读的会话 id**：Host 靠它解析出工作区，成品文件通道才算得出来。
          // （以前这里什么都不带，Host 只能回退内存快照 —— 宿主重启后两个「查看」永远是空的。）
          const sid = sidOf()
          const parts = [`sessionId=${encodeURIComponent(sid ?? '')}`]
          // 回带 Host 上次给的工作区（不带 cwdExplicit：优先级仍是"会话优先"，换工作区点到刷新就跟过去）
          if (workspaceRef.current) parts.push(`cwd=${encodeURIComponent(workspaceRef.current)}`)
          const target = `${ROUTE}?${parts.join('&')}`
          const res = await fetch(target, { headers: { accept: 'application/json' } })
          const data = await res.json()
          setWorldbook(data?.worldbook ?? null)
          // 成品文件通道：世界书与导图的真实路径 + 存在性（面板不再自己拼）
          setProducts(data?.products ?? null)
          setHostVersion(typeof data?.version === 'string' ? data.version : null)
          /**
           * **学到工作区**（v1.6.5 补，用户实测「单条目查看没反应」的另一半根因）。
           *
           * GET 的载荷里有 `products.cwd`（Host 现算的工作区）与 `selectedCwd`。
           * 以前这里只取 products / worldbook，**不学 cwd** —— 于是靠 GET 才能看到成品的
           * 那一侧（世界书视图 / 以条目查看）拿到的是别的路径，而靠 POST 才学 cwd 的那一侧
           * （状态机）拿到的是对的。两条通道各认一个工作区，症状就是"整本有、条目空"。
           */
          const learned = data?.products?.cwd ?? data?.selectedCwd
          if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        } catch {
          setWorldbook(null)
          setProducts(null)
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        // 打开面板就先取一次成品文件通道，好让顶部两个「查看」控件知道有没有东西可看
        void loadBook()
      }, [refresh, loadBook])

      /**
       * 首屏读一次 pipeline：把「清单是否已落盘 / 时段 / 面板设置 / 已确认来源数」一次拿齐。
       *
       * 用户要求：**面板对齐到哪个工作区，就自动读那个工作区的清单**，据此决定下拉按钮能不能点 ——
       * 所以不能只靠"刚才点过生成清单"这个内存状态。
       */
      const loadPipeline = React.useCallback(async () => {
        const data = await send('pipeline')
        const p = pickPayload(data)
        if (p?.ok) {
          setState((s) => ({
            ...s,
            result: mergeResult(s.result, {
              // 这一次读盘**成功了**，所以 ok 为真 —— 否则首次加载期间
              // "面板数据还没加载到"的横幅会被这条部分结果顶出来
              ok: true,
              offpeak: p.offpeak ?? s.result?.offpeak ?? null,
              settings: p.settings ?? s.result?.settings,
              promptLibrary: p.promptLibrary ?? s.result?.promptLibrary,
              // 清单只在服务端真的读到时才同步；"这次没带"不等于"清单没了"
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

      /**
       * 世界书页按「看哪个组」取数：
       *   · 世界书 / 思维导图 / 知识图谱 → GET 快照（带 group 参数，服务端按那个组的成品目录算）
       *   · 设定条目 → list_shortdocs（带 group，服务端按该组 设定条目/<组>/ 扫）
       */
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

      /**
       * 区域2 的进度心跳（每 3 秒）。
       *
       * **它只负责"时段 + 进度"**（用户 2026-11-28 明确要求）：offpeak / headline / milestones /
       * counts / writing / reported / confirmed —— 这些是"随时在变、且只读"的信息。
       *
       * 旧实现把 `p` 里能拿到的都往 `result` 里塞（`inventory` 一律写成 null 或最新值），
       * 并且在 `result` 还是 null 时**造出一个半截 result**（没有 ok / phase）。后果：
       *   · 顶部"面板数据还没加载到"横幅被这条心跳反复制造出来；
       *   · 任何一次真实回执晚到，都会被心跳先写进去的半成品覆盖前提。
       * 现在：只在 `result` 已经存在时按**白名单**合并；否则单独存进 `live`，不碰 result。
       */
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
            // 还没有真回执：心跳不造 result（否则横幅会永远挂着"数据没加载到"）
            if (!s.result) return s
            const patch = { progress: p }
            for (const key of HEARTBEAT_KEYS) {
              if (p[key] !== undefined) patch[key] = p[key]
            }
            // 清单只在**服务端真的读到**时才同步，绝不因为"这次没带"就清空
            if (p.inventory) patch.inventory = p.inventory
            return { ...s, result: { ...s.result, ...patch } }
          })
        }
        void pull()
        /**
         * 后台标签页一律跳过（2026-11-27）。
         *
         * `progress` 每 3 秒要打一次面板通道（几个 stat + 两个 COUNT），页面看不见了
         * 还照打，等于白烧服务端与电量。恢复可见时下面那个监听器会立刻补一次。
         */
        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
        /**
         * ① **时段不靠轮询**（2026-11-28 用户提问后重构）。
         *
         * 北京时间 = 本机时钟 + 固定 +8；峰谷规则是一张固定表；节假日表在面板设置里
         * （客户端本地就有）。所以倒计时只需要一个**纯本地**的 1 秒节拍让渲染重算，
         * 一次网络请求都不发 —— 不需要"定时问宿主要现在几点"。
         *
         * ② 进度才需要问宿主，但它只随「agent 写条目 / 清单变化」而变：
         * 20 秒一次 + 动作后立刻刷 + 回到前台补一次就够。原来 3 秒一次是纯空转，
         * 而且那条心跳会把半成品写进 `result`（顶部"数据没加载到"就是它造出来的）。
         */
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
        /**
         * 对外暴露的"重置心跳"：刷新 / 检查工作区之后调用 ——
         * 取一次最新时段，并把 1 秒节拍从当前这一秒重新起算（倒计时从"现在"开始数）。
         */
        heartbeatRef.current = () => {
          void pull()
          startClock()
          setClockTick((n) => (n + 1) % 1000000)
        }
        /** 回到前台：立刻重算倒计时，并补一次进度（后台攒下的那段不该再等 20 秒） */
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

      /**
       * 「面板数据没加载到」的诊断（2026-12-01 修）。
       *
       * 以前这行是写成 `(console.warn(...), null)` **塞进渲染参数表**里的：
       *   ① 每 re-render 打一条，控制台被刷屏；
       *   ② 四个字段全是 undefined —— 它读 `result?.code`，而失败现场在 readLastFailure()（localStorage）。
       * 为排查写的日志，恰好什么线索都没有。
       *
       * 现在：挪进 effect（渲染不再有副作用），并读真正有值的来源。
       * 位置必须在四个视图分支 return 之前 —— 它们共用同一套 hook，r4-panel 对 hook 数有硬校验。
       */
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

      /**
       * 清单大页的开关提前算（2026-11-30）。
       *
       * 为什么提前：下面那段"量载入区底边"的 effect 是 hook，必须在所有视图分支 return 之前，
       * 且四个视图的 hook 数量必须一致（r4-panel 有硬校验，违反就会"切页面黑屏"）。
       */
      const sheetInventory = result.inventory
      const sheetHasPending = Boolean(sheetInventory) && !sheetInventory?.confirmedAt
      const sheetListOpen = sheetHasPending && inventoryOpen
      const sheetEntryCount = Array.isArray(sheetInventory?.entries) ? sheetInventory.entries.length : 0

      /**
       * 量「载入区底边」→ 大页从这里开始展开。
       *
       * 为什么测量而不是固定百分比：载入区高度随内容变（引导行 / 按钮文案 / 清单入口），
       * 百分比要么盖住按钮、要么留条缝。打开时把面板滚回顶部并锁住滚动，量一次即可。
       */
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
            /* 没有 DOM（单测桩）：保持 CSS 默认值 */
          }
        }
        const body = bodyScrollRef.current
        if (body) body.scrollTop = 0
        measure()
        const onResize = () => measure()
        try {
          window.addEventListener?.('resize', onResize)
        } catch {
          /* 没有 window */
        }
        return () => {
          try {
            window.removeEventListener?.('resize', onResize)
          } catch {
            /* ignore */
          }
        }
      }, [sheetListOpen, sheetEntryCount])

      /**
       * 首次安装 → 自动展开引导。
       *
       * 这里不用 effect 而用**渲染期派生**：服务端 `seen === false` + 本机没记过 + 本次还没关掉。
       * 原因：effect 要等下一轮渲染才生效，首屏会先画一遍空面板；派生式在同一轮就出结果，
       * 也不会因为 `undefined`（服务端还没回包）误弹。
       */
      const onboardSeenOnServer = result?.onboarding?.seen
      const showOnboard =
        onboardOpen || (!onboardClosed && onboardSeenOnServer === false && !readOnboardFlag())
      /**
       * 开屏：渲染期派生（与引导同一个理由 —— 首屏不要先画一遍空面板）。
       * 顺序上它盖在引导之上：先看幕，关掉幕才看到引导。
       */
      const showSplash = !splashClosed && readSplashFlag() !== SPLASH_VERSION
      const phase = state.phase
      const busy = state.busy
      /** 2.1 没有投料流水线，`inventory` / `discovery` 恒为空 —— 保留读取点只为不炸旧载荷。 */
      const discovery = result.discovery ?? {}
      const inventory = result.inventory

      const checkedIds = Object.entries(checked)
        .filter(([, v]) => v)
        .map(([k]) => k)

      /**
       * 启动指令：只有本次会话真的跑过「生成任务」才给，
       * 避免打开面板就冒出上一次执行遗留的指令。
       */
      const launchPrompt = makeLaunchPrompt(result)
      const taskMdPath = result.taskMdPath ?? null
      const hasTask = launchPrompt !== ''

      const copyLabel = (kind, text) =>
        copied === kind ? '✅ 已复制' : copied === `fail:${kind}` ? '复制失败，请手动选中' : text

      /* ------------------------- 常驻状态条 ------------------------- */

      /**
       * ⚠️ v2.1.0：`isPeak` / 常驻状态条整块移除 —— 峰谷时段在 2.1 不存在（施工 §1），
       * 留着它会在渲染期读一个已经不再声明的 `offpeak`。
       */

      /** 打开一个目录；失败就复制路径并说明原因，绝不静默。 */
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

      /**
       * 产出区：脚本刚写完文件后，**延时 3 秒**自动打开所在文件夹（用户要求）。
       *
       * 为什么是 3 秒而不是立刻：脚本是同步写盘的，但资源管理器有自己的目录缓存 ——
       * 立刻打开时常看不到刚写出的那个文件，用户会以为"根本没生成"。
       * 3 秒是"多半已经刷新出来"的经验值；
       * 这也给了用户一个**反悔窗口**：提示里写明了几秒后会发生什么。
       *
       * 定时器集中登记，卸载时统一清掉 —— 否则切走页签之后回调还会 setNotice。
       */
      const autoOpenTimers = React.useState(() => ({ current: new Set() }))[0]
      React.useEffect(() => () => {
        for (const t of autoOpenTimers.current) clearTimeout(t)
        autoOpenTimers.current.clear()
      }, [autoOpenTimers])

      const AUTO_OPEN_DELAY_MS = 3000
      const openFolderSoon = (dir, what) => {
        if (typeof dir !== 'string' || dir === '') return
        /**
         * 「自动打开文件夹」是面板设置里可关的一项（`settings.autoOpen`，默认开）。
         *
         * 以前这个键存得进、也没人读 —— 用户关掉它照样弹资源管理器。关掉时仍然把
         * "已生成"这件事说出来（用户得知道点一下去哪看），只是不替他弹窗口。
         * `effectiveSettings` 在下面才声明（同一函数作用域，事件回调里读到的是初始化后的值）。
         */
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

      /**
       * 打开一个**文件**（世界书预览.html / 世界书.html / 导图.html）。
       *
       * 降级链（任一环失败都不报错、不白屏）：
       *   1. 会话远程 `session.openWorkspacePath` 直接按关联程序打开
       *   2. 打开它所在的文件夹 + 把完整路径复制到剪贴板
       *   3. 只把路径显示出来
       */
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

      /**
       * ⚠️ `setFeature()` 已在 v1.6.10 **删除**，`setSetting()` 也已在 2.1.0 删除。
       *
       * 前者调 `set_features`，后者调 `set_settings`（纯转发 2.0 的载荷形状）——
       * 两个都**从来没有被任何控件调用过**。2.1 的写入口只有一个：`flip()` /
       * `savePanelSetting()` → 面板动作 `settings`（整包 patch），与「显示项」同一条路。
       * `set_settings` 的**服务端**兼容分支仍然保留（2.0 的面板还要认），只是客户端不再发。
       */

      /**
       * 切换「查看世界书 / 查看思维导图」（新增需求 3）。
       *
       * 两个控件**并排**在顶部栏，再点一次当前视图就回到流程。
       * 每次切换都顺手重取一次成品文件通道 —— 这样刚生成的导图立刻能看到，
       * 不必先点「刷新」（那条路走的是状态机 POST，与成品文件无关）。
       */
      /**
       * 读**磁盘上**的条目文档目录（`list_shortdocs`），再用 `buildShortdocTree()`
       * 整理成「大分类 → 子分类 → 条目」三级列表。
       *
       * 为什么必须带 `cwd`：`list_shortdocs` 是面板直接 `callAction` 的（不走 `run()`），
       * 不带 `cwd` 时 Host 只能猜工作区（先 sessionId，猜不到退到 `lastBuiltWorkspace()`），
       * 猜错就表现为**静默无反应** —— v1.6.5 的「单条目查看点了没反应」就是这么来的。
       */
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
        /**
         * 树的**分组排序由服务端算好**（`r.tree`，来自 `buildShortdocTree()`）。
         * 面板不复制那套逻辑：它是浏览器半包，import 不了 `src/`，
         * 复制一份就等于让两份实现慢慢漂 —— 而那份逻辑在 `test/shortdocs-tree.mjs` 里被逐条钉着。
         *
         * ⚠️ **后端过期要明说，不能静默画空目录**。
         *
         * 实测踩到：宿主 15:46 启动、`ops.mjs` 16:05 才改成返回 `tree`。
         * Node 不热重载后端模块，于是 `items` 有 27 条、`tree` 是 `undefined` ——
         * 面板老老实实画了个空目录，用户看到的是"打开目录没反应"，
         * 完全看不出是**版本不匹配**。这类静默失败必须自曝。
         */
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
        // hostVersion 进依赖：上面那条"后端过期"的提示要把版本号念出来，
        // 否则闭包里永远是初始的 null，只说得出「未知」。
      }, [hostVersion])

      /** 读**一个**条目文档的原文（`read_shortdoc`）。 */
      const openDoc = React.useCallback(async (fileName) => {
        if (!fileName) return
        setDocsBusy(true)
        const res = await send('read', { fileName })
        setDocsBusy(false)
        if (res.ok === false) {
          setDocFile(null)
          // 错误可能在两层：路由外壳的 `error`，或它包在 `result.error` 里 —— 都看
          setDocsErr(res.error ?? res.result?.error ?? '读取失败')
          return null
        }
        setDocFile(res.result ?? null)
        setDocsErr(null)
        return res.result ?? null
      }, [])

      /** 目录树里的第一篇（进入设定集时自动打开它）。 */
      /**
       * W-08：拉这条条目的修订清单（`revisions` 面板动作，只读）。
       *
       * 面板通道里 `fileName` 就是 sid（与 read_shortdoc 同一套约定），
       * 所以直接把正在看的这篇的文件名传过去，服务端翻成 sid 查台账。
       */
      const openRevisions = async (fileName) => {
        if (!fileName) return
        if (revs && revs.fileName === fileName) {
          setRevs(null) // 再点一次收起
          return
        }
        const res = await send('revisions', { fileName })
        if (res?.ok === false) {
          setNotice(`读修订失败：${res.error ?? res.result?.error ?? '未知原因'}`)
          return
        }
        const payload = res?.data ?? res?.result ?? null
        setRevs({ fileName, total: payload?.total ?? 0, list: payload?.revisions ?? [] })
      }
      const firstDocOf = (tree) => tree?.categories?.[0]?.sections?.[0]?.entries?.[0]?.fileName ?? null

      /**
       * 进入「设定集」（单文档视图）。
       *
       * 用户给的语义：**「查看设定集」默认打开条目文档里第一个文件**。
       * 所以这里不是"空着等用户选"，而是立刻把第一篇读出来 ——
       * 否则点进来是一片空白，用户还得自己找入口。
       */
      const enterDocView = async () => {
        setFileMode(true)
        const tree = docsTree ?? (await loadDocs())
        if (!docFile) {
          const first = firstDocOf(tree)
          if (first) void openDoc(first)
        }
      }

      /** 回「世界书」全本。 */
      const exitDocView = () => setFileMode(false)

      /**
       * 「刷新世界书」= **按本地条目文档重新生成** + 重读。
       *
       * 用户给的定义就是这个（"根据本地文件重新生成"），不是单纯重读：
       * agent 改完 txt 之后，成品 `世界书.html/json` 还是旧的，光重读等于看旧书。
       * 所以直接调 2.1 的 `export`（kind=book，走 wb_export_book，零 token、确定性），再重读成品与清单。
       * 2026-12-03 修：以前发的是 2.0 的 `merge_docs`/`export_docs`，服务端动作表里根本没有这两个名字，
       * 点下去只会得到一条"未知的面板动作"。
       *
       * 注意：这条链**会写文件**（成品库/世界书.html 等），因此按钮 title 里写明，
       * 不能藏在一个看起来只读的"刷新"后面还不说明。
       */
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

      /**
       * 回首页（2026-12-03 用户要求）：点顶部「世界书助手」标题 = 回默认流程页。
       * 这是"点产品 logo 回首页"的通行习惯 —— 标题本来就该是回家的入口。
       * 顺手退出单文件视图、收起待确认清单大页，否则"回首页"只换了视图、浮层还盖着。
       */
      const goHome = () => {
        setView('flow')
        setFileMode(false)
        setInventoryOpen(false)
      }

      /**
       * 第二个页面（「设定集」/「世界书」）的**顶部卡片**（用户指定的次序）：
       *
       *   第一行：`返回世界书` · `刷新世界书` —— **左右对齐、各占一半填满整行**
       *   第二行：`打开目录` —— **横跨一整行的常驻下拉控件**
       *
       * 两个页签共用这一行，只是左边的按钮随页面变文案：
       * 在设定集里是「返回世界书」，在世界书里是「查看设定集」。
       * 这样用户不用记"怎么进来的/怎么出去"，两个方向都在同一个位置。
       */
      const viewBar = h(
        'div',
        { className: 'wb-bar2 wb-bar2Fill' },
        h(
          'button',
          {
            className: `wb-btn${fileMode ? '' : ' primary'}`,
            style: { flex: 1 },
            disabled: busy !== null || docsBusy,
            title: fileMode ? '回到世界书页面，看全本' : '默认打开条目文档里的第一个文件',
            onClick: () => (fileMode ? exitDocView() : void enterDocView()),
          },
          fileMode ? '返回世界书' : '查看设定集',
        ),
        h(
          'button',
          {
            className: 'wb-btn',
            style: { flex: 1 },
            disabled: busy !== null || docsBusy,
            title: '按本地条目文档重新生成成品，再重读（会写 成品库/世界书.html 等文件）',
            onClick: () => void refreshWorldbook(),
          },
          /**
           * 文案**固定**为「刷新世界书」，忙碌时只置灰。
           * 之前忙碌时改成「处理中…」，按钮宽度会跳、测试也跟着脆（同一位置两种文案）。
           */
          '刷新世界书',
        ),
      )

      /**
       * 第二行：**常驻**的目录下拉。
       *
       * 为什么改成原生 select 而不是自绘列表：
       *   · 它要**横跨一整行**且永远在位，自绘列表会吃掉正文高度（上一版就是这样，
       *     目录和正文挤在一起分不清）；
       *   · 原生 select 自带键盘操作、超长列表滚动、移动端行为 —— 这些自绘都要重做。
       * `optgroup` 正好对上「大分类」，option 文本里带子分类前缀，层级一目了然。
       *
       * 选中的值就是文件名 —— 选中即 `openDoc()`，跳到那篇条目文档。
       */
      /**
       * 第二行：**常驻**的目录下拉。
       *
       * 2026-11-26：从原生 `select` 换成统一的 `WbDropdown`（与折叠块/设置卡片同一套
       * 触发头与面板）。分组仍按「大分类」分段，条目文本里带子分类前缀，层级一眼可见。
       * 选中的值就是文件名 —— 选中即 `openDoc()`，跳到那篇条目文档。
       */
      const docSelect = h(
        'div',
        { className: 'wb-bar2 wb-bar2Fill' },
        h(WbDropdown, {
          value: docFile?.fileName ?? '',
          wide: true,
          placeholder: '打开目录',
          title: docsTree?.docsDir ? `设定条目目录：${docsTree.docsDir}` : '设定条目目录',
          groups: (docsTree?.categories ?? []).map((cat) => ({
            label: `${cat.categoryName}（${cat.count}）`,
            items: cat.sections.flatMap((sec) =>
              sec.entries.map((it) => ({
                value: it.fileName,
                label: `${sec.sectionName ? `${sec.sectionName}｜` : ''}${it.ok === false ? `⚠ ${it.fileName}` : it.entryName}`,
              })),
            ),
          })),
          onPick: (fn) => {
            if (!fn) return
            /**
             * 选条目 = **直接进设定集看它**。
             *
             * 下拉现在在两页都常驻，所以用户可能在「世界书」页选它 ——
             * 那时候光 openDoc 不会切换视图，正文区还是整本，看起来"点了没反应"。
             * 先把 fileMode 打开，再读文件。
             */
            setFileMode(true)
            void openDoc(fn)
          },
        }),
      )

      const header = h(
        'div',
        { className: 'wb-bar' },
        // 左对齐：标题。右对齐：版本 · 刷新 · 世界书 · 设置（按用户给的顺序）。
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
        /**
         * 版本 + 构建号**合成一处**（2026-12-03 用户裁决：两处只留一个）。
         * 面板是宿主发来的静态文件，浏览器缓存会让旧 client 继续跑 —— 这里号不对就是缓存（硬刷新即可）。
         * 双击仍然重看开屏（只改本机标记）。
         */
        h('span', {
          className: 'wb-meta',
          title: '插件版本 · 客户端构建号；硬刷新后应变为最新。双击重看开屏',
          style: { opacity: '0.6', fontSize: '10px' },
          onDoubleClick: () => {
            try {
              window.localStorage?.removeItem?.(SPLASH_KEY)
            } catch {
              /* 存不进去也不影响重看 */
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
        h('button', { className: 'wb-btn', disabled: busy !== null, title: '重查工作区状态与成品（工作区变了点这个）', onClick: () => void refresh() }, tr('刷新', 'Refresh')),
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

      /**
       * 顶部**不再有状态条**。
       *
       * 它原来显示「阶段徽章 + 时段 + 倒计时 + 输入 token + 预计费用」，
       * 而这几项在执行概览里**逐条都有**（而且概览是恒定展示的）——
       * 同一屏里说两遍，用户一眼看到的是重复信息。阶段本身在 ⚙ 设置的「阶段记录」里可查。
       */

      // ── 派生路径：**只信 Host 的 status**（一份真相）──
      // 以前这里是「拿不到 status 字段就用 studioDir 自己拼」的兜底 ——
      // 客户端自己也知道目录树长什么样，等于把 layoutPaths() 抄了第二份。
      // 两份真相互相漂移时，客户端会拼出一个**根本不存在的路径**，
      // 用户点「打开」什么也不会发生（这正是「没有指向」的字面含义）。
      // 现在路径只从 status 取；拿不到就是 null，按钮禁用并写明原因。
      //
      // 这段**提到视图分支之前**：设置视图（顶部栏「设置」）也要用这些路径，
      // 而它和流程视图一样在分支之外提前 return。
      const repoDir = result.repo ?? discovery.corpusDir ?? null
      const studioDir = result.studio ?? null
      const docsDir = result.docsDir ?? null
      const tempDocsDir = result.tempDocsDir ?? null
      const outDir = result.resultsDir ?? null
      const previewPath = result.previewPath ?? null
      const bookHtmlPath = result.resultsBookHtml ?? null
      const mindmapPath = result.resultsMindmap ?? null
      const docsCount = result.docs?.count ?? 0
      /**
       * 最近一次校验报告（2.1 新增：⚙ 设置 → 普通 → 结果，与 ② 校验 共用一份）。
       *
       * 定义在视图分支**之前**：两个视图都要读它，放在任一个分支里就会在另一个分支里 ReferenceError。
       */
      const validationText = typeof result.validationText === 'string' ? result.validationText : null
      const outputs = result.outputs ?? {}
      const bookReady = outputs.preview === true || outputs.book === true
      /**
       * 导出快照与 AI文库的落点（v1.4）。
       * 路径**全部由 Host 现算**，客户端绝不自己拼 —— 拼出来的路径会指向不存在的地方。
       */
      /** 低版本工作区检测结果（Host 启动时扫一次）—— 有旧结构就出红警示 */
      const legacy = products?.legacyLayout ?? null
      const docsSnapDir = products?.docsSnapshotDir ?? null
      const aiLibDir = products?.library?.dir ?? null
      const aiLibDone = products?.library?.done === true
      const aiLibEntries = products?.library?.entries ?? 0
      /**
       * 高级功能开关（v1.4 默认全关）。
       *
       * ⚠️ `const features = result.features ?? {}` 连同它的两个读取点（`aiLibraryOn` /
       * `forceTwoPhaseOn`）一起删掉（2026-11-27）：2.1 里这两个键既不在
       * `DEFAULT_PANEL_SETTINGS` 也不在服务端白名单里，读到的永远是 undefined。
       * 现在的开关判断一律走 `panelSettings.<键>`（服务端默认 ∪ 本地偏好），见下面的
       * 「高级功能」「基础设置」两张卡，以及 `result.features?.mindmap` 这类现算点。
       */

      /**
       * 工作区设置（v1.5）：面板**每一个设置项**都是它的一个键。
       *
       * 为什么不再用各自的 useState：v1.4 的「显示项」是纯 React state ——
       * 改完一刷新就回去了，用户以为存上了。**能改的东西必须真的存下来。**
       */
      const settings = result.settings ?? {}

      /**
       * **生效中的设置** = 服务端给的默认值 ∪ 浏览器里存的偏好（v1.5 起就是这条口径）。
       *
       * 为什么收成一个常量：判断"要不要自动打开文件夹"发生在设置页之外
       * （`openFolderSoon()`），两边各拼一份迟早会漂；设置页也直接用它。
       */
      const effectiveSettings = { ...settings, ...localSettings }

      // ⚠️ `showSize` / `showTokens` / `aiLibrary` / `forceTwoPhase` 四个键在 2.1 **不存在**。
      //
      // 2.0 的 client.js 在这里读它们，但 `DEFAULT_PANEL_SETTINGS`（以及服务端
      // `savePanelSettings()` 的白名单）里没有这四个键：读永远拿到 `undefined`、
      // 写永远进 `rejected`，面板上也没有对应控件 —— 纯死分支。
      // 删掉读点，而不是往默认表里加键：2.0 兼容层必须如实把它们判成 rejected
      // （见 test/r4-panel-legacy.mjs），加了键反而会把"2.0 的键在 2.1 不存在"这件事说反。
      /** status 没给路径 = 状态未就绪：一律禁用 + 说明，**绝不自己拼一个出来**。 */
      const NEED_STATUS = '状态未就绪，先点「刷新」重查一次 status'

      /** ① 载入区的前提 */
      const hasInventory = Array.isArray(inventory?.entries) && inventory.entries.length > 0

      /**
       * 清单里每条的「已有 / 新增」来自 Host 的 historyKeys（走 history.keyOf 的同一口径），
       * 直接标在清单行上 —— 比另开一个「条目明细」块好用：选的时候就能看清哪些是老朋友。
       */
      const seenMap = new Map((result.historyKeys ?? []).map((x) => [x.id, x.seenBefore === true]))

      /**
       * ⚠️ v2.1.0：`estItems` / `estCounts` / `autoEstimatedRef` 整块移除。
       *
       * 它们是「执行概览」的汇总口径与"已确认却没估算就自动补一次估算"的补丁。
       * 2.1 没有估算（`estimate` 动作已退役），也没有"已确认来源"这个阶段 ——
       * 这两段留着只会每次渲染都去调一个注定被拒的动作。
       */

      /**
       * 一进「世界书」页就把条目文档清单读出来 —— 因为**目录下拉现在常驻在顶部卡片里**，
       * 不管用户点没点「查看设定集」，它都得有选项可列。
       *
       * 用 ref 去重：读失败时 `docsTree` 仍是 null，没有这个闸就会每帧重试、打死宿主。
       */
      const docsTriedRef = React.useState(() => ({ current: false }))[0]
      React.useEffect(() => {
        if (view !== 'book' || docsTriedRef.current) return
        docsTriedRef.current = true
        void loadDocs()
      }, [view, loadDocs])

      /* ------------------------- 世界书视图 ------------------------- */
      /**
       * v1.1「查看条目」：**单实体 ↔ 整本世界书**（用户要的阅读形态）。
       *
       * **全程只读** —— 没有输入框、没有保存按钮。用户想改就跟 agent 说；
       * 那一侧走的是带 `reason` 的写动作，改动才会进台账。
       * 读的是 `大肥鱼工作室/创作台/设定条目/` 下的 txt（权威源）；没有索引库也照读不误。
       */
      /* ── 只看单文件：读**磁盘上**的 txt 原文（用户指定）──
       *
       * 为什么不用原来的「以条目查看」：那个读的是索引库（`设定条目.db`），
       * 而 404 工作区实测是**有库但空库**（`nodes` 0 行）—— 面板在那儿什么都读不到。
       * 用户要读、要改的是他手边那几个 `.txt`，所以这条路**直接读磁盘**。
       *
       * 面板仍然只读：没有输入框、没有保存。要改就跟 agent 说，
       * 那一侧走带 `reason` 的写动作，改动才会进台账。
       */
      /* ------------------- 世界书页（四个格，每格自带「选哪个组」 ------------------- */
      /**
       * 用户 2026-11-25 第 5 条（重做）：顶部只剩「刷新 / 世界书 / 设置」。
       * 「世界书」页里有四个格，**每格自带一个选择器**：
       *   世界书   → 选择世界书（按组，选哪个组就看那个组的成品）
       *   设定条目 → 选择世界书（映射到该组的 设定条目/<组>/）+ 目录（旧的目录下拉）
       *   思维导图 → 选择思维导图（按组）
       *   知识图谱 → 选择知识图谱（按组）
       * 选择器只影响"看哪一份"，不改当前组、不影响写入落点。
       */
      if (view === 'book') {
        /** 高级功能开关（决定导图/图谱格能不能点） */
        const mindmapOn = result.features?.mindmap === true
        const graphOn = result.features?.graph === true
        const gp = Array.isArray(result.groupProducts) ? result.groupProducts : []
        const viewGid = wbGid ?? (result.group?.gid ?? null) ?? gp[0]?.gid ?? '00'
        const viewGroup = gp.find((g) => g.gid === viewGid) ?? null
        const groupSelect = (value, onChange, suffix = '') =>
          h(WbDropdown, {
            // 与折叠块/设置卡片同一个触发头（2026-11-26：所有"点开看更多"只用这一套）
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

        /**
         * 页内搜索：只在**当前激活的这一格**里找（`[data-wb-pane]`），命中处高亮 + 滚到中间。
         * 输入即搜索；回车在命中之间循环。清空时把高亮全部撤掉。
         */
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

        /** 每个格子的第一行：左 75% 搜索框 + 右 25% 组下拉（用户 2026-11-27 指定） */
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
          // 统一布局：搜索 75% + 组下拉 25%（「打开 HTML」控件已按用户要求移除）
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
          // 统一布局第一行：搜索 75% + 组下拉 25%（「打开文件夹」控件已移除）
          searchRow('bar1', '设定条目'),
          // 「目录」= 旧页面里那个横跨整行的条目下拉（2026-11-26：统一为 WbDropdown）
          // 设定条目有自己的目录，所以这一行**独占整行**（用户 2026-11-27 指定）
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
          /**
           * 「刷新目录」「修订时间线」两个按钮已按用户要求删除（2026-11-27）：
           * 目录只在这一格里读，选中文件时会自动重读；修订时间线属于 wb_lineage 的活，
           * 面板不再复刻一份。只剩一个"多少篇"的口径提示。
           */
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
                  // 页内搜索逐个块命中（每块单独可高亮/可滚动）
                  h('div', { key: `b${i}`, 'data-wb-key': true }, renderDocBlock(b, `b${i}`)),
                ),

              ),
        )

        const mapPane = h(
          'div',
          { 'data-wb-pane': true },
          // 统一布局：搜索 75% + 组下拉 25%（「打开 HTML」已移除）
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
          // 统一布局：搜索 75% + 组下拉 25%（「打开 HTML」已移除）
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
        /**
         * ⚙ 设置（2026-11-28 定版）：**四张卡** —— 提示词 / 基础设置 / 高级设置 / 面板设置。
         *
         * 用户这一轮把整页重排了，并且指定了控件语言：
         *   · 卡片填充底色 + 高可读正文；
         *   · 所有勾选项用**指示灯 + 轨道滑块**（开=灯亮/滑块右/主色，关=灯灭/滑块左/灰），
         *     危险项（放开限制）开启时灯与轨道变红，且必须二次确认；
         *   · 只有「开启引用」这种**真有子项**的才用折叠展开（可下拉展开双设置）；
         *   · 面板设置独立成卡：「高峰期警告 / 工作日志 / 版本迁移（一键升级）」；
         *   · 能力开关独立成卡：6 项，写工作区 features.json（不是 panel-settings.json）。
         */
        const sectionHead = (key, text) => h('div', { className: 'wb-ddGroupLabel', key, style: { marginTop: '10px', marginBottom: '2px' } }, text)

        /**
         * 生效中的设置（= 服务端默认值 ∪ 浏览器偏好，`effectiveSettings` 在上面统一算过）。
         * 这样即使服务端那份因为路径/权限没写成，界面上的开关也永远是"你点过的样子"。
         */
        const panelSettings = effectiveSettings
        const savePanelSetting = async (patch, revert = null, options = {}) => {
          const data = await send('settings', { patch })
          const p = pickPayload(data) ?? data ?? {}
          if (data?.ok === false || p?.ok === false) {
            // 把 hint 一起显示：只给"定位不到工作区"一句，用户不知道该做什么
            const why = p.message ?? p.error ?? '未知原因'
            const hint = p.hint ?? data?.hint ?? ''
            // 乐观更新必须回滚：否则界面上是"已打开"，盘上其实没存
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
          // quiet = 面板设置（本地已保存，不需要"已保存/无变化"这种噪音）
          setSyncInfo({ ok: true, at: new Date().toISOString(), changed: p.changed ?? [], file: p.file ?? null })
          if (!options.quiet) setNotice(`已保存：${(p.changed ?? []).join('、') || '无变化'}`)
        }

        /**
         * 翻转一个开关（2026-11-26 修「点了没反应」）：
         *   1) **先**把界面改掉 → 用户立刻看到滑块动；
         *   2) 再落盘；失败/被拒就翻回去并提示（不然是"假状态"）。
         */
        const flip = (field, next) => {
          // ① 先落本地（立即生效、刷新也在）—— 这是权威
          patchLocalSettings({ [field]: next })
          // ② 再尽力同步给服务端（任务书要用；失败不回滚，本地已经记住了）
          void savePanelSetting({ [field]: next }, null, { quiet: true })
        }
        /** 兼容旧写法：存一个布尔开关 */
        const setBool = (key, value) => flip(key, value)

        /**
         * 面板设置 →「版本迁移」。
         *
         * 面板**不自己重写迁移流程**：调用的是 `scripts/migrate-2.1.0.mjs` 导出的同一个
         * `migrate()`（旁路库 → 影子校验 → 切换 → 失败回滚都在里面）。这里只负责把日志带回来。
         */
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

        /**
         * 一个指示灯开关行。
         * `reverse` 用于默认值为 true 的项（关掉才是 false，例如 warnings/logs）。
         * `confirm` 给出时，**打开**要先过二次确认（危险项）。
         */
        const boolRow = ({ field, label, desc, reverse = false, danger = false, confirm = null }) =>
          h(LedSwitch, {
            key: field,
            label,
            desc,
            danger,
            checked: reverse ? panelSettings[field] !== false : panelSettings[field] === true,
            onChange: (next) => {
              if (confirm && next) {
                // 危险项：先问，再改（不先翻开关，避免"看起来已打开"）
                setAsk({ title: confirm.title, body: confirm.body, onOk: () => setBool(field, true) })
                return
              }
              setBool(field, next)
            },
          })

      /* ══ 一、提示词（布局按用户 2026-11-26 定版：输入框 → 注入片段 → 三个按钮） ══ */
      const promptLib = result.promptLibrary ?? { defaultPrompt: '', tags: [] }
      const promptTags = Array.isArray(panelSettings.promptTags) ? panelSettings.promptTags : []
      /** 提示词库：多份保存（收在下方折叠区里，不打扰主布局） */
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

      /**
       * 点注入片段时，把它的**正文**同步进提示词模板（2026-12-01 用户要求：
       * 「快速注入新提示词时，可以在提示词模板看到对应的提示词」）。
       *
       * 为什么可以放心写进用户提示词：src/panel-settings.mjs 的 composePrompt() 会跳过
       * 「用户文本里已经出现过」的片段（`filter((text) => !user.includes(text))`），
       * 所以任务书里不会重复；写进模板只是把「最终到底会注入什么」提前摊开给人看。
       * 关掉时把那一句摘掉 —— 摘的是**整句固定文案**，不做模糊匹配。
       */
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
        // ① 提示词输入框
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
        // ② 注入片段：注入A / 注入B / 注入C / 注入D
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
                  /**
                   * 模板里立刻能看到这一句（2026-12-01）：
                   * 以**当前显示的内容**为基准拼接 —— 输入框为空时显示的是默认提示词，
                   * 从默认提示词接下去才不会让人以为「我刚写的被吃了」。
                   */
                  const shown = editorText || promptLib.defaultPrompt || ''
                  const nextText = applyTagToPrompt(shown, tag.text, on)
                  setPromptTouched(true)
                  setPrompt(nextText)
                  setState((s) => ({
                    ...s,
                    result: { ...s.result, settings: { ...(s.result?.settings ?? {}), prompt: nextText, promptTags: nextTags } },
                  }))
                  // 本地先落（刷新也在），再尽力同步服务端（任务书要用）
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
        // ③ 保存 / 恢复 / 清空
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
        /**
         * 提示词库（多份）：默认收起，主布局不受影响。
         * 打开后：下拉选一份 → 正文立即换成那份；另存为一份新的 / 删除当前这份。
         */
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
          ['索引与台账（创作台/设定条目.db）', products?.storePath ?? null],
          ['草稿', tempDocsDir],
          ['导出文件（成品库/导出文件）', products?.exportDir ?? null],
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
              ['当前读取', '设定条目/*.txt（权威源）'],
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

        /**
         * 设置页（2026-11-28 定版）：**四张卡** —— 提示词 / 基础设置 / 高级设置 / 面板设置。
         *
         *   基础设置 = 这本文书怎么长（4 项）+ **面板行为**（3 项，2026-11-26 从独立卡并入）
         *   高级设置 = 知识图谱 / 设定演变 / 精确性校验（**默认关**）
         *   能力开关 = 工作区级 6 项（read/search/write/delete/append/export）
         *
         * 两套开关各存一处，别混：
         *   面板设置（基础/高级/面板设置）→ 插件目录下的 panel-settings.json（`src/panel/settings.mjs`，2026-11-26 起不再存工作区）
         *   能力开关                        → 创作台/工作日志/features.json（`src/core/features.mjs`，agent 也受它约束）
         */
        /**
         * 基础设置（用户 2026-11-25 第 2 条）= 这本文书**怎么长**的四件事。
         * 不暴露 wb_* 能力名：用户选的是"要不要引用原文/要不要 AI 补充/先拆还是直接写/要不要导图"，
         * 其中「思维导图」同时会开 features.mindmap（否则 agent 那边工具是关的）。
         */
        // 官方答疑对话（面板设置卡里的入口）
        const QA_CHAT_URL = 'https://chat.deepseek.com/share/z1zvy4t5sswwuy27nm'

        /**
         * 基础设置（2026-11-26 用户定版）：
         *   1 开启引用 —— **可下拉展开双设置**，两个子项可单独开关
         *   2 思维导图
         *   3 链接拆解（关=只本地保存）
         *   4 拆解生成（关=工作流 A 直接成文；开=工作流 B 先拆碎再聚合）
         */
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

        /**
         * 高级设置（2026-11-26 用户定版）：知识图谱 / 设定演变 / 设定校验 / 放开限制（危险，二次确认）。
         */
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

        /**
         * 能力开关（工作区级）：读写都走 Host 的 `features` 动作 —— 写
         * `<工作区>/工作日志/features.json`，**不写 panel-settings.json**（那份是 profile 级，会串工作区）。
         * 当前值从 status/pipeline 回执的 `result.features` 读；agent 那边受同一份约束。
         */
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
          // 先翻界面（开关立刻动），回执再把服务端真值盖回来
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
            '写进**当前工作区**的 创作台/工作日志/features.json（agent 也受同一份约束），不跟浏览器或 panel-settings.json 走，换工作区互不影响。改动即时写盘；点右上角「刷新」可重读当前值。',
          ),
        )

        /**
         * 面板设置（2026-11-26 用户定版）：高峰期警告 / 工作日志 / 版本迁移。
         * 这三项只管面板自己，不影响 agent 写书。
         */
        /** 诊断信息（二级子页，默认折叠）：构建号 / 本地设置条数 / 一次自检。 */
        const diagSection = h(
              Fold,
              { key: 'diag', style: { marginTop: '2px' }, summary: '诊断信息' },
              h(
                'p',
                { className: 'wb-hint', style: { margin: '6px 0 0' } },
                `build ${CLIENT_BUILD}　·　本地面板设置：已存 ${Object.keys(localSettings).length} 项（浏览器，立即生效、刷新也在）` +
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
                        // 快照形状（带 route）也算：它现在也带 phase/ready，自检要看真值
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
              /**
               * 上次失败现场（落 localStorage，刷新后仍在）。
               * 拿不到数据时这是**唯一**能带走的信息：哪次动作、试了哪几个 URL、HTTP 几、错误原文。
               */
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
          boolRow({ field: 'logs', label: '工作日志', desc: '生成工作日志文件，便于追踪报错与工具操作（创作台/工作日志/）。', reverse: true }),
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
          // 三个二级子页（默认折叠）：能力开关 / 维护仓库 / 诊断信息
          featureSection,
          maintenanceSection,
          diagSection,
        )

        // 顺序（2026-11-28 用户定版）：提示词 → 基础设置 → 高级设置 → 面板设置
        // 「能力开关 / 维护仓库 / 诊断信息」收进面板设置做二级子页（默认折叠）
        const settingsCards = [promptCard, basicCard, advancedCard, panelCard]
        const cards = h('div', { className: 'wb-cards' }, settingsCards)

        /** 危险项二次确认（用户要求：勾选「放开限制」时弹窗警告） */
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
            /**
             * 数据没加载到时的明确横幅（2026-11-26）。
             * 以前这种情况页面照样画出来：开关全是关的、注入片段一个没有、预览是空的，
             * 用户只会觉得"设置页坏了"。现在直接说清楚"改动不会生效、先刷新"。
             */
            !result?.ok && result?.phase === undefined
              ? h(
                  'div',
                  { className: 'wb-warn', key: 'stale' },
                  // 诊断已经挪到 effect 里（见上面的 dataMissing）：渲染参数里不再有副作用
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

      /* ------------------------- 流程视图 ------------------------- */
      // 运行期错误与工作区来源告警不再散落在页面顶部 —— 统一收进「执行概览」的警告区
      const zones = []

      /**
       * 「检查工作区」= 一次把工作区**归位**：建齐目录与模板文件，
       * 并把旧名改名迁移（`资料/`→`大肥鱼仓库/`、`链接.txt`→`链接清单.txt`）。
       * 幂等，不删任何用户文件 —— 所以点几次都安全。
       */
      const checkAndCreate = async () => {
        let data = await run('status', { init: true })
        let r = pickPayload(data) ?? {}
        if (data?.ok === false || r?.ok === false) {
          const why = r.message ?? r.error ?? data?.message ?? '未知原因'
          const hint = r.hint ?? data?.hint ?? ''
          setNotice(`检查工作区失败：${why}${hint ? ` —— ${hint}` : ''}`)
          return
        }
        // `ready` 现在是**真判据**（盘上目录骨架齐不齐），不再是兼容层里的硬编码 true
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
        // 把**真实判据**说清楚：目录齐不齐、缺什么、对齐的是哪个目录
        if (layout && layout.ready !== true) {
          setNotice(`工作区没建齐：还缺 ${layout.missingLabels?.join('、') ?? '若干目录'} —— ${dir}`)
          return
        }
        setNotice(
          `工作区已就绪：${layout?.total ?? 9} 项目录齐备${created ? `（本次新建 ${created} 项）` : ''}` +
            ` · ${dir}` +
            `${r.workspaceSource ? `（来源 ${r.workspaceSource}）` : ''}`,
        )
        // 用户指令执行完 = 重新对齐一次时间轴：取最新时段 + 重置 1 秒倒计时（2026-11-28 要求）
        heartbeatRef.current?.()
      }

      /**
       * ① 载入区（v1.3 重排，按用户给的动线）。
       *
       * 工作流**两步一行**，走过的步骤标蓝 —— 窄栏里用户最需要知道的就是「我走到哪了」。
       * 三个控件：`检查工作区` 跑完**原地变成 `打开仓库`**（一个按钮承担两种状态，
       * 省一格宽度）；清单直接挂在 `生成清单` 下面，不另开一栏。
       *
       * 「还没检查工作区…」那句提示已按用户要求删掉 —— 工作流本身已经把顺序说清了。
       */
      /**
       * 「工作区就绪」= 阶段已走出 idle，**或者**回执明确说目录骨架齐了。
       *
       * 为什么加后半个判据（2026-11-28 用户纠正）：点了「检查工作区」之后，
       * 服务端已经回了 `ready:true` + `layout.ready:true`，但只要 `phase` 因任何原因
       * 没带出来，按钮就卡在「检查工作区」——用户眼里就是"明明说有工作区，控件不动"。
       * 目录齐备本身就是"可以导入"的充分条件，不该被 phase 一个字段否掉。
       */
      const workspaceReadyFlag = result?.ready === true || result?.layout?.ready === true
      const wsReady = phase !== 'idle' || workspaceReadyFlag
      const listReady = hasInventory
      const confirmedReady = phase === 'confirmed' || phase === 'task_ready'
      const planReady = Boolean(result.decision)
      const flowStep = (label, done, key) => [
        key ? h('span', { className: 'wb-arrow', key: `a-${key}` }, '→') : null,
        h('span', { className: `wb-step${done ? ' done' : ''}`, key }, label),
      ]
      const emptyStep = (label, key) => h('span', { className: 'wb-step', key }, label)

      /**
       * ① 载入（用户 2026-11-25 修正版）：
       *
       *   一行引导：① 检查工作区 → ② 智能导入 → ③ 生成清单 → ④ 提交确认（当前走到哪步高亮）
       *   一行控件：`[检查工作区 → 智能导入]  [生成清单]`
       *
       * · 检查完工作区后，第一个控件**变成「智能导入」**（点它打开悬浮弹窗）；
       * · 「生成清单」右边的**下拉按钮**展开/折叠整个清单：
       *     - 没有待确认的清单 → 置灰（没东西可展开）
       *     - 展开时主按钮＝「提交确认」，折叠时＝「生成清单」
       * · 清单**落盘在工作区里**（创作台/工作日志/清单.json），面板对齐到那个工作区就自动读它
       *   （`pipeline` 动作每 3 秒回一次 status），所以切工作区/重开面板都不需要重新扫一遍才知道能不能展开。
       */
      const groupList = Array.isArray(result.groups) ? result.groups : []
      const currentGid = result.group?.gid ?? null
      // `inventory` 在上面「结果派生」那一段已经声明过（= result.inventory），这里复用
      const invGroups = Array.isArray(inventory?.groups) ? inventory.groups : []
      const invEntries = invGroups.flatMap((group) => group.entries ?? [])

      /**
       * 拖拽时的分组布局（2026-11-30，两次迭代定稿）。
       *
       * 第一版只是"把展开的组排到末尾"、第二版是"sticky 贴底"——两次都实测不够：
       * 两个组同时展开时，先展开的仍会被挤出视野。
       * 最终改成**面板内浮动大页**：点开清单铺满 .wb-body，上半是展开的组（可互拖），
       * 下半 `.wb-sheetDock` 是其余分组的胶囊（点一下展开、本身也是拖放目标）。
       */
      /** 未展开的组：留在滚动区，按 gid 原序。 */
      const collapsedInvGroups = invGroups.filter((group) => !openGids.includes(group.gid))
      /** 展开的组：按展开顺序，最后展开的在最下面。 */
      const expandedInvGroups = openGids.map((gid) => invGroups.find((group) => group.gid === gid)).filter(Boolean)
      /**
       * 渲染一个组块。
       *
       * 只渲染"已展开"的组（主区 `.wb-sheetMain`）；未展开的组以胶囊形式停在下半的
       * `.wb-sheetDock` —— 点胶囊即展开到上面，胶囊本身也是拖放目标。
       */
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
            /** 滚动定位用（展开后滚进视野） */
            id: `wb-inv-${group.gid}`,
            /** 受控展开：展开的组会被挪进底部悬浮区 */
            open: openGids.includes(group.gid),
            onToggle: (ev) => {
              if (ev.target !== ev.currentTarget) return
              const gid = group.gid
              const nextOpen = Boolean(ev.target.open)
              setOpenGids((list) =>
                nextOpen ? [...list.filter((item) => item !== gid), gid] : list.filter((item) => item !== gid),
              )
            },
            /**
             * 拖拽改归类：把一条来源拖到别的组上 = 改它的 gid。
             * 事件挂在 details 上，组块收起时也能接住（summary 在 details 里）。
             */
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
            /** 组全选：只影响可勾选的；放在组体第一行（摘要行点一下会折叠组） */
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

      /**
       * W-09：勾选变更 → 立刻落到 `工作日志/清单勾选.json`（面板动作 `check`）。
       *
       * 服务端键必须与 `checkedKeyOf()` 一致：文件用**相对路径**（换绝对路径就随工作区漂移了），
       * 链接用 URL。只传勾上的那些键（服务端按"存在的为 true"重建快照）。
       */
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
      /** 盘上有"还没确认"的清单，才允许展开（确认过的清单留着做审计，但不再待确认） */
      const hasPendingInventory = Boolean(inventory) && !inventory?.confirmedAt
      const listOpen = sheetListOpen


      /**
       * 清单内重组：建组 / 把条目拖进某个组。
       *
       * 只改工作日志里的三份文件（`清单.json` / `来源清单.json` / `来源分组.json`），
       * **不动** 大肥鱼仓库 里的任何文件 —— 拖拽只改"归类"，不改内容。
       */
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
            // 新组直接展开 → 它会沉到清单底部（见 orderedInvGroups），马上就是可拖的落点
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

      /**
       * 结束新手引导：本机记一笔 + 服务端记一笔（profile 级），然后关浮层。
       * 两处都记是因为：服务端保证"换浏览器也不再弹"，本机保证"服务端慢/挂了也不闪"。
       */
      const finishOnboard = () => {
        markOnboardFlag()
        setOnboardClosed(true)
        setOnboardOpen(false)
        setOnboardStep(0)
        void send('onboarding', { seen: true })
      }

      /**
       * 关掉开屏。**只记本机**：这是"这个浏览器看过这一版幕"，不是团队级状态，
       * 所以不写服务端、也不碰 onboarding.json（两份标记互不覆盖，见 SPLASH_KEY 注释）。
       */
      const finishSplash = () => {
        markSplashFlag()
        setSplashClosed(true)
      }

      const bindGroup = async (gid) => {
        if (!gid || gid === currentGid) return
        setState((s) => ({ ...s, busy: 'groups' }))
        const data = await send('groups', { bind: gid })
        setState((s) => ({ ...s, busy: null }))
        if (data?.ok === false) {
          setNotice(`绑定组失败：${data.message ?? data.error ?? '未知原因'}`)
          return
        }
        setNotice(`已绑定到组 ${gid}（本会话的读写都落到这个组）。`)
        void refresh()
        void loadBook()
      }

      /** 悬浮导入面板：tab 决定打开「填入文件」还是「填入链接」。 */
      const openImport = () => {
        setImportHint(null)
        setImportOpen(true)
      }

      /** 读拖进来的文件：>12MB 直接拒（面板不替用户做"大文件切片"这件事）。 */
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
        // 两条通道都写：浮层开着时 `notice` 被盖住，只能靠浮层内那一行说清（用户 2026-11-28）
        if (bad.length) {
          const text = `有 ${bad.length} 个文件读不进来：${bad.map((b) => `${b.name}（${b.error}）`).join('、')}`
          setNotice(text)
          setImportHint(text)
        }
      }

      /** 「＋ 创建组」：只加**一个组块**（组名 + 文件 + 链接都在块里），不再分别建组。 */
      /** 新建一个组块：默认就是"创建"态（名字留空 = 自动命名）。 */
      const addImportGroup = () => {
        setImportGroups((groups) => {
          const nextId = groups.reduce((n, g) => Math.max(n, g.id), 0) + 1
          return [{ id: nextId, mode: 'create', name: '', files: [], links: [{ url: '', name: '' }] }, ...groups]
        })
      }

      /**
       * 一键创建新组（2026-12-02）。
       *
       * 名字留空就交给服务端自动命名（`第 N 组`，N 由 core/groups.mjs#nextGroupName 递推）——
       * 面板不自己拼默认名，否则"面板建的组"和"wb_groups 建的组"会是两套命名规则。
       */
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
        /**
         * 组名是**文件与链接共用的那份**：服务端 `importSources` 先按组名建组/复用组，
         * 链接按同一个名字归回去。所以这里必须两边取同一个值 ——
         * 空组名就一起传 undefined（服务端会落到当前组），不能一边自动命名、一边留空。
         */
        const blockName = (group) => String(group?.name ?? '').trim() || undefined
        const groups = importGroups
          .filter((g) => (g.files ?? []).length > 0)
          .map((g) => ({ name: blockName(g), files: g.files.map((f) => ({ name: f.name, data: f.data })) }))
        const links = importGroups
          .flatMap((g) =>
            (g.links ?? []).map((l) => ({ url: String(l.url ?? '').trim(), name: String(l.name ?? '').trim(), group: blockName(g) })),
          )
          .filter((l) => l.url)
        const data = await send('import', { groups, links, settingsOverride: readLocalSettings() })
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
          // W-19(26f)：新增与重复分开说，不让"重复 3 条"看起来像"新增 3 条"
          `已导入 ${p.counts?.files ?? 0} 个文件；链接新增 ${added} 条${dup > 0 ? `、重复 ${dup} 条（已跳过）` : ''}${splitNote}` +
            `${p.counts?.groups ? `，新建 ${p.counts.groups} 个语料组` : ''}` +
            `${skipReasons.length > 0 ? `。有 ${skipReasons.length} 项没导入：${skipReasons[0]}` : ''}` +
            `。${p.next ?? '点「生成清单」把它们列出来。'}`,
        )
        void refresh()
      }

      /** W-18：删组（条目软删、目录保留、可恢复）。默认组 00 不给删。 */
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

      /** 生成清单：扫 大肥鱼仓库/ → 清单（含引用次数、新增/历史、体量与价格）。 */
      const runScan = async () => {
        const data = await run('scan', { settingsOverride: readLocalSettings() })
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

      /**
       * 提交确认：勾选 → 来源清单 + 引用台账 + 分组映射（判层从此是真的）。
       *
       * 2026-12-02（P1）：这份清单是「**已确认来源的登记簿**」，后端默认并集。
       * 于是「取消勾选」必须显式表达成 `revoke`，否则它是一个空操作：
       * 只有「原本就是勾着的（= 已确认过）现在被取消」才算撤销。
       */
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
        // 清单在盘上被打了 confirmedAt：本地也不再当它是"待确认"
        setState((s) => ({ ...s, result: { ...s.result, inventory: s.result?.inventory ? { ...s.result.inventory, confirmedAt: new Date().toISOString() } : null } }))
        // 并集语义：本次勾选 + 历史保留 = 登记簿总数（不是"本次覆盖"）
        const added = p.added ?? 0
        const removed = p.removed ?? 0
        const coerced = Array.isArray(p.coercedRoles) ? p.coercedRoles.length : 0
        setNotice(
          `已确认：本次 ${p.confirmed ?? ids.length} 项${removed > 0 ? `、撤销 ${removed} 项` : ''}` +
            `，来源清单共 ${p.total ?? p.confirmed ?? ids.length} 项（其中本次新增 ${added}）。` +
            (coerced > 0 ? ` ⚠️ ${coerced} 条来源角色未定，已按 user-material 记账，请核对。` : '') +
            '来源清单已写进 创作台/工作日志/ —— 从此「用户原文」的判层有依据了。',
        )
        void refresh()
      }

      const scanButtonLabel =
        busy === 'scan' ? '扫描中…' : busy === 'confirm' ? '提交中…' : listOpen ? tr('提交确认', 'Confirm selection') : tr('生成清单', 'Scan sources')
      const checkedSelectable = invEntries.filter((e) => e.selectable !== false && checked[e.id] === true).length

      /** 引导行：四步，按当前状态高亮。 */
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
            /* 引导只留这一处：① 的"建目录 / 幂等不删文件"并进四步说明里 */
            h(
              'span',
              { className: 'wb-flowLine', key: 'note' },
              '（① 会把 大肥鱼仓库/ 与 大肥鱼工作室/ 的目录一次性建好 —— 幂等，不删文件）',
            ),
          ),
          // 一行控件：左边「检查工作区」→（建好后）「智能导入」，右边「生成清单」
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
                /**
                 * 与左边「检查工作区 / 智能导入」**平分整行**（用户 2026-11-27）。
                 * 以前这里是 flex:1.4，第二个按钮故意宽 40% —— 与"所有控件等宽"不一致。
                 */
                style: { flex: 1 },
                disabled: busy !== null || (listOpen && checkedSelectable === 0),
                title: listOpen
                  ? '把勾选的来源写成「来源清单」+ 引用台账（判层从此有依据）'
                  : '扫 大肥鱼仓库/ 下的资料与链接，生成可勾选的清单，并算出体量与价格',
                onClick: () => void (listOpen ? submitConfirm() : runScan()),
              },
              scanButtonLabel,
            ),
            /**
             * 「清单」不再是独立的小方块按钮（2026-11-26）：它本身就是一个 `.wb-dd`
             * 折叠面板 —— 展开方式与其它下拉/设置卡片完全相同（同一套触发头与箭头）。
             */
          ),
          h(
            'p',
            { className: 'wb-hint', key: 'why1' },
            '资料扁平放 大肥鱼仓库/投递/（分组由智能导入里的「语料组」决定）；链接写 大肥鱼仓库/链接清单.txt。',
          ),
          // 清单：同一个折叠面板（.wb-dd），按组分节、可折叠
          // 清单入口：**不再内联撑开**。点开是一个面板内的浮动大页（见 inventorySheet）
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
          // 0 高度锚点：大页从「载入区底边」开始（见上面的测量 effect）
          h('div', { key: 'loadEnd', ref: loadEndRef, style: { height: 0 } }),
        ),
      )
      /**
       * ② 执行（用户 2026-11-25 第 1–4 条修正）：
       *
       *   左「执行概览」：五格事实 → 警告 → **状态控件放在最底部**（当前执行情况 + agent 节点）
       *   右「运行方案」：三张卡（介绍搬回卡里，统一口径）+ 目标组 + 生成指令
       *
       * 时段是**实时**的：`progress` 每 3 秒回一次 `nowMs / offpeak(changeAt)`，
       * 中间的秒数由本地每秒 tick 倒数；跨过 changeAt 的那一刻立刻再拉一次（不等 3 秒）。
       */
      // 时段优先用真回执里的，没有就用心跳旁路里的（心跳只负责这一件事）
      const offpeak = result.offpeak ?? live?.offpeak ?? null
      /**
       * **本地兜底时段**（按北京时间，规则与 `src/panel/offpeak.mjs` 一致）：
       *   工作日 09:00–12:00 / 14:00–18:00 为高峰，其余（含周末、法定节假日）为低价。
       *
       * 为什么要这一份：时段是"现在就存在的事实"，不该依赖任何一次请求成功。
       * 之前只要 `pipeline` 那一次没回来，这一格就永远显示"点「生成清单」算一次"。
       * 服务端那份到了就以服务端为准（它还带节假日表）；没到就先本地算。
       */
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
      /** 服务端优先；没拿到就用本地那份 */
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

      /** 人类可读的倒计时（本地每秒重算；不依赖服务端刷新） */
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
      /** 实时剩下的时长：优先用 changeAt 现算（换行即变），没有就给服务端那份 */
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

      /**
       * 执行概览的这一行就是**全部引导**（用户 2026-11-27 指定）：
       * 它必须直接说出"你现在卡在哪一步"，并且与下面控件的置灰顺序一致 ——
       *   没检测工作区 → 未刷新/未检测工作区
       *   检测过但没清单 → 未提交语料/生成清单
       *   清单待确认 → 清单待确认（展开→勾选→提交）
       *   确认了没选方案 → 还没选择运行方案
       *   选了方案没生成 → 还没生成指令
       *   生成了 → 复制给 agent
       */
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

      /** 三张方案卡：介绍搬回卡里，口径统一成一句（用户给的原文） */
      const modeCards = [
        ['light', '轻量运行', '节省开销，不保证权威'],
        ['full', '全量运行', '全额开销，全部功能开启'],
        [
          'incremental',
          '增量运行',
          incrementalDegrades
            ? '修订当前版本（本地还没有产物 → 本次自动按全量执行）'
            : '修订当前版本（按组执行时只改该组的世界书与设定文件；未选组时改默认世界书）',
        ],
      ]
      const runGroupOptions = groupList.length ? groupList : [{ gid: currentGid ?? '00', name: result.group?.name ?? '默认组' }]

      const generateInstruction = async (mode) => {
        /**
         * 把**面板本地设置**随任务书一起送过去：设置以浏览器为准，
         * 服务端只负责"按这份口径合成任务书"，不再依赖它自己的设置文件写没写成。
         */
        const data = await run('task', { mode, group: runGroup ?? currentGid ?? undefined, settingsOverride: readLocalSettings() })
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
        // 五格事实
        h(
          'div',
          { className: 'wb-grid' },
          h('div', { className: 'wb-k', key: 'k1' }, '组名'),
          h(
            'div',
            { className: 'wb-v', key: 'v1' },
            // 一个控件两用：显示当前组 + 选择这次任务的目标组（用户要求复用）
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
              // W-18：删组入口（二次确认；条目软删、目录保留）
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
        // ── 警告区（倒数第二块；状态行在最底）──
        // 用户 2026-11-25：运行期错误与工作区来源告警也收在这里，不要散落在页面其它地方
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
        // 状态控件（用户要求：放在执行概览**底部**；贴底由 .wb-zone--info>.wb-statusline 的 margin-top:auto 负责）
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
              // 逐级置灰：来源还没确认时，方案先别让选（引导行会说明卡在哪一步）
              disabled: busy !== null || confirmedCount === 0,
              onChange: () => setRunMode(value),
            }),
            h('span', null, h('strong', null, label), h('span', { className: 'wb-choiceTone' }, desc)),
          ),
        ),
        // 目标组已经并进「执行概览 → 组名」那一格（一个控件两用）
        h(
          'div',
          { className: 'wb-toolbar', style: { marginTop: '6px' } },
          h(
            'button',
            {
              className: 'wb-btn primary',
              /**
               * **逐级置灰**（用户 2026-11-27 定版）：没确认来源时按钮就是灰的，
               * 与「① 载入」里"上一步没做完、下一步不可点"一致；
               * 为什么不能点由「执行概览」那行引导直接说明（不再靠按钮自己解释）。
               */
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
              /**
               * 同上：`instruction === ''` 时不再把按钮打死，而是点一下就说清"先点生成指令"。
               * 「无效」的另一半来自这里 —— 用户看到按钮却不明白为什么点不动。
               */
              // 逐级置灰：没有指令就不让复制（引导行：「还没生成指令」）
              disabled: busy !== null || instruction === '',
              'aria-disabled': instruction === '',
              title: instruction === '' ? '先点左边的「生成指令」：产出任务书之后这里才有可复制的指令' : '复制这段启动指令',
              onClick: () => {
                if (instruction === '') {
                  setNotice('还没有可复制的指令：先点「生成指令」产出任务书（需要先确认来源）。')
                  return
                }
                void copy(COPY_LAUNCH, instruction)
                /**
                 * 高峰期警告（2026-11-26 用户要求）：**复制**执行指令时弹一次，
                 * 说清"现在执行更贵、建议等多久"，并且可以直接 X 掉 —— 不阻断。
                 * 关掉「面板设置 → 高峰期警告」就不再弹。
                 */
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
      /**
       * 浮层里要用到的三笔数（组块改成容器之后，文件与链接都按**块**统计）：
       * `importUrlRows` 每条 URL 出现在第几行 —— 同一链接只登记一次，重复的就地标红并指出行号；
       * `importRowOf` 每行自己的行号（键是「组 id:行号」）；
       * `importBlocked` 有任何一条重复/带竖线就禁掉「导入」，不让人导一半再回滚。
       */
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
      /**
       * 悬浮导入面板（H5 浮层）。
       *
       * **组是容器**（用户 2026-11-28）：一个组块 = 组名 + 文件拖入区 + 链接行，
       * 所以顶层只剩「＋ 创建组」与「打开仓库」两个入口，不再有"导入文件 / 导入链接"两套页面。
       */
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
              // 两个入口等宽：创建组（主）/ 打开仓库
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
                // 浮层内的提示位：拖到框外、读文件失败都在这里说一句（`notice` 画在面板正文里，被浮层盖住）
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
                      /*
                       * 2026-12-02：组块头 = 「选已有组」或「建新组」，不再是一个自由输入框。
                       * 默认态是下拉（默认组排第一，空值 = 落到会话当前组）；点「＋ 新组」才换成命名。
                       */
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
                                // 兜底：选中的名字不在清单里（例如刚被归档/改名），也要能显示出来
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
                        /**
                         * 兜底：window 捕获段已经接管（事件被 stopPropagation，正常走不到这里）。
                         * 万一走到了，按 defaultPrevented 判重，别把同一批文件加两遍。
                         */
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
                    // 链接行：归属就是这一块，不再每条各带一个组下拉
                    ...(group.links ?? []).map((link, i) => {
                      // W-19(26c/26d/26e)：短标签、重名标红 + 指行号、名称含竖线拒收
                      const urlText = String(link.url ?? '').trim()
                      const shareMatch = /chat\.deepseek\.com\/share\/([A-Za-z0-9_-]+)/.exec(urlText)
                      const shortTag = shareMatch ? `share/${shareMatch[1]}` : ''
                      const badName = String(link.name ?? '').includes('|') || String(link.name ?? '').includes('｜')
                      const rowNo = importRowOf.get(`${group.id}:${i}`) ?? i + 1
                      const sameUrlRows = importUrlRows.get(urlText) ?? []
                      const duplicated = Boolean(urlText) && sameUrlRows.length > 1
                      // 指到**另一行**（自己那行指自己没意义）
                      const dupRow = duplicated ? (sameUrlRows.find((n) => n !== rowNo) ?? rowNo) : 0
                      /** 只改**本组第 i 行**，其它组同一位置的行不许动。 */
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
                            // W-19(26b)：一行粘 3 条 → 自动拆 3 行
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
                  '链接追加进 大肥鱼仓库/链接清单.txt（重复自动跳过），名字记在工作日志/链接名称.json；文件与链接都落在本组名下。',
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
                    // W-19：重名 / 名称带竖线时禁用导入并写明原因（不让人导一半再回滚）
                    disabled: importBusy !== null || importBlocked,
                    onClick: () => void submitImport(),
                  },
                  importBusy === 'import' ? '导入中…' : '导入',
                ),
              ),
            ),
          )

      const mindmapOn2 = result.features?.mindmap === true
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
      const outBtn = (label, opts = {}) =>
        h(
          'button',
          { className: `wb-btn${opts.primary ? ' primary' : ''}`, key: label, disabled: busy !== null || opts.disabled === true, title: opts.reason ?? undefined, onClick: opts.onClick },
          label,
        )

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

      zones.push(
        h(
          Zone,
          { key: 'out', title: '③ 产出' },
          // 世界书
          h(
            'div',
            { className: 'wb-out', key: 'book' },
            h('div', { className: 'wb-outTitle', key: 't' }, '世界书：', h('span', { className: bookReady ? 'st ok' : 'st' }, bookReady ? '已生成' : '无')),
            h('button', { className: 'wb-btn primary', key: 'open', disabled: busy !== null || !bookReady, title: !bookReady ? '尚未生成' : '按关联程序打开', onClick: () => void openFile(bookHtmlPath, '打开世界书') }, '打开'),
            h('div', { className: 'wb-outDesc', key: 'd' }, '最终交付物，单文件 HTML，可离线打开、直接分享。'),
            h(
              'button',
              {
                className: 'wb-btn',
                key: 'make',
                disabled: busy !== null || docsCount === 0,
                title: docsCount === 0 ? '条目文档为 0 篇' : '融合 + 导出（零 token，脚本派生）',
                onClick: async () => {
                  if (await regenerateBook()) openFolderSoon(outDir, '世界书 HTML')
                },
              },
              '重新生成',
            ),
            bookHtmlPath ? h('div', { className: 'wb-outPath', key: 'p', title: bookHtmlPath }, relPath(bookHtmlPath, workspaceRef.current)) : null,
          ),
          // 思维导图
          h(
            'div',
            { className: 'wb-out', key: 'map' },
            h('div', { className: 'wb-outTitle', key: 't' }, '思维导图：', h('span', { className: outputs.mindmap ? 'st ok' : 'st' }, outputs.mindmap ? '已生成' : '无')),
            h('button', { className: 'wb-btn primary', key: 'open', disabled: busy !== null || !outputs.mindmap, onClick: () => void openFile(mindmapPath, '打开思维导图') }, '打开'),
            h('div', { className: 'wb-outDesc', key: 'd' }, '竖版自包含 HTML，另有 .md 与 .json。'),
            h(
              'button',
              {
                className: 'wb-btn',
                key: 'make',
                disabled: busy !== null || docsCount === 0 || !mindmapOn2,
                title: !mindmapOn2 ? '「思维导图」是高级功能，先去 ⚙ 设置 → 高级功能打开' : docsCount === 0 ? '条目文档为 0 篇' : '重新生成思维导图',
                onClick: async () => {
                  if (await produce('export', { kind: 'mindmap', format: 'html' })()) openFolderSoon(outDir, '思维导图')
                },
              },
              '重新生成',
            ),
            !mindmapOn2 ? h('div', { className: 'wb-hint', key: 'off' }, '高级功能「思维导图」当前关闭。') : null,
            mindmapPath ? h('div', { className: 'wb-outPath', key: 'p', title: mindmapPath }, relPath(mindmapPath, workspaceRef.current)) : null,
          ),
          // 条目文档 + AI文库（合并成一行，只提供取用窗口）
          h(
            'div',
            { className: 'wb-out', key: 'docs' },
            h('div', { className: 'wb-outTitle', key: 't' }, '条目文档 / AI文库：', h('span', { className: docsCount ? 'st ok' : 'st' }, docsCount ? `${docsCount} 篇` : '无')),
            h(
              'button',
              {
                className: 'wb-btn primary',
                key: 'open',
                disabled: busy !== null || !docsDir,
                title: '列出 设定条目/ 下的 txt，点一条用编辑器打开（写完就已经在盘上了，不是导出）',
                onClick: () => {
                  setDocsQuickOpen((v) => !v)
                  if (!docsTree) void loadDocs()
                },
              },
              docsQuickOpen ? '收起窗口' : '快速打开',
            ),
            h('div', { className: 'wb-outDesc', key: 'd' }, 'agent 写完条目，txt 就已经在 创作台/设定条目/ 里了；这里是取用窗口。'),
            h('button', { className: 'wb-btn', key: 'dir', disabled: busy !== null || !docsDir, onClick: () => void openDir(docsDir, '打开设定条目目录') }, '打开目录'),
            h('div', { className: 'wb-hint', key: 'ai' }, 'AI文库：2.1 不生成（2.0 的导航包属死码）。要交给外部 AI，直接把 设定条目/ 或 成品库/世界书.json 给它。'),
            quickDocs,
          ),
          /**
           * 设定校验卡（2026-11-26 用户要求）：高级设置里的「设定校验」打开时，
           * 产出区多一张卡，让用户可以命令 agent 校验世界书/设定文档与原始语料是否冲突。
           * 面板不跑 agent，所以给的是**一段可复制的指令**，而不是一个假的"开始校验"按钮。
           */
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
      /** 高峰期复制指令后的提示弹窗（可以直接 X 掉） */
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

      /**
       * 新手引导浮层（2026-11-29）：一屏一步，「导入 → 面板介绍 → 设置介绍 → 开始使用」。
       *
       * 首次安装自动弹（见上面的 effect）；底部有"上一步 / 下一步 / 开始使用"，
       * 顶栏「引导」按钮可随时重看 —— 引导最怕的是"看过一次就再也找不到了"。
       */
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
                /** 小书灵：纯 CSS 画的（零图片资源），只在引导页出现 */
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
                /** 步骤条：四步一眼看全，当前高亮、走过的打勾；可点任一格直接跳过去 */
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

      /**
       * 开屏（2026-12-03）：一屏一诗，一次就够。
       *
       * 为什么盖在引导**之上**：先看"这插件长什么样"（幕），关掉幕才是"怎么用"（引导）。
       * 两者独立记忆（SPLASH_KEY / ONBOARD_KEY），互不覆盖。
       *
       * 退出**只有一条路**：点「开始吧 →」（2026-12-03 用户裁决）。
       * 以前整层可点、文案还写着"点任意处也可以"—— 那是把"读一读"和"跳过"混成同一个动作，
       * 手一抖就进去了。现在整层不接 onClick，也不再给点击提示。
       */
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
              h('p', { className: 'wb-splashEn', key: 'en1' }, 'Your inspiration will sprout, intertwine, and fill me.'),
              h('p', { className: 'wb-splashZh', key: 'zh1' }, '你的灵感也会'),
              h('p', { className: 'wb-splashZh wb-splashZhIndent', key: 'zh1b' }, '萌发、交织、填满我，'),
              h('p', { className: 'wb-splashZh wb-splashZh2', key: 'zh2' }, '那我也会是你的画布么？'),
              h('p', { className: 'wb-splashEn', key: 'en2' }, 'Will I also be your canvas?'),
              h('div', { className: 'wb-splashFoot', key: 'foot' }, `世界书助手 · build ${CLIENT_BUILD}`),
              h('button', { className: 'wb-splashGo', key: 'go', onClick: () => finishSplash() }, '开始吧 →'),
            ),
          )

      /**
       * 底部「其余分组」的胶囊：点一下把它展开到上面；它同时是**拖放目标**，
       * 所以连展开都不用，直接把文件拖到胶囊上就能归到那一组。
       */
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

      /**
       * 待确认清单的**面板内浮动大页**（2026-11-30 用户定稿）。
       *
       * 为什么不是"在滚动流里贴底"：那样两个组同时展开时，先展开的仍会被挤出视野。
       * 现在整块清单脱离载入区的滚动流 ——
       *   · 上半 `.wb-sheetMain`：**已展开**的组（可互拖）；
       *   · 下半 `.wb-sheetDock`：**其余分组**的胶囊，始终钉在面板底部，点一下即展开到上面；
       *   · 胶囊本身也是拖放目标：把文件直接拖到还没展开的组上就能归类，连展开都省了。
       * 载入区因此保持固定高度，不再被清单撑长。
       */
      const inventorySheet = !listOpen
        ? null
        : h(
            'div',
            { className: 'wb-sheet', key: 'invSheet', style: sheetTop > 0 ? { top: `${sheetTop}px` } : undefined },
            h(
              'div',
              { className: 'wb-sheetHead' },
              h('span', { className: 'wb-sheetTitle' }, '待确认清单'),
              /*
               * 2026-12-02（P1）：勾选 = 「这条来源已确认进登记簿」，不是「本轮要处理它」。
               * 取消勾选一条已确认项 = 撤销（后端 revoke），所以这里必须把话讲明白，
               * 否则用户会以为"不勾"只是本次跳过。
               */
              h('span', { className: 'wb-meta', title: '勾 = 已确认来源；取消勾选一条已确认项 = 撤销它' }, `${invEntries.length} 项 · 已勾选 ${checkedSelectable}（取消勾选 = 撤销）`),
              h('span', { style: { flex: 1 } }),
              h('button', { className: 'wb-btn', disabled: busy !== null, title: '回到载入区', onClick: () => setInventoryOpen(false) }, '收起 ✕'),
              /*
               * 「提交确认」不放在这里（2026-11-30 用户要求回退）：
               * 它仍然是载入区那颗按钮 —— 清单开着时「生成清单」就地变成「提交确认」，
               * 上方的载入区始终保持可见，按钮位置不会跟着大页跑。
               */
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

    /**
     * 错误边界（bad: 面板永久黑屏的兜底）。
     *
     * 用户实测过：渲染期一旦抛错，React 会把整棵子树卸载 → 面板变成一块空白，
     * 而且因为页签是 keepMounted 的，之后切回来还是空。这里至少把**错误信息**显示出来。
     *
     * ⚠️ 错误边界必须是 class（React 只认 getDerivedStateFromError / componentDidCatch）。
     * 测试桩里没有 `React.Component`，所以拿不到就退回原组件 —— 单测照旧跑。
     */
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
      // 这两个是**页签标题**组件，在 Body 之外 —— 拿不到 hostVersion，用基名
      return h('span', { className: 'wb-title' }, h('span', { className: 'wb-dot' }), BASE_NAME)
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        // 会话远程：打开**文件**的唯一官方通道（open-in-app 只收目录）。
        // 它可能存在也可能不存在（老版本 / 非 Web profile），所以走可选注入，
        // 拿不到就由降级链兜底 —— 绝不让整个页签因为一个可选的打开通道而装不上。
        PLUGIN_CTX = ctx
        // 语言服务（rc.5 有 ctx.locale，rc.3 没有）：tr() 会自己判空并回退中文
        LOCALE_CTX = ctx
        try {
          ctx.inject(['remote'], (scope) => {
            REMOTE_SERVICE = scope.remote
          })
        } catch {
          /* 可选服务缺失：getRemote() 还有 ctx.get('remote') 这条兜底 */
        }

        ctx.effect(() => {
          // 阶段一：声明页签类型（缺这步右侧栏永远不出现页签）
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

          // 阶段二：正文与标题，key 用类型的 id
          const disposeBody = ctx.slots.inject(TAB_SLOT, () =>
            // 走错误边界：渲染抛错时显示一行错误，而不是整块空白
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




















