/**
 * 世界书助手 —— 浏览器半包（右侧栏页签）。
 *
 * 面板结构（v2.2 §5：三主区块 + 折叠设置）：
 *   常驻状态条 —— 阶段徽章 · 时段 · 倒计时 · 输入 token · 预计费用
 *   ① 载入 —— [打开大肥鱼仓库] [检查工作区（缺什么建什么）] [扫描并生成清单] [提交确认]
 *              + 清单表格（行内标「已有 / 新增」，来自引用台账比对）
 *   ② 执行 —— 上排「执行概览（时段 / 倒计时 / 输入 token / 选中文件的大小与 token）|
 *              执行方式（二选一，选项一底框随时段变色）」并排；下面是一整块融合控件：
 *              [生成任务并执行] + 紧贴其下平分整行的两个复制按钮 + 指令全文
 *   ③ 产出 —— 条目文档 / 世界书 / 思维导图 / 工作记录 四行入口
 *   ⚙ 设置 —— 折叠：提示词（默认值走 placeholder，可真正清空）/ 复制路径 / 结果
 *              / 时段规则 / 高级选项
 *
 * 会话（= 工作区）**每次请求现读**：页签是 keepMounted 的，切工作区不会重新挂载，
 * 只信 props 会把上一个会话的 id 发给 Host，于是 `resolveWorkspace()` 解析出旧工作区、
 * 去那里建目录。DOM 上的 `data-sidebar-right-session` 才是权威来源（见 currentSessionId）。
 *
 * 每分钟静默轮询一次时段：`offpeak.isPeak` 只有服务端判得准，跨过高峰/低价边界时
 * 不主动查就会一直显示旧时段、费用口径也跟着错。轮询不置 busy，忙时跳过。
 *
 * 打开本地目录走 DSH 官方的 open-in-app 路由：
 *   GET  open-in-app/apps → { apps: [...] }   POST open-in-app/open → { app, path }
 * **那条路由只收目录**（主机源码硬校验 isDirectory），传文件会 400。
 * 打开**文件**（世界书预览.html / 世界书思维导图.html）要用 Session Remote 的
 * `openWorkspacePath({ path })` —— 省略 action 时按文件类型关联打开，含 HTML。待接入。
 *
 * 约束与取舍：
 *   - 纯 JS，无构建步骤；React 只从浏览器模块表取（只 require('react')）。
 *   - 面板**只置状态、只跑确定性脚本**（POST api/worldbook）。
 *     它不会、也无法自动唤醒 agent —— 规格第 6 节。所以执行后给出「可复制」的启动指令。
 *   - 颜色只用 --dsw-alias-*；状态一律带文字，不只靠颜色。
 *   - token 一律标「预计」：启发式估算，不是精确计数（口径见 src/estimate.mjs）。
 *   - 只预测**输入** token：输出由 agent 现场撰写决定，预测没有意义（规格 §5.2）。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-worldbook',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROUTE = 'api/worldbook' // 文档相对形式（不带前导斜杠）
    const TAB_SLOT = 'sidebar.right.pane.tab'
    const TITLE_SLOT = 'sidebar.right.pane.tab.title'
    const TAB_ID = '@local/dsh-worldbook/pane'
    const TAB_KIND = 'worldbook'
    /**
     * 面板标题（带版本号）。
     *
     * 版本号**从 Host 的 GET 载荷现读**（`body.version`，源头是 package.json），
     * 客户端不抄一份 —— 抄了必然出现「面板写 v1.4、实际跑 1.5」这种骗人的状态。
     * 拿不到版本时退回不带版本号的名字（而不是显示一个猜的）。
     */
    const BASE_NAME = '世界书助手'
    const displayName = (v) => (typeof v === 'string' && v !== '' && v !== '?' ? `${BASE_NAME} v${v}` : BASE_NAME)
    /** 拿不到 Host 版本之前的占位（首帧）。 */
    const DISPLAY_NAME = BASE_NAME

    /**
     * 用户留空时自动填入的默认提示词。**与 Host 侧 DEFAULT_PROMPT 同口径**（`src/ops.mjs`）。
     *
     * ⚠️ v1.6.4 重写：上一版整段在讲四层式（`canonical` / `baselineDecision` /
     * `action=run` 校验渲染）。那是备用路径，而这里让用户一点就把它填进文本框 ——
     * 等于教 agent 走一条已经由脚本派生的老路。现在改成当前主路径的要点。
     */
    const DEFAULT_PROMPT =
      '按工单与已确认来源生成世界观设定书，走条目文档两阶段这条主路径。\n' +
      '1. 以「引用历史.md」为增量依据：历史引用过的视为已有设定，保留并修订；新增引用作为新内容补充，不要推倒重写。\n' +
      '2. 一个条目实体 = 一篇条目文档，实体内部的侧面写成 ## 子条目（数量不限）。\n' +
      '3. 阶段①先出草稿时间线（用 scan_temp_docs 建台账）；阶段②先 plan_batches 再按实体融合。\n' +
      '4. 「用户原文：」只能是用户侧来源的定位符；AI 引入的新内容一律进「AI 补充：」。\n' +
      '5. 写库用写动作，每条都要带 reason；改之前先 read_doc 拿 rev，写的时候带 baseRev。\n' +
      '6. 写完跑 scan_docs 看报告改到没有错误，再跑 verify_entities 复查。\n' +
      '7. 成品由脚本零 token 派生（export_docs / mindmap），不要自己写 HTML/CSS。'

    const PHASE_LABEL = {
      idle: '未开始',
      workspace_checked: '已检查工作区',
      workspace_ready: '工作区就绪',
      inventory_ready: '待确认清单已生成',
      confirmed: '已确认来源',
      cost_ready: '已估算成本',
      offpeak_decided: '已选择执行方式',
      running: '正在运行',
      deferred: '择期执行',
      done: '已完成',
      ready_for_agent: '等待 agent 撰写',
    }

    /** 结果区里可复制的目标：启动指令 / 工单 / 提示词。 */
    const COPY_LAUNCH = 'launch'
    const COPY_WORKORDER = 'workorder'
    const COPY_PROMPT = 'prompt'

    /**
     * 来源角色（与 Host 侧 src/manifest.mjs 的 SOURCE_ROLES 一一对应）。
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

    /** 提示词预设片段：点一下追加到文本框末尾。 */
    const PROMPT_SNIPPETS = [
      ['强调增量', '以引用历史为增量依据：历史引用过的内容视为既有设定，在其基础上修订，不要推倒重写。'],
      ['分两阶段', '先按「宁可碎不可漏」拆分，再按「同一实体 + 同一侧面 = 一条」融合；重复内容合并成一条，不要逐条照搬。'],
      ['严守来源', '「用户原文」里的定位符必须是已确认的用户侧来源；AI 引入的新内容一律写进「AI 补充」。'],
      ['标注推测', '凡是你推断出来的（阶段划分、数值范围、机制因果），都要在「AI 补充」里用「推理：」标出。'],
    ]

    const CSS = `
.wb-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:var(--dsw-font-xs-13)}
.wb-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);flex:none}
/* 世界书视图的二级顶部栏（用户指定）：左「以条目查看」/ 右「刷新世界书」 */
.wb-bar2{display:flex;align-items:center;gap:6px;padding:6px 8px;flex:none;
  border-bottom:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
/* 整本视图里可点的条目行 */
.wb-secItem{display:flex;align-items:baseline;gap:6px;width:100%;text-align:left;padding:3px 6px;border:0;
  background:transparent;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);cursor:pointer;border-radius:var(--dsw-radius-sm)}
.wb-secItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wb-secItem .n{margin-left:auto;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
.wb-btn{flex:none;height:26px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer}
.wb-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.wb-btn:disabled{cursor:default;color:var(--dsw-alias-label-quaternary)}
/* 键盘可达：焦点必须看得见（原来只有鼠标 hover，Tab 走一遍完全找不到位置） */
.wb-btn:focus-visible,.wb-foldBtn:focus-visible,.wb-input:focus-visible,.wb-select:focus-visible,.wb-switch:focus-within{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.wb-btn.primary{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.wb-btn.primary:disabled{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-quaternary)}
.wb-btn.big{height:32px;flex:1;font:var(--dsw-font-xs-13)}
.wb-body{flex:1;min-height:0;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:10px}
.wb-zone{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:8px 10px}
/* 区标题加左侧色条：面板里区块多，靠它一眼分辨「这一块从哪开始」 */
.wb-zoneHead{margin:0 0 8px;padding-left:8px;border-left:3px solid var(--dsw-alias-state-business-primary);font:var(--dsw-font-xs-13);font-weight:600;display:flex;align-items:center;gap:6px}
/* ② 概览与 ③ 执行方式左右并排：右侧栏窄，省纵向空间。
   用 grid 固定「等宽等高的两列」：宽度各占一半、同一行等高（stretch），
   两列各自的内容区再固定高度并内部滚动 —— 于是展开/收起条目明细
   只在自己格子里滚，绝不会改变另一列的形状，也不会把整行撑高。 */
.wb-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:stretch}
.wb-pair>.wb-zone{min-width:0;min-height:0;display:flex;flex-direction:column}
.wb-pairBody{flex:1 1 auto;min-height:0;max-height:260px;overflow:auto}
/* 并排列里不再叠一层内部滚动条：外层 .wb-pairBody 已经在滚了 */
.wb-pairBody .wb-list{max-height:none;overflow:visible}
.wb-pair>.wb-zone>.wb-zoneHead{flex:none}
/* 并排时压缩两列的内部留白，避免右栏太窄时换行 */
.wb-pair .wb-grid{gap:2px 5px}
.wb-pair .wb-choice{padding:4px 5px;margin:3px 0}
.wb-foldBtn{display:flex;align-items:center;gap:4px;margin:6px 0 0;padding:3px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);cursor:pointer}
.wb-foldBtn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
@media (max-width:560px){.wb-pair{grid-template-columns:1fr}}
.wb-p{margin:4px 0;color:var(--dsw-alias-label-secondary);line-height:1.65;white-space:pre-wrap}
.wb-code{display:block;margin:4px 0;padding:4px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxxs-11);word-break:break-all}
.wb-input{width:100%;box-sizing:border-box;min-height:26px;padding:4px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12)}
.wb-input:focus{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.wb-select{flex:none;max-width:96px;height:22px;padding:0 3px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);
  font:var(--dsw-font-xxxs-11);cursor:pointer}
.wb-select:hover{color:var(--dsw-alias-label-primary)}
textarea.wb-input{min-height:92px;resize:vertical;line-height:1.6;font:var(--dsw-font-xxs-12)}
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
/* 设置项一行：【勾选】名称 【下拉】 —— 勾选框在**外边**，随时可勾；
   点右边箭头/标题才展开这一项名下的详细设置。 */
.wb-setRow{border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;padding:4px 8px;margin-top:6px}
.wb-setRow+.wb-setRow{margin-top:6px}
.wb-setRowHead{display:flex;align-items:center;gap:6px;cursor:pointer;list-style:none}
.wb-setRowHead::-webkit-details-marker{display:none}
.wb-setRowSw{flex:1;min-width:0}
/* 下拉箭头靠右，展开时翻转，让"能不能点开"一眼看得出 */
.wb-foldArrow{margin-left:auto;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11);transition:transform .12s}
.wb-setRow[open]>.wb-setRowHead>.wb-foldArrow{transform:rotate(180deg)}
.wb-setRowBody{margin-top:6px;padding-left:4px;display:flex;flex-direction:column;gap:6px}
.wb-numInput{width:90px;height:22px;padding:0 6px;font:var(--dsw-font-xxxs-11)}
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
.wb-card{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:10px 12px}
.wb-cardHead{display:flex;align-items:baseline;gap:8px;margin-bottom:8px}
.wb-cardTitle{font:var(--dsw-font-xs-13);font-weight:600}
.wb-cardHint{margin:6px 0 0;color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11);line-height:1.65}
.wb-field{display:flex;flex-direction:column;gap:5px}
.wb-field+.wb-field{margin-top:10px}
.wb-fieldLabel{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
/* 按钮工具条：等分一行，窄屏自动换行 */
.wb-toolbar{display:flex;flex-wrap:wrap;gap:6px}
.wb-toolbar>.wb-btn{flex:1 1 88px;min-width:0}
/* 开关式选项行：整行可点，标题 + 一句说明 */
.wb-switch{display:flex;align-items:center;gap:9px;padding:7px 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);cursor:pointer}
.wb-switch:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wb-switch+.wb-switch{margin-top:6px}
.wb-switch>input{margin:0;flex:none}
.wb-switchMain{display:flex;flex-direction:column;gap:1px;min-width:0}
.wb-switchTitle{font:var(--dsw-font-xxs-12)}
.wb-switchDesc{color:var(--dsw-alias-label-quaternary);font:var(--dsw-font-xxxs-11)}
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
.wb-details>summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11)}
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
.wb-bar2Fill>.wb-btn{flex:1;min-width:0;justify-content:center;text-align:center}
.wb-dirSelect{flex:1;width:100%;min-width:0;padding:5px 8px;border:.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);cursor:pointer}
.wb-dirSelect:hover{border-color:var(--dsw-alias-state-business-primary)}
.wb-dirSelect:disabled{opacity:.55;cursor:default}
.wb-dirSelect:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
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

    /** 上一次观察到的会话 id：用来检测「切了工作区」。 */
    let SEEN_SESSION = null

    /**
     * 发请求。`sessionId` 由调用方**当场现读**后传进来。
     *
     * 不要在函数内部去读某个"最后一个挂载的面板"的模块级变量：面板可能有多个挂载点
     * （keepMounted + 每个会话一个 pane），那个变量会在两个会话之间来回跳。
     */
    async function callAction(action, extra = {}, sessionId) {
      try {
        const res = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, sessionId: sessionId ?? SESSION_ID, ...extra }),
        })
        const data = await res.json().catch(() => null)
        if (!data) return { ok: false, error: `HTTP ${res.status}（响应不是 JSON）` }
        return data
      } catch (error) {
        return { ok: false, error: error?.message ?? String(error) }
      }
    }

    /**
     * 路径显示的两套口径，必须分清楚（用户问过"这到底是相对还是绝对"）：
     *
     *   · **值本身是绝对路径** —— 后端用 `path.join(cwd, …)` 拼出来的，`D:\deepseek\404\…`
     *   · **显示用「相对工作区」的路径** —— 可跨机器、可以直接贴给 agent
     *   · 「复制路径」复制的是**绝对路径**（拿去粘到终端/资源管理器才用得上）
     *
     * ⚠️ 这里以前只取「末两段」，却被文案叫成「项目相对路径」——
     * 于是 `D:\a\…\工作区\条目文档` 和 `D:\b\…\工作区\条目文档` 显示成同一个字符串，
     * 用户既分不出来、也不能拿它去定位。现在：
     *   · 在工作区内 → 给出**真正的相对路径**（`大肥鱼工作室/工作区/设定条目`）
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
      return h('section', { className: 'wb-zone' }, h('h4', { className: 'wb-zoneHead' }, props.title), props.children)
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
    function Card(props) {
      return h(
        'section',
        {
          className: 'wb-card',
          style: typeof props.order === 'number' ? { order: props.order } : undefined,
          'data-order': typeof props.order === 'number' ? String(props.order) : undefined,
        },
        props.title ? h('div', { className: 'wb-cardHead' }, h('span', { className: 'wb-cardTitle' }, props.title)) : null,
        props.children,
        props.hint ? h('p', { className: 'wb-cardHint' }, props.hint) : null,
      )
    }

    /**
     * 一行开关：整行可点，标题 + 一句说明。
     *
     * ⚠️ v1.6.10 **没有**「可折叠」形态了。v1.6.9 试过 `props.fold`：
     * 把整项包进 `<details>` 后，勾选框被藏到折叠体里 —— 收起来时用户只看到
     * 一行标题、**勾不到**。用户要的是「在外边可以勾选他」，所以那个形态被删掉，
     * 改成高级设置里专用的 `foldRow`（勾选框在 summary 里、详细设置在 body 里）。
     * 这里保持"一行纯开关"这一种最简单、也最不会出错的形态。
     */
    function Switch(props) {
      return h(
        'label',
        { className: 'wb-switch', title: props.title },
        h('input', { type: 'checkbox', checked: props.checked, onChange: (ev) => props.onChange(ev.target.checked) }),
        h(
          'span',
          { className: 'wb-switchMain' },
          h('span', { className: 'wb-switchTitle' }, props.label),
          props.desc ? h('span', { className: 'wb-switchDesc' }, props.desc) : null,
        ),
      )
    }

    function Choice(props) {
      return h(
        'label',
        { className: `wb-choice${props.selected ? ' sel' : ''}` },
        h('input', { type: 'radio', name: props.name, checked: props.selected, onChange: () => props.onSelect() }),
        h('span', null, h('strong', null, props.title), h('div', { className: 'wb-p' }, props.desc)),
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
        { className: `wb-details${props.className ? ` ${props.className}` : ''}`, style: props.style },
        h('summary', { className: 'wb-foldBtn' }, props.summary),
        props.children,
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
       * 已确认的工作区（从 Host 的响应里学到的）。
       *
       * **为什么需要**：Host 解析工作区靠 `sessionId → ctx.sessions.get(id).header.cwd`。
       * 这条路一旦失效（面板根节点被换掉、`closest()` 找不到容器、会话表里没有这个 id），
       * `status` 会整条失败 —— 于是 `result` 变空、`phase` 回落 `idle`，
       * 界面上所有数值都变成占位，连「重新估算」都会被禁用（因为 phase 说还没确认）。
       * 实测症状就是这个：**提交确认后所有值都是「—」**。
       *
       * 对策：Host 每次响应都会回传 `workspace`（它解析出来的 cwd），学到之后
       * 后续请求都带上 `cwd` —— `resolveWorkspace` 的优先级里**显式 cwd 最高**，
       * 于是这条链路不再依赖会话查询是否成功。
       */
      const [workspaceRef] = React.useState(() => ({ current: null }))

      /**
       * 渲染期现读的会话 id（只为「变化检测」用，DOM 拿不到就是 null）。
       * 这里**不 setState** —— 变化交给下面按值触发的 effect，
       * 一秒一次的重渲染不会碰它。
       */
      const liveSession = domSessionId(elRef.current)

      const [state, setState] = React.useState({ busy: null, error: null, phase: 'idle', result: null })
      const [checked, setChecked] = React.useState({})
      /** 清单里每条来源的角色（可改；提交确认时写回来源清单） */
      const [roles, setRoles] = React.useState({})
      const [decision, setDecision] = React.useState(null)
      const [prompt, setPrompt] = React.useState('')
      const [promptTouched, setPromptTouched] = React.useState(false)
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
       * 重建索引的进度/结果（v1.3）。
       * 迁移是**一条链**（建库 → 导入 → 验证），所以要有地方报告「现在走到第几步」——
       * 只给一个转圈的话，用户不知道慢在哪一步、也不知道失败在哪一步。
       */
      const [migrateNote, setMigrateNote] = React.useState(null)
      /** 每秒重算倒计时，不依赖服务端刷新 */
      const [, tick] = React.useState(0)
      /**
       * 倒计时的最新值，供**只跑一次**的那个定时器读取（[] 依赖闭包拿不到 state）。
       * 每秒 tick 一次是为了让倒计时跟着系统时钟走；跨过切换点时才补一次 Host 查询。
       */
      const countdownRef = React.useState(() => ({ current: null }))[0]

      React.useEffect(() => {
        const t = setInterval(() => tick((n) => n + 1), 1000)
        return () => clearInterval(t)
      }, [])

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
        setDecision(null)
        setWorldbook(null)
        setNotice(null)
        setState({ busy: null, error: null, phase: 'idle', result: null })
        void refresh()
        // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh 已由 SEEN_SESSION 去重
      }, [liveSession])

      /**
       * 每分钟自动查一次当前时段（新增需求 1）。
       *
       * 为什么需要：倒计时是本地每秒算的，但 `offpeak.isPeak` 只有服务端才判得准 ——
       * 跨过高峰/低价边界时，不主动查就会一直显示旧时段、费用口径也跟着错。
       *
       * 三点克制：
       *   · **不置 busy** —— 否则每分钟界面闪一次「查询中…」，像卡住了
       *   · 忙的时候跳过这一轮，不跟用户的操作抢
       *   · 只合并时段相关字段，不动 selection / estimate / task
       */
      React.useEffect(() => {
        /** 静默查一次时段：不置 busy，只合并时段相关字段 */
        const queryOffpeak = () => {
          void callAction('check_offpeak', { cwd: workspaceRef.current ?? undefined }, sidOf()).then((data) => {
            const p = pickPayload(data)
            if (!p) return
            setState((s) =>
              s.busy === null ? { ...s, phase: p.phase ?? s.phase, result: mergeResult(s.result, p) } : s,
            )
          })
        }
        // **打开面板就先查一次** —— 否则「执行概览」的头几行会一直停在「（正在查询…）」。
        // 这一次是必要的：窗口表、节假日、时区口径都在 Host 侧，客户端没有那份数据。
        queryOffpeak()

        /**
         * 之后**不再每分钟回查 Host**（v1.5.2 起）。
         *
         * 用户的判断是对的：时段只由**系统时钟**决定，判据是脚本给的一张静态窗口表。
         * 每分钟打一次 Host 只是为了让倒计时不"卡住"，而我们本来就有
         *   ① 每秒 tick（本地时钟）
         *   ② `countdown.changeAt`（下一次切换的**绝对时间戳**）
         * ——足够本地推算，根本不需要再问。
         *
         * 现在只在**跨过切换点那一刻**补一次查询，用来拿下一段的窗口与倒计时。
         * 于是稳态下 Host 调用从「每小时 60 次」降到「每次时段切换 1 次」。
         */
        let lastChangeAt = null
        const t = setInterval(() => {
          const at = countdownRef.current?.changeAt
          if (!at) return
          if (at === lastChangeAt) return
          if (Date.now() < at) return
          // 刚跨过切换点：补一次查询，顺便把 lastChangeAt 记住，避免同一段里重复查
          lastChangeAt = at
          queryOffpeak()
        }, 1000)
        return () => clearInterval(t)
      }, [])

      const copy = React.useCallback(async (kind, text) => {
        const ok = await writeClipboard(String(text ?? ''))
        setCopied(ok ? kind : `fail:${kind}`)
        setTimeout(() => setCopied((c) => (c === kind || c === `fail:${kind}` ? null : c)), 2000)
      }, [])

      const applyResult = React.useCallback((data) => {
        if (!data) return
        const p = pickPayload(data)
        // 学到工作区就记下来：后续请求带上它，解析工作区不再依赖会话查询
        const learned = data.workspace ?? p?.workspace
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        setState((s) => ({
          ...s,
          busy: null,
          phase: p?.phase ?? s.phase,
          // 路由把操作结果包在 result 里；这里同时接纳两种形状，并保住任务文件信息
          result: mergeResult(s.result, p),
          error: data.ok === false ? data.error ?? p?.error ?? '执行失败' : null,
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
          setState((s) => ({ ...s, busy: action, error: null }))
          // 带上已学到的工作区：Host 侧 `cwd` 的优先级高于 sessionId
          const data = await callAction(action, { cwd: workspaceRef.current ?? undefined, ...extra }, sidOf())
          applyResult(data)
          return data
        },
        [applyResult, workspaceRef],
      )

      /**
       * 「提交确认」= **一条链**：确认 → 查当前时段 → 估算体量与 token。
       *
       * 用户不该为了看到体量与费用再多点两次；而这三件事本来就是同一步的产物。
       * 原来把「顺手估算」藏在 `run('confirm')` 里面，结果：
       *   · 确认失败时也会往下跑，报出来的是估算的错（用户看不到真正的原因）；
       *   · 时段查询完全没被触发，概览那两行一直停在占位。
       * 现在显式串起来，任一步失败就停在那里。
       */
      const confirmAndEstimate = async () => {
        const data = await run('confirm', { selectedIds: checkedIds, roleOverrides: roles })
        const p = pickPayload(data)
        if (data?.ok === false || p?.ok === false) return
        await run('check_offpeak')
        await run('estimate')
      }

      const refresh = React.useCallback(async () => {
        const data = await callAction('status', { cwd: workspaceRef.current ?? undefined }, sidOf())
        const p = pickPayload(data)
        const learned = data?.workspace ?? p?.workspace
        if (typeof learned === 'string' && learned !== '') workspaceRef.current = learned
        setState((s) => ({
          ...s,
          phase: p?.phase ?? 'idle',
          // status 不带 task：合并保留，避免刷新抹掉刚生成的启动指令
          result: mergeResult(s.result, p),
          error: data.ok === false ? data.error : null,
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
      }, [promptTouched])

      const loadBook = React.useCallback(async () => {
        try {
          // 带上**现读的会话 id**：Host 靠它解析出工作区，成品文件通道才算得出来。
          // （以前这里什么都不带，Host 只能回退内存快照 —— 宿主重启后两个「查看」永远是空的。）
          const sid = sidOf()
          const parts = [`sessionId=${encodeURIComponent(sid ?? '')}`]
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

      const result = state.result ?? {}
      const phase = state.phase
      const busy = state.busy
      const discovery = result.discovery ?? {}
      const inventory = result.inventory
      const estimate = result.estimate
      const offpeak = result.offpeak
      const countdown = result.countdown ?? null
      countdownRef.current = countdown
      /**
       * `result.schedule` 已不再读（v1.6.8）。
       *
       * 定时任务这条线整体移除：最新设计只有 A 立即 / B 保存待执行，
       * `schedule` 动作面板从来不调、`NEW_ACTIONS` 与工具 enum 里也已删掉 ——
       * 上面那条「已安排定时」横幅因此**永远是 null**，是纯残留。
       */
      const pending = result.pending

      const checkedIds = Object.entries(checked)
        .filter(([, v]) => v)
        .map(([k]) => k)
      const confirmed = ['confirmed', 'cost_ready', 'offpeak_decided', 'running', 'deferred', 'done'].includes(phase)

      /** 倒计时基于服务端给的 changeAt，本地每秒重算剩余量。 */
      const liveRemain = countdown?.changeAt ? Math.max(0, countdown.changeAt - Date.now()) : countdown?.remainMs ?? null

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

      const isPeak = offpeak?.isPeak === true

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
       * 清理草稿（阶段①的中间产物）。
       *
       * ⚠️ 面板上的按钮已按用户要求从 ③ 产出撤到 ⚙ 设置（产出区不再显示草稿）。
       * 两段式照旧：第一次不带 `force`，Host 只回报文件清单；用户确认后才带 `force: true` 真删。
       *
       * 定义位置在**视图分支之前** —— 设置视图会提前 return，放在后面会落进 TDZ。
       */
      const removeTempDocs = async () => {
        const first = await run('clear_temp_docs')
        const p = pickPayload(first) ?? {}
        if (p.ok === false) {
          setNotice(`清理草稿：${p.error ?? '失败'}`)
          return
        }
        if (p.needForce === true) {
          const ask =
            typeof globalThis.confirm === 'function'
              ? globalThis.confirm(`草稿目录里还有 ${p.total} 个文件，确认全部删除？`)
              : false
          if (!ask) {
            setNotice(`已取消：草稿目录里还有 ${p.total} 个文件，一个都没有删。`)
            return
          }
          const second = await run('clear_temp_docs', { force: true })
          const q = pickPayload(second) ?? {}
          setNotice(q.ok === false ? `清理草稿：${q.error ?? '失败'}` : (q.next ?? '已清理。'))
          void refresh()
          return
        }
        setNotice(p.next ?? '已清理。')
        void refresh()
      }

      /**
       * 「迁移到库」= **一条链**：`store_init` → `store_import` → `verify_store`。
       *
       * 三步缺一不可，所以合成一次点击（这就是"合并可合并脚本"）：
       *   ① 建库（幂等，已建就跳过）
       *   ② 把 `设定条目/*.txt` 导进去（**只读原文，不改不删**）
       *   ③ 证明「库派生的」与「txt 派生的」是同一份东西
       *
       * 任一步失败就**停在那一步**，报的是那一步的原因 —— 不把建库的错推给导入。
       */
      const migrateToStore = async () => {
        /**
         * ⓪ **先搬目录结构**，再建库。
         *
         * 这一步以前漏了 —— 它只在「检查工作区」里跑。于是「版本迁移」按下去
         * 只迁了库、目录还是旧布局，而低版本警示查的正是目录结构，
         * **用户迁完警告还在**（实测反馈）。
         *
         * 「版本迁移」这个名字就该意味着"把工作区升到当前版本"，结构当然在内。
         */
        setMigrateNote('⓪ 正在把目录结构升到当前版本…')
        await run('prepare_workspace')
        setMigrateNote('① 正在建库…')
        const a = pickPayload(await run('store_init')) ?? {}
        if (a.ok === false) {
          setMigrateNote(`① 建库失败：${a.error ?? '未知原因'}`)
          return
        }
        setMigrateNote('② 正在把条目文档导入库里…')
        const b = pickPayload(await run('store_import')) ?? {}
        /**
         * ⚠️ 迁移里"跳过几个文件"**不是失败**（v1.6.5 修）。
         *
         * 原来 `store_import` 用 `ok: skipped === 0` 表达"不干净"，且不带 `error` ——
         * 于是这里一律 return，用户看到「② 导入未完全成功」，**后面的等价性验证根本不跑**，
         * 而设定其实已经进库了。现在按 `needsAttention` 区分：提醒，但**继续往下走**。
         */
        if (b.ok === false) {
          setMigrateNote(`② 导入失败：${b.error ?? b.text ?? '未知原因'}`)
          void refresh()
          return
        }
        if (b.needsAttention === true) {
          const imported = b.report?.imported ?? 0
          const skipped = b.report?.skipped ?? 0
          setMigrateNote(
            `② 已入库 ${imported} 篇${skipped ? `，跳过 ${skipped} 篇` : ''}（原文一个字都没动）。\n` +
              '跳过的是那几篇有问题的文件 —— 明细在下面的「索引问题」里；修好再点一次「重建索引」即可。',
          )
        }
        setMigrateNote('③ 正在验证「库」与「txt」派生出的是不是同一份东西…')
        const c = pickPayload(await run('verify_store')) ?? {}
        const imported = b.report?.imported ?? 0
        const skipped = b.report?.skipped ?? 0
        setMigrateNote(
          c.ok === true
            ? `✅ 索引重建完成：收录 ${imported} 篇${skipped ? `（跳过 ${skipped}）` : ''}，库与 txt 派生**完全一致**。\n` +
              '目录结构也已升到当前版本；txt 始终是权威源，改设定走写动作，改动会带着「为什么」记进台账。'
            : `⚠ 已收录 ${imported} 篇，但**等价性验证没通过** —— 先别依赖索引读。\n${c.text ?? ''}`,
        )
        // 目录结构变了 → 低版本警示与路径清单都在 **GET 的 products** 里，
        // 所以这里必须重取一次成品通道（`refresh()` 走的是 status，拿的是另一份数据）。
        await loadBook()
        void refresh()
      }

      /** 只跑验证（导入之后想再确认一次时用）。 */
      const verifyStore = async () => {
        setMigrateNote('正在验证…')
        const c = pickPayload(await run('verify_store')) ?? {}
        setMigrateNote(c.text ?? (c.ok === true ? '✅ 等价性通过。' : '✗ 不等价，见上方报告。'))
      }

      /**
       * ⚠️ `setFeature()` 已在 v1.6.10 **删除**。
       *
       * 它调 `set_features` 改这两个开关，而且**从来没有被任何控件调用过**
       * （死代码）。开关现在统一走 `setSetting`（`set_settings`），
       * 与「显示项」同一条路 —— 「同一份状态两个写入口」正是上面那起
       * 「勾了要刷新才变」事故的温床。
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
        const res = await callAction('list_shortdocs', { cwd: workspaceRef.current ?? undefined }, sidOf())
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
        const res = await callAction('read_shortdoc', { fileName, cwd: workspaceRef.current ?? undefined }, sidOf())
        setDocsBusy(false)
        if (res.ok === false) {
          setDocFile(null)
          // 错误可能在两层：路由外壳的 `error`，或它包在 `result.error` 里 —— 都看
          setDocsErr(res.error ?? res.result?.error ?? '读取失败')
          return
        }
        setDocFile(res.result ?? null)
        setDocsErr(null)
      }, [])

      /** 目录树里的第一篇（进入设定集时自动打开它）。 */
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
       * 所以先跑既有的派生链（`merge_docs → export_docs`，零 token、确定性），再重读成品与清单。
       *
       * 注意：这条链**会写文件**（成品/世界书.html 等），因此按钮 title 里写明，
       * 不能藏在一个看起来只读的"刷新"后面还不说明。
       */
      const refreshWorldbook = async () => {
        setDocsBusy(true)
        for (const action of ['merge_docs', 'export_docs']) {
          const data = await run(action)
          const p = pickPayload(data) ?? {}
          if (p.ok === false) {
            setNotice(`${action}：${(p.errors ?? [])[0] ?? p.hint ?? '失败'}`)
            break
          }
          if (p.empty === true) {
            setNotice(p.hint ?? '还没有条目文档。')
            break
          }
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
            title: '按本地条目文档重新生成成品，再重读（会写 成品/世界书.html 等文件）',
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
      const docSelect = h(
        'div',
        { className: 'wb-bar2 wb-bar2Fill' },
        h(
          'select',
          {
            className: 'wb-dirSelect',
            value: docFile?.fileName ?? '',
            disabled: busy !== null || docsBusy,
            title: docsTree?.docsDir ? `设定条目目录：${docsTree.docsDir}` : '设定条目目录',
            onChange: (ev) => {
              const fn = ev.target.value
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
          },
          h(
            'option',
            { value: '' },
            // 用户要求这一项就叫「打开目录」（计数放 title，别塞进标签里占宽度）
            '打开目录',
          ),
          (docsTree?.categories ?? []).map((cat) =>
            h(
              'optgroup',
              { key: `c-${cat.categoryId ?? cat.categoryName}`, label: `${cat.categoryName}（${cat.count}）` },
              cat.sections.flatMap((sec) =>
                sec.entries.map((it) =>
                  h(
                    'option',
                    { key: it.fileName, value: it.fileName },
                    `${sec.sectionName ? `${sec.sectionName}｜` : ''}${it.ok === false ? `⚠ ${it.fileName}` : it.entryName}`,
                  ),
                ),
              ),
            ),
          ),
        ),
      )

      const header = h(
        'div',
        { className: 'wb-bar' },
        // 左对齐：标题。右对齐：刷新 · 世界书 · 思维导图 · 设置（按用户给的顺序）。
        h('span', { className: 'wb-title' }, h('span', { className: 'wb-dot' }), displayName(hostVersion)),
        h('span', { style: { flex: 1 } }),
        h('button', { className: 'wb-btn', disabled: busy !== null, title: '重查工作区状态与成品', onClick: () => void refresh() }, '刷新'),
        h(
          'button',
          {
            className: `wb-btn${view === 'book' ? ' primary' : ''}`,
            disabled: busy !== null,
            title: view === 'book' ? '再点一次返回流程' : '世界书视图：整本 / 以条目查看',
            onClick: () => toggleView('book'),
          },
          '世界书',
        ),
        h(
          'button',
          {
            className: `wb-btn${view === 'map' ? ' primary' : ''}`,
            disabled: busy !== null,
            title: view === 'map' ? '再点一次返回流程' : '在面板里查阅思维导图',
            onClick: () => toggleView('map'),
          },
          '思维导图',
        ),
        h(
          'button',
          {
            className: `wb-btn${view === 'settings' ? ' primary' : ''}`,
            disabled: busy !== null,
            title: view === 'settings' ? '再点一次返回流程' : '索引、校验、提示词、路径、规则',
            onClick: () => toggleView('settings'),
          },
          '设置',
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
       * ⚠️ 这里**只记下老载荷**；真正的取值在下面 `settings` 出来之后算 ——
       * 见「事故记录」那段。
       */
      const features = result.features ?? {}

      /**
       * 工作区设置（v1.5）：面板**每一个设置项**都是它的一个键。
       *
       * 为什么不再用各自的 useState：v1.4 的「显示项」是纯 React state ——
       * 改完一刷新就回去了，用户以为存上了。**能改的东西必须真的存下来。**
       */
      const settings = result.settings ?? {}

      /** 执行概览的两个显示项：**存下来的设置说了算**（默认都显示）。 */
      const showSize = settings.showSize !== false
      const showTokens = settings.showTokens !== false

      /**
       * 两个高级功能开关（v1.4 默认全关；**v1.6.10 修正读取来源**）。
       *
       * ⚠️ **事故记录（用户实测）**：「AI文库」「强制两段式」勾了**要手动刷页面才变**，
       * 而同页的「显示勾选文件总大小 / token 总预期」是即时的。
       *
       * 根因是**同一份状态有两个来源**：
       *   · 显示项读 `settings`（`result.settings`）—— `set_settings` 的**回执里就有 settings**，
       *     所以 `mergeResult` 立刻拿到新值、当帧重渲染；
       *   · 这两个开关读 `result.features` —— 而 **`set_settings` 回执里没有 features**
       *     （它只回 `settings` / `changed` / `rejected`），于是 `mergeResult` 按
       *     "新值没带的键从旧状态继承"的规则**保留了旧 features**，只能等下一次
       *     刷新页面重取 GET。
       *
       * 修法不是"让 set_settings 也回一份 features"（那只是把两个来源继续绑在一起），
       * 而是**让 `settings` 成为唯一来源** —— 它本来就存着这两个键
       * （`setSettings()` 里 `state.settings` 与 `state.features` 是同步写的）。
       * `result.features` 只作老载荷的兜底，不再参与"改动后立刻生效"这条路径。
       */
      const aiLibraryOn = settings.aiLibrary === true || (settings.aiLibrary === undefined && features.aiLibrary === true)
      const forceTwoPhaseOn =
        settings.forceTwoPhase === true || (settings.forceTwoPhase === undefined && features.forceTwoPhase === true)

      /**
       * 写设置。一次可以只写一个键。
       *
       * 回执分三种，**不合并**（合并会把"没生效"说成"已保存"）：
       *   · 有 rejected → 明确说哪些没生效（类型不对 / 不认识的键）
       *   · 有 changed  → 说改了什么
       *   · 都没有      → 说"无变化"，而不是假装成功
       */
      const setSetting = async (patch) => {
        // **整包转发**：不再逐个键维护路由白名单（那个白名单已经漏过三次）
        const r = pickPayload(await run('set_settings', { settings: patch })) ?? {}
        if (r.ok === false) {
          setNotice(`设置：${r.error ?? '保存失败'}`)
          return
        }
        const bad = r.rejected ?? []
        if (bad.length) {
          setNotice(`这几项没生效：${bad.join('、')}`)
          return
        }
        setNotice(`已保存：${(r.changed ?? []).join('、') || '无变化'}`)
      }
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
       * 勾选文件的**汇总口径**（执行概览与设置都要用，所以提到视图分支之前）。
       *
       * 两件事要分清，别混在一个数字里：
       *   · `estFileBytes` —— 勾选**文件本体**的总大小（逐条 stat 出来的，真实值）；
       *   · `estCounts.bytes` —— 含**链接占位**的总大小（网页没法预读，按 40KB/条估算）。
       * token 总预期用 `estCounts.totalTokens`（输入 + 输出），因为它才是这次任务的量级；
       * `estCounts.inputTokens` 只是输入那一半。
       */
      const estItems = Array.isArray(estimate?.items) ? estimate.items : []
      const estCounts = estimate?.counts ?? {}
      const estFileBytes = estItems.reduce((n, it) => n + (it.bytes ?? 0), 0)
      const estFileTokens = estItems.reduce((n, it) => n + (it.tokens ?? 0), 0)
      const estUrlCount = estCounts.urls ?? 0
      const estUrlBytes = estUrlCount * (estimate?.urlPlaceholderBytes ?? 0)

      /**
       * 已确认来源、却没有估算结果时，**自动补一次估算**。
       *
       * 覆盖两种真实情形：
       *   ① 上一轮会话里确认过，但估算没成功（或宿主重启后状态里只有 selection）；
       *   ② `confirm` 之后的自动估算因故失败。
       * 用 ref 去重，最多自动补一次，绝不打转。
       */
      const autoEstimatedRef = React.useState(() => ({ current: false }))[0]
      React.useEffect(() => {
        if (autoEstimatedRef.current) return
        if (!confirmed || estimate) return
        autoEstimatedRef.current = true
        void run('estimate')
      }, [confirmed, estimate, run, autoEstimatedRef])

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
       * 读的是 `大肥鱼工作室/工作区/设定条目/` 下的 txt（权威源）；没有索引库也照读不误。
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
      if (view === 'book' && fileMode) {
        const d = docFile
        const textLines = d?.text ? d.text.split(/\r?\n/) : []

        /**
         * 目录树（「打开目录」才显示）。
         *
         * 数据来自 `list_shortdocs` 服务端算好的 `tree` —— 面板只负责画，
         * 不自己分组排序（那份逻辑在 `test/shortdocs-tree.mjs` 里被钉着，只能有一份）。
         *
         * 版式上刻意做成**一块独立的面板**（边框 + 表头 + 分类横线 + 条目左竖线）：
         * 之前它复用通用列表样式，和正文的弱化文本几乎同质，用户分不清哪是目录、哪是正文，
         * 27 条条目也互相粘在一起认不出来。
         */

        const fileHeader = d
          ? h(
              'div',
              { key: 'fh', className: 'wb-field', style: { marginBottom: '6px' } },
              h('div', { className: 'wb-meta' }, d.relPath ?? d.fileName ?? ''),
              h(
                'div',
                { className: 'wb-toolbar', style: { marginTop: '4px' } },
                h(
                  'button',
                  { className: 'wb-btn', disabled: busy !== null, onClick: () => void openFile(d.file, '打开条目文档') },
                  '用编辑器打开',
                ),
                h(
                  'button',
                  { className: 'wb-btn', disabled: busy !== null, onClick: () => void copy(`docfile:${d.fileName}`, d.file ?? '') },
                  copyLabel(`docfile:${d.fileName}`, '复制路径'),
                ),
              ),
              h(
                'div',
                { className: 'wb-hint' },
                `${d.categoryName ?? ''}${d.sectionPath?.length ? `｜${d.sectionPath.join('｜')}` : ''}` +
                  ` · ${d.lines ?? 0} 行 · ${d.chars ?? 0} 字` +
                  (d.mtime ? ` · 改于 ${String(d.mtime).slice(0, 19)}` : ''),
              ),
            )
          : null

        /**
         * 正文：**按块排版**，不再是一整篇带行号的 `pre`。
         *
         * 为什么改：整篇 `pre` 加上 `52vh` 上限，读一篇长的（比如天使 196 行）
         * 要在一小块区域里滚半天，而且"第几行"混在正文里更花眼。
         * 现在按「条目名 / 子条目 / 字段」分块，行区间收成右上角徽标 —
         * 要改哪块，直接说徽标上那个「第几行到第几行」。
         *
         * 底下仍保留一个折叠的「原文（带行号）」：需要逐字核对时用它。
         */
        const blocks = d ? splitDocBlocks(d.text ?? '') : []

        const body = d
          ? h(
              'div',
              { key: 'body', className: 'wb-fileBody' },
              ...blocks.map((b, i) => renderDocBlock(b, `b${i}`)),
              h(
                Fold,
                { key: 'raw', style: { marginTop: '12px' }, summary: '原文（带行号）—— 需要逐字核对时展开' },
                h(
                  'pre',
                  { className: 'wb-canon', style: { marginTop: '6px', whiteSpace: 'pre-wrap' } },
                  textLines.map((line, i) => `${String(i + 1).padStart(4, ' ')} │ ${line}`).join('\n'),
                ),
              ),
            )
          : h(
              'div',
              { className: 'wb-empty', key: 'empty' },
              docsBusy ? '读取中…' : (docsErr ?? '还没有选中文件。点「打开目录」，在目录里选一个条目。'),
            )

        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          /** 顶部卡片：第一行「返回世界书 / 刷新世界书」，第二行常驻的目录下拉。 */
          h('div', { className: 'wb-topCard' }, viewBar, docSelect),
          /**
           * `wb-fill` = 这个视图**自己滚**，正文区 `flex:1` 吃掉剩余高度。
           * 不加它的话 `.wb-body` 会整体滚动，正文永远只有 `maxHeight` 那么高
           * —— 那正是"只占三分之二"的原因。
           */
          h('div', { className: 'wb-body wb-fill' }, h('div', { className: 'wb-fileView' }, fileHeader, body)),
        )
      }


      if (view === 'book') {
        const sections = worldbook?.sections ?? []
        const entryCount = sections.reduce((n, s) => n + (s.entries?.length ?? 0), 0)
        const wbFiles = products?.worldbook ?? null
        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          /**
           * 顶部卡片在**两个页面都一样**：第一行「查看/返回 · 刷新」，第二行常驻的
           * 「打开目录」下拉（用户要求：没点过设定集也要在）。
           */
          h('div', { className: 'wb-topCard' }, viewBar, docSelect),
          h(
            'div',
            { className: 'wb-body' },
            // 用户要求删掉这一排：「打开世界书.html」「打开预览」以及成品路径。
            // 成品在 ③ 产出的「世界书 → 导出文件」里已经能打开，这里重复一份只是噪音。
            !worldbook
              ? h('div', { className: 'wb-empty' }, '还没有可查看的世界书。', h('br'), '走完流程、agent 撰写正文、脚本校验渲染后，这里会出现内容。')
              : h(
                  'div',
                  null,
                  h('div', { className: 'wb-meta' }, `${worldbook.title ?? ''} · 设定域 ${sections.length} · 条目 ${entryCount}`),
                  sections.map((s, si) =>
                    h(
                      'section',
                      { key: si },
                      h('h3', { className: 'wb-secName' }, s.name ?? `第 ${si + 1} 节`),
                      (s.entries ?? []).map((e, ei) => {
                        // 两套条目模型并存：四段式（名称/简介/详情/来源·引用·AI补充）与四层式（canonical + 引用索引）
                        const fourPart =
                          e.detail !== undefined || e.summary !== undefined || Array.isArray(e.sources)
                        return h(
                          'article',
                          { className: 'wb-entry', key: ei },
                          /**
                           * 整本视图里的条目名**可点** → 切到「只看单文件」并打开对应的 txt。
                           *
                           * 匹配方式：成品里的条目名（`e.title`）与磁盘条目文档的 `entryName` 同名 ——
                           * 因为两者本来就是同一个东西（`# 条目名` 那份条目文档派生出来的）。
                           * 找不到就明说没找到，**不要**静默无反应（v1.6.5 那个坑）。
                           */
                          h(
                            'h4',
                            { className: 'wb-zoneHead' },
                            h(
                              'button',
                              {
                                className: 'wb-secItem',
                                style: { padding: 0, width: 'auto' },
                                disabled: busy !== null,
                                title: '切到「只看单文件」并打开这篇条目文档',
                                onClick: () => {
                                  const title = e.title ?? e.key ?? ''
                                  const pool = (docsTree?.categories ?? []).flatMap((c) =>
                                    c.sections.flatMap((s) => s.entries),
                                  )
                                  const hit = pool.find((it) => it.entryName === title)
                                  if (!hit) {
                                    setNotice(`设定条目目录里没有「${title}」。先点「打开目录」读出目录，或让 agent 写好这篇。`)
                                    return
                                  }
                                  setFileMode(true)
                                  void openDoc(hit.fileName)
                                },
                              },
                              e.title ?? e.key,
                            ),
                          ),
                          h('div', { className: 'wb-meta' }, e.key ?? ''),
                          fourPart
                            ? [
                                e.summary
                                  ? h(
                                      'div',
                                      { className: 'wb-canon', key: 'sum' },
                                      h('span', { className: 'wb-label' }, '简介'),
                                      e.summary,
                                    )
                                  : null,
                                h(
                                  'div',
                                  { className: 'wb-canon', key: 'detail' },
                                  h('span', { className: 'wb-label' }, '详情'),
                                  e.detail ?? '',
                                ),
                                h(
                                  'div',
                                  { className: 'wb-meta', key: 'src' },
                                  `来源 ${(e.sources ?? [])
                                    .map((s2) => s2.title ?? s2.path ?? s2.url ?? '未命名')
                                    .join('、') || '（缺失）'}`,
                                ),
                                (e.quotes ?? []).length
                                  ? h('div', { className: 'wb-meta', key: 'q' }, `引用 ${e.quotes.length} 条`)
                                  : null,
                                (e.aiSupplement ?? []).length
                                  ? h('div', { className: 'wb-meta', key: 'ai' }, `AI 补充 ${e.aiSupplement.length} 条`)
                                  : null,
                              ]
                            : [
                                h(
                                  'div',
                                  { className: 'wb-canon', key: 'canon' },
                                  h('span', { className: 'wb-label' }, '基准 · 来自你的设定'),
                                  e.canonical ?? '',
                                ),
                                h(
                                  'div',
                                  { className: 'wb-meta', key: 'refs' },
                                  `出处 ${(e.canonicalRefs ?? []).join('、') || '（缺失）'}`,
                                ),
                              ],
                        )
                      }),
                    ),
                  ),
                ),
          ),
        )
      }

      /* ------------------------- 思维导图视图 ------------------------- */
      if (view === 'map') {
        const mm = products?.mindmap ?? null
        const tree = mm?.tree ?? null
        const cats = Array.isArray(tree?.categories) ? tree.categories : []
        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          h(
            'div',
            { className: 'wb-body' },
            // 用户要求删掉这一排：「打开导图.html」「打开 .md」以及成品路径。
            // 成品在 ③ 产出的「思维导图 → 导出文件」里已经能打开，这里重复一份只是噪音。
            !tree
              ? h(
                  'div',
                  { className: 'wb-empty' },
                  '还没有可查看的思维导图。',
                  h('br'),
                  '在 ③ 产出点「生成」即可 —— 读条目文档抬头生成，零 token。',
                )
              : h(
                  'div',
                  null,
                  h(
                    'div',
                    { className: 'wb-meta' },
                    `${tree.title ?? '世界书思维导图'} · 大类 ${tree.counts?.categories ?? cats.length} · 子分类 ${
                      tree.counts?.sections ?? '—'
                    } · 条目 ${tree.counts?.entries ?? '—'}${tree.counts?.children ? ` · 子条目 ${tree.counts.children}` : ''}`,
                  ),
                  h(
                    'div',
                    { className: 'wb-tree' },
                    cats.map((cat, ci) =>
                      h(
                        'div',
                        { key: ci },
                        h('div', { className: 'wb-treeCat' }, `${cat.name ?? cat.id ?? ''}（${cat.sections?.length ?? 0} 个子分类）`),
                        (cat.sections ?? []).map((sec, siIndex) =>
                          h(
                            'div',
                            { className: 'wb-treeSec', key: siIndex },
                            h('div', { className: 'wb-name' }, sec.name ?? ''),
                            (sec.entries ?? []).map((e, ei) =>
                              h(
                                'div',
                                { key: ei },
                                h('div', { className: 'wb-treeEntry' }, `· ${e.title ?? e.key ?? ''}`),
                                (e.children ?? []).map((c, ck) =>
                                  h('div', { className: 'wb-treeChild', key: ck }, `└ ${c.title ?? ''}`),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
          ),
        )
      }

      /* ------------------------- 设置视图 ------------------------- */
      /**
       * 设置视图（v1.6.9 **整段重建**）。
       *
       * 为什么重建而不是继续打补丁：之前连续几次「插入 + 补括号」把结构改坏过
       * （后面的卡片整张不渲染，甚至把流程视图删掉）。按台账 §三-⑤ ——
       * 改坏了就回退重做、一次只改一处 —— 这里直接换掉整块。
       *
       * 五张卡（用户给定的顺序，也就是下面 settingsCards 的书写顺序）：
       *   ① 高级设置        —— 四个**可折叠**开关，各自带着它名下的控件
       *   ② 世界书生成提示词
       *   ③ 路径与维护
       *   ④ 版本迁移
       *   ⑤ 工作日志        —— 校验报告 + 本轮增量 + 阶段记录（三合一）
       *
       * ⚠️ 卡片顺序 = 数组顺序（`sortCards` 会核对一次并 console.warn）。
       * 不要再引入 CSS `order`：那条路验不到，见 `sortCards` 的说明。
       */
      if (view === 'settings') {
        const r = result.result

        /* ══ ① 高级设置：四项，各自可折叠，折叠里是"这一项名下的东西" ══ */

        /** 估算与逐文件明细（挂在「显示勾选文件总大小」下）。 */
        const estimateExtra = h(
          Fold,
          { key: 'estFiles', summary: '估算与逐文件明细——点这里展开/收起' },
          estimate
            ? h(
                Fold,
                { key: 'how', summary: '估算口径——点这里展开/收起' },
                h(
                  'div',
                  { className: 'wb-p' },
                  `${estimate.caveat ?? '预计值（启发式估算，非精确计数）。'}\n` +
                    `放大口径：输入 ×${estimate.factors?.inputFactor ?? '—'}，输出 ×${estimate.factors?.outputFactor ?? '—'}；` +
                    `单价（元/百万 token）：输入 ${estimate.cost?.model ?? ''} 低价/高峰，模型口径见 src/estimate.mjs。`,
                ),
              )
            : h(
                'p',
                { className: 'wb-cardHint', style: { margin: '4px 0 0' } },
                '还没有估算结果：在「执行概览」底部点一次「重新估算」即可拿到逐文件明细。',
              ),
          estItems.length > 0
            ? h(
                Fold,
                { key: 'files', style: { marginTop: '4px' }, summary: `逐文件明细（${estItems.length} 个）——点这里展开/收起` },
                h(
                  'div',
                  { className: 'wb-list', style: { marginTop: '6px' } },
                  estItems.map((it) =>
                    h(
                      'div',
                      { className: 'wb-row', key: it.file },
                      h('span', { className: 'wb-name' }, it.file),
                      h('span', { className: 'wb-meta' }, `${fmtBytes(it.bytes)} · ${fmtNum(it.tokens)} token`),
                    ),
                  ),
                ),
                h(
                  'p',
                  { className: 'wb-hint' },
                  `文件本体 ≈ ${fmtBytes(estFileBytes)} / ≈ ${fmtNum(estFileTokens)} token` +
                    (estUrlCount ? `；另有 ${estUrlCount} 条链接按 ${fmtBytes(estUrlBytes)} 占位。` : '。'),
                ),
              )
            : null,
        )

        /** 时段与计费规则（挂在「显示 token 与计费」下）—— 红/绿的判据，真的能改。 */
        const rulesExtra = h(
          'div',
          { className: 'wb-field', key: 'rules' },
          h('span', { className: 'wb-fieldLabel' }, '时段与计费规则'),
          h(
            'p',
            { className: 'wb-cardHint', style: { margin: '2px 0 4px' } },
            '红/绿的判据。留空 = 用插件配置那一份（不是"没有高峰"）。窗口两种写法都认：09:00-12:00 或十进制小时 0.5-8.5。',
          ),
          h(
            'label',
            { className: 'wb-inlineNum', style: { display: 'block', marginTop: '4px' } },
            h('span', null, '高峰窗口'),
            h('input', {
              className: 'wb-input',
              type: 'text',
              placeholder: '例如 09:00-12:00,14:00-18:00',
              value: (settings.peakWindows ?? []).join(','),
              disabled: busy !== null,
              onChange: (ev) => {
                const raw = ev.target.value.trim()
                void setSetting({ peakWindows: raw === '' ? [] : raw.split(',').map((s) => s.trim()).filter(Boolean) })
              },
            }),
          ),
          h(
            'label',
            { className: 'wb-inlineNum', style: { display: 'block', marginTop: '4px' } },
            h('span', null, '低价窗口'),
            h('input', {
              className: 'wb-input',
              type: 'text',
              placeholder: '例如 00:30-08:30（留空用插件配置）',
              value: settings.offpeakWindow ?? '',
              disabled: busy !== null,
              onChange: (ev) => void setSetting({ offpeakWindow: ev.target.value.trim() }),
            }),
          ),
          h(
            'label',
            { className: 'wb-inlineNum', style: { display: 'block', marginTop: '4px' } },
            h('span', null, '节假日'),
            h('input', {
              className: 'wb-input',
              type: 'text',
              placeholder: 'YYYY-MM-DD 逗号分隔（留空用插件配置）',
              value: (settings.holidays ?? []).join(','),
              disabled: busy !== null,
              onChange: (ev) => {
                const raw = ev.target.value.trim()
                void setSetting({ holidays: raw === '' ? [] : raw.split(',').map((s) => s.trim()).filter(Boolean) })
              },
            }),
          ),
          offpeak?.peakWindows
            ? h(
                'p',
                { className: 'wb-cardHint', style: { margin: '6px 0 0' } },
                `当前生效：高峰 ${(offpeak.peakWindows ?? []).map((w) => (Array.isArray(w) ? `${w[0]}-${w[1]}` : String(w))).join(' / ') || '（未设）'} · 现在判定为 ${offpeak.isPeak ? '高峰' : '低价'}`,
              )
            : null,
        )

        /** 单条导出的默认格式（挂在「AI文库」下）。 */
        const exportFormatExtra = h(
          'div',
          { className: 'wb-field', key: 'exportFormat' },
          h('span', { className: 'wb-fieldLabel' }, '单条设定的默认导出格式'),
          h(
            'div',
            { className: 'wb-toolbar', style: { marginTop: '4px' } },
            ...['txt', 'md', 'html', 'json'].map((f) =>
              h(
                'button',
                {
                  key: f,
                  className: `wb-btn${settings.exportFormat === f ? ' primary' : ''}`,
                  disabled: busy !== null,
                  title:
                    f === 'txt'
                      ? '就是熟悉的条目文档长相，社群分享首选'
                      : f === 'md'
                        ? '正文 + 出处清单'
                        : f === 'html'
                          ? '自包含页面 + 修订时间线'
                          : '给别的 AI 吃的数据形态',
                  onClick: () => void setSetting({ exportFormat: f }),
                },
                f,
              ),
            ),
          ),
        )

        /** 分批阈值（挂在「强制两段式」下）。 */
        const batchExtra = h(
          'div',
          { className: 'wb-field', key: 'batch' },
          h('span', { className: 'wb-fieldLabel' }, '分批阈值（token）'),
          h(
            'div',
            { className: 'wb-toolbar', style: { marginTop: '4px' } },
            ...[
              ['batchSuggest', '建议分批', settings.batchSuggest ?? 128000],
              ['batchStrongly', '强烈建议', settings.batchStrongly ?? 300000],
            ].map(([k, label, val]) =>
              h(
                'label',
                { key: k, className: 'wb-inlineNum', title: '超过这个 token 数就' + label },
                h('span', null, label),
                h('input', {
                  className: 'wb-input wb-numInput',
                  type: 'number',
                  min: 1000,
                  step: 1000,
                  value: String(val),
                  disabled: busy !== null,
                  onChange: (ev) => {
                    const n = Number.parseInt(ev.target.value, 10)
                    if (Number.isInteger(n) && n >= 0) void setSetting({ [k]: n })
                  },
                }),
              ),
            ),
          ),
        )

        /** 折叠题右侧的"现在开着什么"，一眼看得出。 */
        const advSummary = [aiLibraryOn ? 'AI文库开' : null, forceTwoPhaseOn ? '两段式强制' : null].filter(Boolean)

        /**
         * 一行设置项的**折叠**容器（v1.6.10，按用户给的结构）：
         *
         * ```
         * 【勾选】设置项名称【下拉】
         *    被折叠的详细设置
         * ```
         *
         * 关键点（用户明确要求的）：**勾选框在外边、一眼可见、随手可勾**；
         * 想调这一项名下的东西，再点开它。
         *
         * ⚠️ 为什么不再用 `Switch` 的 `fold` 形态：那一版把勾选框藏进了折叠体，
         * 收起来时用户只看到一行标题、**勾不到** —— 与"在外边可以勾选他"正好相反。
         *
         * ⚠️ **点勾选框不许顺带展开**：`<summary>` 的默认行为是切换展开，而勾选框
         * 就在 summary 里。React 的合成事件不阻止原生行为，所以这里用 `preventDefault()`
         * ——只挡"展开"这一件事，**不 stopPropagation**，否则 checkbox 的 onChange 也没了。
         */
        /**
         * ⚠️ 详细设置走**参数对象里的 `body`**，**不要**用位置传参
         * （`foldRow({…}, [a, b])` 那种），也**不要把这个键叫 `children`**
         * —— 面板正文组件只允许读 `sessionId` 这一个 prop（有静态检查守着），
         * 解构出一个叫 `children` 的名字会把它误判成"读了未文档化的 slot prop"。
         *
         * 位置传参那个坑也实测踩过：`foldRow({…}, [a, b])` 里的数组**根本没进函数**
         * （`arguments.length` 是 1），折叠体恒为空 —— 表现是"详细设置整块看不到"，
         * 而代码看着完全正常。放进对象里就没有这层歧义。
         */
        const foldRow = ({ label, checked, onToggle, body }) =>
          h(
            'details',
            { className: 'wb-details wb-setRow' },
            h(
              'summary',
              { className: 'wb-setRowHead' },
              h(
                'label',
                { className: 'wb-switch wb-setRowSw', onClick: (ev) => ev.preventDefault() },
                h('input', { type: 'checkbox', checked, onChange: (ev) => onToggle(ev.target.checked) }),
                h('span', { className: 'wb-switchMain' }, h('span', { className: 'wb-switchTitle' }, label)),
              ),
              h('span', { className: 'wb-foldArrow' }, '▾'),
            ),
            /**
             * 详细设置交给 `h()` 自己摊平 —— 不要塞成 `h('div', {...}, bodyArray)`：
             * 那样 `.children` 里会**嵌一层数组**，于是折叠体里的文字在断言眼里等于不存在。
             * （还有一条静态检查：面板正文组件只许读 `sessionId` 这一个 prop，
             *   注释里写字面量的点号属性名也会被它扫到 —— 所以这里不写那个名字。）
             */
            h('div', { className: 'wb-setRowBody' }, body),
          )

        /**
         * 四行：勾选框在**外边**（随时可勾），点开才看到这一项名下的控件。
         * 归属按"这些控件回答的是哪个开关的问题"定：
         * 估算/明细跟着「总大小」、时段判据跟着「token 与计费」、
         * 导出格式跟着「AI文库」、分批阈值跟着「两段式」。
         */
        const featuresCard = h(
          Card,
          {
            key: 'features',
            title: '高级设置',
            hint: '左边勾选框随时可勾；想改这一项名下的东西，点右边箭头展开。默认全关 —— 这些能力大多数人用不上，开了之后 agent 也会看到（写进任务文件）。',
          },
          foldRow({
            label: '显示勾选文件总大小',
            checked: showSize,
            onToggle: (v) => void setSetting({ showSize: v }),
            body: [
              h('span', { className: 'wb-switchDesc' }, '在概览里追加一行「勾选文件总大小」（逐条 stat 的真实值）'),
              estimateExtra,
            ],
          }),
          foldRow({
            label: '显示 token 与计费',
            checked: showTokens,
            onToggle: (v) => void setSetting({ showTokens: v }),
            body: [
              h('span', { className: 'wb-switchDesc' }, '在概览里追加一行「token 总预期」（输入 + 输出）；红/绿的判据也在这一项里。'),
              rulesExtra,
            ],
          }),
          foldRow({
            label: 'AI文库（给外部 AI 的导航包）',
            checked: aiLibraryOn,
            onToggle: (v) => void setSetting({ aiLibrary: v }),
            body: [
              h(
                'span',
                { className: 'wb-switchDesc' },
                '在 大肥鱼工作室/AI文库/ 生成 README + 思维导图.json + 世界书.json + 内容/。把设定交给别的 AI 时，它读一份导航就能定位，不必整目录读 —— 省的是对方的上下文。',
              ),
              exportFormatExtra,
            ],
          }),
          foldRow({
            label: '强制两段式（不许跳过阶段①）',
            checked: forceTwoPhaseOn,
            onToggle: (v) => void setSetting({ forceTwoPhase: v }),
            body: [
              h(
                'span',
                { className: 'wb-switchDesc' },
                '阶段① 先把语料拆成「一个设定一份时间线」的草稿；阶段② 再从草稿里抽出权威条目文档。开着时插件会拦下「直接写条目文档」的做法。',
              ),
              batchExtra,
            ],
          }),
          h(
            'p',
            { className: 'wb-cardHint', style: { marginTop: '8px', marginBottom: 0 } },
            advSummary.length ? `当前开启：${advSummary.join('、')}` : '当前：两个高级功能全部关闭。',
          ),
        )

        /* ══ ② 世界书生成提示词 ══ */
        const promptCard = h(
          Card,
          {
            key: 'prompt',
            title: '世界书生成提示词',
            hint: '留空 = 使用内置默认提示词（Host 侧会回落到默认）。下面的片段点一下就追加到文本框末尾。',
          },
          h(
            'div',
            { className: 'wb-field' },
            h('textarea', {
              className: 'wb-input',
              // 默认值放 placeholder、value 留空 —— 这样用户能真正清空
              placeholder: DEFAULT_PROMPT,
              value: prompt,
              onChange: (ev) => {
                setPromptTouched(true)
                setPrompt(ev.target.value)
              },
            }),
            h(
              'div',
              { className: 'wb-toolbar' },
              h('button', { className: 'wb-btn primary', disabled: busy !== null, onClick: () => void run('prompt', { prompt }) }, busy === 'prompt' ? '保存中…' : '保存'),
              h('button', { className: 'wb-btn', disabled: busy !== null, onClick: () => { setPromptTouched(true); setPrompt(DEFAULT_PROMPT) } }, '填入默认'),
              h('button', { className: 'wb-btn', disabled: busy !== null, onClick: () => { setPromptTouched(true); setPrompt('') } }, '清空'),
              h(
                'button',
                { className: 'wb-btn wb-copyBtn', disabled: busy !== null, onClick: () => void copy(COPY_PROMPT, prompt === '' ? DEFAULT_PROMPT : prompt) },
                copyLabel(COPY_PROMPT, '复制'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'wb-field' },
            h('span', { className: 'wb-fieldLabel' }, '常用片段（点击追加）'),
            h(
              'div',
              { className: 'wb-toolbar' },
              ...PROMPT_SNIPPETS.map(([label, text]) =>
                h(
                  'button',
                  {
                    className: 'wb-btn',
                    key: label,
                    disabled: busy !== null,
                    title: text,
                    onClick: () => {
                      setPromptTouched(true)
                      setPrompt((p) => (p.trim() === '' ? text : `${p.replace(/\s+$/, '')}\n${text}`))
                    },
                  },
                  `+ ${label}`,
                ),
              ),
            ),
          ),
        )

        /* ══ ③ 路径与维护 ══ */
        const pathsCard = h(
          Card,
          {
            key: 'paths',
            title: '路径与维护',
            hint:
              '每一行：复制路径（复制的是**绝对路径**）→ 项目名称 → 相对**工作区**的路径；' +
              '悬停能看绝对路径。以「…/」开头的表示不在当前工作区内（只显示末两段）。',
          },
          h(
            'div',
            { className: 'wb-pathList' },
            ...[
              ['仓库（你的资料）', repoDir],
              ['工作区（agent 的工作区）', products?.workbench ?? null],
              ['设定条目（txt 权威源）', docsDir],
              ['索引与台账（工作区/设定条目.db）', products?.storePath ?? null],
              ['草稿', tempDocsDir],
              ['导出（单条设定 / AI文库）', products?.exportDir ?? null],
              ['工作日志（快照 / 台账 / 归档）', products?.stateDir ?? null],
              ['成品（最终交付）', outDir],
              ['工作室根', studioDir],
            ].map(([name, p]) =>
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
                // 显示：相对**工作区**的路径；悬停给绝对路径
                h('span', { className: 'wb-pathRel', title: p ?? '' }, p ? relPath(p, workspaceRef.current) : '—'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'wb-toolbar', style: { marginTop: '8px' } },
            h('div', { className: 'wb-k' }, '当前阶段'),
            h('div', { className: 'wb-v' }, `${PHASE_LABEL[phase] ?? phase}（${phase}）`),
            h('span', { style: { flex: 1 } }),
            // 「清理草稿」放这里：功能还在，只是不占产出区。
            h(
              'button',
              {
                className: 'wb-btn',
                key: 'clearTemp',
                disabled: busy !== null || !tempDocsDir,
                title: '清空 大肥鱼工作室/工作区/草稿/（非空时会先问一次）',
                onClick: () => void removeTempDocs(),
              },
              '清理草稿',
            ),
          ),
        )

        /* ══ ④ 版本迁移 ══ */
        const storeCard = h(
          Card,
          {
            key: 'store',
            title: '版本迁移',
            hint: '把 `工作区/设定条目/*.txt` 变成一份可查的索引 + 台账（`工作区/设定条目.db`）：哪条设定在哪个文件、第几行，以及每次改动「为什么」。txt 始终是权威源 —— 库可随时重建，删掉也不丢内容。',
          },
          (() => {
            const st = products?.store ?? null
            const info = st?.store ?? null
            const counts = info?.counts ?? null
            const exists = info?.exists === true
            const broken = Boolean(info?.error)
            const migrated = exists && (counts?.entries ?? 0) > 0
            const rows = [
              ['当前读取', broken ? '⚠ 索引打不开 —— 不影响读取，txt 照常' : '设定条目/*.txt（权威源）'],
              ['索引状态', broken ? '⚠ 打不开（可重建）' : migrated ? '已就绪' : '还没建（点下面的按钮）'],
              ['库文件', products?.storePath ?? info?.path ?? '—'],
              [
                '结构版本',
                exists
                  ? `v${info?.schemaVersion ?? '?'}${info?.upgradedFrom ? `（刚从 v${info.upgradedFrom} 升上来）` : ''}`
                  : '（还没建索引）',
              ],
              ['条目 / 子条目 / 修订', counts ? `${counts.entries} / ${counts.children} / ${counts.revisions}` : '—'],
              /**
               * 「迁移问题」：`counts.issues` 面板一直拿得到，却从来没有任何一格显示它
               * —— 又一次「数据在磁盘上、只是没送出来」。只给数字没用，所以配一个明细折叠。
               * 顺带把 `tempDocs`（阶段①台账条数）摆出来：过程可见的最小一格。
               */
              [
                '索引问题',
                counts
                  ? `${counts.issues ?? 0} 项` + ((counts.tempDocs ?? 0) > 0 ? ` · 草稿台账 ${counts.tempDocs} 条` : '')
                  : '—',
              ],
              ['运行时', st ? `${st.nodeVersion} · node:sqlite ${st.sqlite?.ok ? '可用' : `**不可用**（${st.sqlite?.error}）`}` : '—'],
            ]
            return [
              h(
                'div',
                { className: 'wb-kv', key: 'kv' },
                ...rows.flatMap(([k, v]) => [
                  h('div', { className: 'wb-k', key: `k-${k}` }, k),
                  h('div', { className: 'wb-v', key: `v-${k}` }, v),
                ]),
              ),
              h(
                'div',
                { className: 'wb-toolbar', key: 'bar', style: { marginTop: '8px' } },
                h(
                  'button',
                  {
                    className: 'wb-btn primary',
                    disabled: busy !== null || st?.sqlite?.ok === false,
                    title: '从 设定条目/*.txt 重建索引与台账 → 验证「库」与「txt」派生的是同一份东西',
                    onClick: () => void migrateToStore(),
                  },
                  migrated ? '重新索引' : '重建索引',
                ),
                h('button', { className: 'wb-btn', disabled: busy !== null || !exists, onClick: () => void verifyStore() }, '验证等价'),
                h(
                  'button',
                  { className: 'wb-btn', disabled: busy !== null || !studioDir, onClick: () => void openDir(studioDir, '打开工作室') },
                  '打开工作室',
                ),
              ),
              migrateNote
                ? h(
                    'div',
                    { className: migrateNote.startsWith('✅') ? 'wb-ok' : 'wb-cardHint', key: 'note', style: { whiteSpace: 'pre-wrap' } },
                    migrateNote,
                  )
                : null,
              /* 迁移问题明细：光有数字没用，用户要知道是哪几个文件、为什么被跳过 */
              (() => {
                const issues = info?.recentIssues ?? null
                if (!issues || (issues.total ?? 0) === 0) return null
                const rowsShown = issues.rows ?? []
                return h(
                  Fold,
                  { key: 'issues', style: { marginTop: '6px' }, summary: `索引问题明细（共 ${issues.total} 项）—— 点这里展开` },
                  h(
                    'div',
                    { style: { marginTop: '6px' } },
                    ...rowsShown.map((it, i) =>
                      h('div', { className: 'wb-hint', key: i }, `· ${it.fileName ?? '（目录）'}［${it.kind ?? '?'}］${it.message ?? ''}`),
                    ),
                    issues.total > rowsShown.length
                      ? h('p', { className: 'wb-cardHint', key: 'more' }, `…另有 ${issues.total - rowsShown.length} 项（让 agent 跑 store_status 看全）`)
                      : null,
                    h(
                      'p',
                      { className: 'wb-cardHint', key: 'how' },
                      '这些是建立索引时被跳过的文件 —— 原文一个字都没动，修好它们再点一次「重建索引」即可。',
                    ),
                  ),
                )
              })(),
              h(
                'p',
                { className: 'wb-cardHint', key: 'rollback', style: { marginBottom: 0 } },
                '重建索引**只读原文**，不改不删任何 txt；重跑是幂等的。删掉 设定条目.db 也一样用 —— 读的一直是 txt。',
              ),
            ]
          })(),
        )

        /* ══ ⑤ 工作日志 = 问答答疑 + 校验报告 + 本轮增量 + 阶段记录 ══ */
        const QA_CHAT_URL = 'https://chat.deepseek.com/share/z1zvy4t5sswwuy27nm'
        const healthCard = h(
          Card,
          { key: 'health', title: '工作日志' },

          /**
           * 问答答疑（v1.7.26 加，用户指定放在工作日志**最上方**）。
           *
           * 为什么用 `<a>` 而不是按钮 + `window.open`：
           *   面板里的「打开文件」走的是远端文件通道（只收路径），**打不开 URL**；
           *   而 `window.open` 在受限 iframe / 弹窗拦截下会静默失败。
           *   一个真正的链接是最可靠的"在浏览器里打开"—— 它还能被右键、被复制、被中键新开。
           *
           * 同时给一条「复制链接」：万一宿主环境拦了新标签页，用户还能自己粘。
           */
          h(
            'div',
            { className: 'wb-field', key: 'qa', style: { marginBottom: '10px' } },
            h(
              'a',
              {
                className: 'wb-btn primary wb-qaLink',
                href: QA_CHAT_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
                title: `在浏览器里打开官方答疑对话：${QA_CHAT_URL}`,
              },
              '问答答疑（打开官方答疑对话 ↗）',
            ),
            h(
              'button',
              {
                className: 'wb-btn',
                style: { marginLeft: '6px' },
                disabled: busy !== null,
                onClick: () => void copy('qaUrl', QA_CHAT_URL),
              },
              copyLabel('qaUrl', '复制链接'),
            ),
            h(
              'p',
              { className: 'wb-cardHint', style: { margin: '4px 0 0' } },
              '打不开或想自己排查：先看工作区根的 `使用说明.md` —— 它含排错清单（§15），',
              '把相关一节贴给会话里的 agent，它就能按那几步帮你定位。',
            ),
          ),

          /* 短文档校验报告（来自 scan_docs 写出的 短文档索引.json） */
          (() => {
            const d = products?.docs ?? null
            if (!d) {
              return h(
                'p',
                { className: 'wb-cardHint', key: 'nodocs' },
                '还没有校验报告 —— 在 ③ 产出点一次「重新生成」，或让 agent 跑 scan_docs。',
              )
            }
            const bad = (d.errorTotal ?? 0) > 0
            const warn = (d.warningTotal ?? 0) > 0
            const head = bad
              ? `✗ 条目文档校验：${d.errorTotal} 处错误${warn ? ` / ${d.warningTotal} 处提醒` : ''}`
              : warn
                ? `✅ 条目文档校验通过（${d.counts?.files ?? 0} 篇）；另有 ${d.warningTotal} 处提醒`
                : `✅ 条目文档校验通过：${d.counts?.files ?? 0} 篇，无错误无提醒`
            const out = [h('div', { className: bad ? 'wb-warn' : 'wb-ok', key: 'head' }, head)]
            for (const [i, e] of (d.errors ?? []).slice(0, 6).entries()) {
              out.push(h('div', { className: 'wb-err', key: `e${i}`, style: { marginTop: '4px' } }, `· ${e}`))
            }
            if (d.errorTotal > 6) out.push(h('p', { className: 'wb-cardHint', key: 'emore' }, `…另有 ${d.errorTotal - 6} 条错误`))
            if ((d.warnings ?? []).length) {
              out.push(
                h(
                  Fold,
                  { key: 'warns', style: { marginTop: '6px' }, summary: `提醒明细（${d.warningTotal}）—— 点这里展开` },
                  h(
                    'div',
                    { style: { marginTop: '6px' } },
                    ...(d.warnings ?? []).slice(0, 20).map((w, i) => h('div', { className: 'wb-hint', key: i }, `· ${w}`)),
                  ),
                ),
              )
            }
            if ((d.unclassified ?? []).length) {
              out.push(h('p', { className: 'wb-cardHint', key: 'unc' }, `落在「其他」待归类：${d.unclassified.length} 条`))
            }
            if (d.generatedAt) {
              out.push(h('p', { className: 'wb-cardHint', key: 'at' }, `报告时间：${String(d.generatedAt).slice(0, 19)}`))
            }
            return out
          })(),

          /* 本轮增量（原来的独立「工作日志」卡片内容） */
          (() => {
            const snap = products?.snapshot ?? null
            const diffText = products?.diffText ?? ''
            if (!snap && !diffText) {
              return h(
                'p',
                { className: 'wb-cardHint', key: 'none', style: { marginTop: '8px' } },
                '还没有快照 —— 跑一次校验或派生就会生成，之后每轮都能看到「这一轮到底改了什么」。',
              )
            }
            const out = []
            if (snap) {
              out.push(
                h(
                  'div',
                  { className: 'wb-ok', key: 'round', style: { marginTop: '8px' } },
                  `快照第 ${snap.round ?? '?'} 轮 · ${String(snap.at ?? '').slice(0, 19)} · 条目 ${snap.counts?.docs ?? 0} / 子条目 ${snap.counts?.children ?? 0}`,
                ),
              )
            }
            if (diffText) {
              const brief = diffText.split('\n').slice(0, 12).join('\n')
              out.push(
                h(
                  Fold,
                  { key: 'body', style: { marginTop: '6px' }, summary: '本轮改了什么 —— 点这里展开' },
                  h('pre', { className: 'wb-code', style: { marginTop: '6px', whiteSpace: 'pre-wrap' } }, brief),
                ),
              )
              out.push(
                h(
                  'div',
                  { className: 'wb-toolbar', key: 'open', style: { marginTop: '6px' } },
                  h('button', { className: 'wb-btn', disabled: busy !== null, onClick: () => void copy('diffmd', diffText) }, copyLabel('diffmd', '复制对比全文')),
                  h(
                    'button',
                    { className: 'wb-btn', disabled: busy !== null || !studioDir, onClick: () => void openDir(products?.stateDir ?? studioDir, '打开状态目录') },
                    '打开状态目录',
                  ),
                ),
              )
            }
            return out
          })(),

          /* 阶段记录 */
          Array.isArray(result.log) && result.log.length
            ? h(
                'div',
                { key: 'log', className: 'wb-field', style: { marginTop: '10px' } },
                h('span', { className: 'wb-fieldLabel' }, '阶段记录'),
                h(
                  Fold,
                  { summary: `最近 ${result.log.length} 条——点这里展开/收起` },
                  h(
                    'div',
                    { className: 'wb-p' },
                    result.log
                      .slice(-10)
                      .map((l) => `${String(l.at ?? '').slice(11, 19)}  ${PHASE_LABEL[l.phase] ?? l.phase}${fmtLogDetail(l.detail)}`)
                      .join('\n'),
                  ),
                ),
              )
            : null,

          h(
            'p',
            { className: 'wb-cardHint', key: 'renderNote', style: { marginTop: '10px', marginBottom: 0 } },
            '要重出世界书成品，用 ③ 产出的「重新生成」（零 token，脚本派生）。四层式的「校验并渲染」入口已从面板移除 —— 那条路会绕过条目文档链路写 HTML。',
          ),
        )

        const settingsCards = [featuresCard, promptCard, pathsCard, storeCard, healthCard]
        const cards = h('div', { className: 'wb-cards' }, settingsCards)

        return h(
          'div',
          { className: 'wb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          h(
            'div',
            { className: 'wb-body' },
            notice ? h('div', { className: 'wb-warn', key: 'notice' }, notice) : null,
            pending ? h('div', { className: 'wb-ok' }, '已保存为择期执行，已确认的勾选与估算都已保留。') : null,
            cards,
          ),
        )
      }



      /* ------------------------- 流程视图 ------------------------- */
      const zones = []
      if (state.error) zones.push(h('div', { className: 'wb-warn', key: 'err' }, state.error))

      /**
       * 「检查工作区」= 一次把工作区**归位**：建齐目录与模板文件，
       * 并把旧名改名迁移（`资料/`→`大肥鱼仓库/`、`链接.txt`→`链接清单.txt`）。
       * 幂等，不删任何用户文件 —— 所以点几次都安全。
       */
      const checkAndCreate = async () => {
        const data = await run('check_workspace')
        const r = pickPayload(data) ?? {}
        const ready = r.ready === true
        if (!ready) await run('prepare_workspace')
        const created = r.created?.length ?? 0
        const migrated = r.migrated ?? []
        const bits = []
        if (created) bits.push(`新建 ${created} 项`)
        if (migrated.length) bits.push(`改名迁移 ${migrated.length} 项（${migrated.map((m) => m.kind ?? m).join('、')}）`)
        setNotice(bits.length ? `工作区已归位：${bits.join('；')}` : '工作区已归位（全部已就绪，无需新建）。')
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
      const wsReady = phase !== 'idle'
      const listReady = hasInventory
      const confirmedReady = phase === 'confirmed' || phase === 'cost_ready' || phase === 'running' || phase === 'done' || phase === 'deferred'
      const planReady = Boolean(result.decision)
      const flowStep = (label, done, key) => [
        key ? h('span', { className: 'wb-arrow', key: `a-${key}` }, '→') : null,
        h('span', { className: `wb-step${done ? ' done' : ''}`, key }, label),
      ]
      const emptyStep = (label, key) => h('span', { className: 'wb-step', key }, label)

      zones.push(
        h(
          Zone,
          { key: 'prep', title: '① 载入' },
          /**
           * **低版本工作区警示**（红）—— 只在检测到旧结构时出现。
           *
           * 取代了原来那条常驻状态条（`权威源：txt · 校验：还没跑 [详情]`）：
           * 那条把"正常状态"也天天摆着，还带一个会丢上下文的「详情」跳转。
           * 现在改成**只在异常时出声**，而且说的是用户真正需要行动的那件事。
           *
           * 启动时扫一次（Host 的 `readProducts().legacyLayout`），不是每秒轮询。
           */
          legacy?.stale === true
            ? h(
                'div',
                { className: 'wb-legacyWarn' },
                h('span', { className: 'wb-legacyIcon' }, '⚠'),
                h(
                  'span',
                  null,
                  h('strong', null, '这个工作区是低版本的结构'),
                  h(
                    'span',
                    { className: 'wb-legacyWhy' },
                    `检测到 ${legacy.reasons.length} 处旧位置的文件（例如：${legacy.reasons[0]}）。` +
                      '新版会读不到它们 —— 条目文档会显示 0 篇、产出按钮全灰。',
                  ),
                ),
                h('span', { style: { flex: 1 } }),
                h(
                  'button',
                  {
                    className: 'wb-btn primary',
                    disabled: busy !== null,
                    title: '去「设置 → 版本迁移」把工作区升到当前版本',
                    onClick: () => toggleView('settings'),
                  },
                  '去迁移',
                ),
              )
            : null,
          h(
            'div',
            { className: 'wb-flow' },
            h(
              'span',
              { className: 'wb-flowLine' },
              emptyStep('检查工作区', 's1'),
              ...flowStep('打开仓库', wsReady, 's2'),
              ...flowStep('生成清单', listReady, 's3'),
              ...flowStep('提交确认', confirmedReady, 's4'),
            ),
            h(
              'span',
              { className: 'wb-flowLine' },
              h('span', { className: 'wb-step' }, '选择执行方案'),
              ...flowStep('交给 agent', planReady, 's5'),
            ),
          ),
          h(
            'div',
            { className: 'wb-actions wb-three' },
            // 检查工作区 → 跑过之后原地变「打开仓库」（用户指定）
            h(
              'button',
              {
                className: `wb-btn${wsReady ? '' : ' primary'}`,
                disabled: busy !== null,
                title: wsReady ? '打开大肥鱼仓库，把资料放进 投递/' : '缺什么建什么，一次建齐工作区目录',
                onClick: () => (wsReady ? void openDir(repoDir, '打开大肥鱼仓库') : void checkAndCreate()),
              },
              busy === 'check_workspace' || busy === 'prepare_workspace' ? '检查中…' : wsReady ? '打开仓库' : '检查工作区',
            ),
            h(
              'button',
              {
                className: 'wb-btn',
                // 门禁：上一步「打开仓库」没完成就不给生成清单
                disabled: busy !== null || !wsReady,
                title: wsReady ? '扫描仓库，清单直接接在下面，不另开一栏' : '先点「检查工作区」把工作区归位',
                onClick: () => void run('scan_sources'),
              },
              busy === 'scan_sources' ? '扫描中…' : hasInventory ? '重新生成清单' : '生成清单',
            ),
            h(
              'button',
              {
                className: 'wb-btn primary',
                disabled: busy !== null || !hasInventory || checkedIds.length === 0,
                // 角色随确认一起写回来源清单 —— 条目文档的「用户原文」判层靠它
                onClick: () => void confirmAndEstimate(),
                title: '提交勾选 → 自动查询当前时段 → 自动估算体量与 token（一步做完）',
              },
              busy === 'confirm' || busy === 'estimate' ? '提交中…' : '提交确认',
            ),
          ),
          hasInventory
            ? h(
                // 勾选清单**并入**「扫描并生成清单」：紧贴在控件下、有视觉归属，
                // **不另开一栏** —— 但折叠能力要保留（列表可能很长，默认收起不撑面板）。
                'div',
                { className: 'wb-attached' },
                h(
                  Fold,
                  {
                    summary: `点这里展开清单勾选（当前 ${checkedIds.length} / ${inventory.entries.length}，已有 ${
                      inventory.entries.filter((e) => seenMap.get(e.id) === true).length
                    } · 新增 ${inventory.entries.filter((e) => seenMap.get(e.id) === false).length}）`,
                  },
                  /**
                   * 展开后**第一行**是批量操作（v1.7.27 加，用户要求「全选」）。
                   *
                   * 放在折叠体里而不是 summary 里：`<summary>` 里的按钮点一下会**顺带切换收起**，
                   * 要额外 `preventDefault` 才能既不收起又触发 —— 勾选框那里已经打过一次这个补丁，
                   * 没必要让批量操作再冒一次同样的风险。
                   *
                   * 只勾 `selectable !== false` 的项：清单里「无效」条目本来就不允许选中，
                   * 全选跟着跳过它们，否则会造出"选了却不能提交"的怪状态。
                   */
                  h(
                    'div',
                    { className: 'wb-toolbar', style: { marginTop: '6px' } },
                    h(
                      'button',
                      {
                        className: 'wb-btn primary',
                        disabled: busy !== null,
                        title: '勾上清单里所有可选的来源（不可选的会自动跳过）',
                        onClick: () => {
                          const next = {}
                          for (const e of inventory.entries) next[e.id] = e.selectable !== false
                          setChecked(next)
                        },
                      },
                      '全选',
                    ),
                    h(
                      'button',
                      {
                        className: 'wb-btn',
                        disabled: busy !== null,
                        title: '全部取消勾选',
                        /**
                         * ⚠️ 这里是**逐项写成 false**，不是 `setChecked({})`。
                         *
                         * `{}` 依赖"没这个键就等于没勾"的语义，而真实 React 与
                         * 测试桩对 setState 的实现并不一致（桩是合并、React 是替换）——
                         * 桩里 `{}` 合并进旧对象等于**什么都没变**，按钮看着点了不动。
                         * 显式 false 两种语义下都成立，也不依赖"缺键即未选"这个隐含约定。
                         */
                        onClick: () => {
                          const next = {}
                          for (const e of inventory.entries) next[e.id] = false
                          setChecked(next)
                        },
                      },
                      '全不选',
                    ),
                    h(
                      'span',
                      { className: 'wb-meta', style: { marginLeft: '6px' } },
                      `已选 ${checkedIds.length} / ${inventory.entries.length}` +
                        (inventory.entries.some((e) => e.selectable === false)
                          ? `（其中 ${inventory.entries.filter((e) => e.selectable === false).length} 项不可选）`
                          : ''),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'wb-list', style: { marginTop: '6px' } },
                    inventory.entries.map((e) => {
                      const seen = seenMap.get(e.id)
                      return h(
                        'div',
                        { className: 'wb-row', key: e.id },
                        h('input', {
                          type: 'checkbox',
                          checked: checked[e.id] === true,
                          disabled: e.selectable === false,
                          onChange: (ev) => setChecked((c) => ({ ...c, [e.id]: ev.target.checked })),
                        }),
                        // 已有/新增：与引用台账比对的结果（Host 算好，口径见 src/history.mjs keyOf）
                        seen === undefined
                          ? null
                          : h('span', { className: `wb-tag${seen ? '' : ' new'}` }, seen ? '已有' : '新增'),
                        h('span', { className: 'wb-tag' }, e.kind === 'file' ? '文件' : e.kind === 'url' ? '链接' : '无效'),
                        h('span', { className: 'wb-name' }, e.label),
                        // 角色：可改（提交确认时写回来源清单 worldbook.sources.json）。
                        // 条目文档的「用户原文」判层就是按这个角色来的，所以它必须可纠正。
                        e.kind === 'file'
                          ? h(
                              'select',
                              {
                                className: 'wb-select',
                                title: '这条来源的角色 —— 决定它算用户侧还是 AI 侧',
                                value: roles[e.id] ?? e.role ?? e.suspectedRole ?? 'user-material',
                                onChange: (ev) => setRoles((r) => ({ ...r, [e.id]: ev.target.value })),
                              },
                              ROLE_OPTIONS.map(([value, label]) =>
                                h('option', { key: value, value }, label),
                              ),
                            )
                          : e.role ?? e.suspectedRole
                            ? h('span', { className: 'wb-tag' }, e.role ?? e.suspectedRole)
                            : null,
                        h('span', { className: 'wb-meta' }, e.size ?? ''),
                      )
                    }),
                  ),
                  h(
                    'p',
                    { className: 'wb-hint' },
                    '角色可在每行右侧直接改：用户资料 = 用户侧（可以支撑「用户原文」），AI 整理 / 输出 / 推理 = AI 侧。' +
                      '「对话记录」建议在条目文档里写行号（#起-止）以便判层。提交确认会把角色写回来源清单。',
                  ),
                ),
              )
            : null,
        ),
      )

      /**
       * ② 执行概览的**恒定行**（用户要求：这些信息恒定展示，不等确认）。
       *
       * 四行：当前时段 / 下一个时段 / 输入 token / 预计费用 / 体量。
       * · 「当前时段还剩」与「距下一个低价区」已合并为「下一个时段」（按当前时段自动换说法）。
       * · 「本次勾选」已**删除**：它与 ① 里勾选清单的计数是同一件事，重复了。
       * 拿不到数据时**只把值写成占位**，标签恒定 —— 面板不会因为状态变化就"少几行"。
       * 设置里的两个显示项勾上时，这里再加「勾选文件总大小 / token 总预期」。
       */
      const infoRows = []
      infoRows.push(h('div', { className: 'wb-k', key: 'kl' }, '当前时段'))
      infoRows.push(
        h(
          'div',
          { className: 'wb-v', key: 'vl' },
          offpeak
            ? `${offpeak.isPeak ? '⛔ 高峰' : '✅ 低价'}`
            : '（正在查询…）',
        ),
      )
      infoRows.push(h('div', { className: 'wb-k', key: 'k2' }, '下一时段'))
      infoRows.push(
        h(
          'div',
          { className: 'wb-v', key: 'v2' },
          countdown
            ? `${fmtMs(liveRemain)} 后转为${countdown.nextStateLabel ?? '下一时段'}`
            : '（正在查询…）',
        ),
      )
      /**
       * 两个显示项**直接控制已有的两行**（用户指定）。
       *
       * 原来它们是"各追加一行新的"（`勾选文件总大小` / `token 总预期`），于是同一件事
       * 在概览里出现两遍：`体量` 已经是勾选文件的大小，`预期消耗` 已经是 token 量级。
       * 现在「显示勾选文件总大小」管 `体量`、「显示 token 总预期」管 `预期消耗`，
       * 两张额外的行删掉。
       */
      if (showTokens) {
        infoRows.push(h('div', { className: 'wb-k', key: 'k5' }, '预期消耗'))
        infoRows.push(
          h(
            'div',
            { className: 'wb-v', key: 'v5' },
            estimate
              ? `≈ ${fmtNum(estCounts.inputTokens)} token（输入 ≈${fmtNum(estCounts.inputTokens)} + 输出 ≈${fmtNum(estCounts.outputTokens)}）`
              : '—（提交确认后估算）',
          ),
        )
      }
      infoRows.push(h('div', { className: 'wb-k', key: 'k6' }, '价格预期'))
      infoRows.push(
        h(
          'div',
          { className: 'wb-v', key: 'v6' },
          estimate
            ? `低价 ${estimate.cost?.offpeak ?? '—'} 元 / 高峰 ${estimate.cost?.peak ?? '—'} 元`
            : '—',
        ),
      )
      if (showSize) {
        infoRows.push(h('div', { className: 'wb-k', key: 'k7' }, '体量'))
        infoRows.push(
          h(
            'div',
            { className: 'wb-v', key: 'v7' },
            estimate
              ? `${fmtBytes(estFileBytes)} · 来源 ${estCounts.files ?? 0} 文件 / ${estCounts.urls ?? 0} 链接` +
                (estUrlCount ? ` + ${estUrlCount} 条链接按 ${fmtBytes(estUrlBytes)} 占位` : '')
              : '—',
          ),
        )
      }

      /**
       * 「重新估算」（v1.6.5 移到执行概览底部居中）。
       *
       * 用户指定：它属于**概览**，不属于「执行方式」。
       * 理由站得住：它重算的正是概览里那几行数字（体量 / 预期消耗 / 价格预期），
       * 而「执行方式」回答的是另一个问题（现在跑还是等低价）。摆在执行方式那一行时，
       * 它看起来像"第三个选项"，而它其实是对上面那张表的刷新。
       */
      const reEstimateBtn = h(
        'button',
        {
          className: 'wb-btn',
          disabled: busy !== null || !confirmed,
          title: confirmed ? '重新算一遍体量与 token（脚本算，不花 token）' : '先提交确认',
          onClick: () => void run('estimate'),
        },
        busy === 'estimate' ? '估算中…' : '重新估算',
      )

      const infoZone = h(
        Zone,
        { key: 'info', title: '执行概览' },
        h(
          'div',
          { className: 'wb-pairBody' },
          h('div', { className: 'wb-grid' }, infoRows),
          // 「估算口径」已按用户要求**移进设置**（设置 → 逐文件明细）。
          // 理由：它是"这个数字怎么来的"的说明书，看过一次就够，不该占着每天都要看的那一格。
          h('div', { className: 'wb-centerBar', key: 're' }, reEstimateBtn),
        ),
      )

      // ── 两个执行选项（互斥，未选不运行）──
      // 选项一底框随时段变色：高峰红、低价绿；选项二恒为绿。
      const decideZone = h(
        Zone,
        { key: 'decide', title: '执行方式（二选一）' },
        h(
          'div',
          { className: 'wb-pairBody' },
          /* 「重新估算」已移走（→ 执行概览底部居中）。这里只留两个互斥选项。 */
          h(
            'div',
            { className: 'wb-decideRow' },
            h('div', { className: 'wb-decideOpts' },
          /**
           * 执行方案 A / B（用户指定）。
           *
           * **颜色规则**（与 token 无关 —— 面板一分钱都不花）：
           *   绿 = 现在做这一步没有额外代价 ｜ 红 = 现在做要付高峰价。
           *   A「立即执行」：代价 = 当前单价 → 高峰红 / 低谷绿
           *   B「保存待执行文件」：只落文件、不动用 agent、不选价格 → 恒绿
           * 两个绿因此是同一个意思：点它没有额外代价。
           */
          h(
            'label',
            { className: `wb-choice ${isPeak ? 'peak' : 'safe'}` },
            h('input', {
              type: 'radio',
              name: 'decide',
              checked: decision === 'now',
              // 门禁：上一步「提交确认」没完成就不给选执行方式
              disabled: !confirmed,
              onChange: () => setDecision('now'),
            }),
            h(
              'span',
              null,
              h('strong', null, 'A 无视风险请大肥鱼吃饭'),
              h(
                'span',
                { className: 'wb-choiceTone' },
                isPeak ? '立即执行 · 按高峰价计费' : '立即执行 · 已是最低价，没有等的理由',
              ),
            ),
          ),
          h(
            'label',
            { className: 'wb-choice safe' },
            h('input', {
              type: 'radio',
              name: 'decide',
              checked: decision === 'defer',
              disabled: !confirmed,
              onChange: () => setDecision('defer'),
            }),
            h(
              'span',
              null,
              h('strong', null, 'B 暂时没有大白饭'),
              /**
               * ⚠️ 这里原来写的是 '保存待执行文件 · 不会自己跑，回头由你点「生成任务并执行」'（v1.6.8 修）。
               *
               * 那个数字来自 `countdown.changeAt` —— 它的含义是「**当前时段还剩多久**」
               * （跨到下一个高峰/低价的那一刻），跟"什么时候执行"毫无关系。
               * 借过来当期限，就凭空造出一个**不存在的能力**：面板从来唤不醒 agent，
               * 也从来没有"到点自己跑"这回事（选项 C 定时任务在最新设计里已被取消）。
               *
               * 实测症状：低价窗是连续的八天（含节假日）时，那个数字变成
               * 「50 小时 36 分 后自己跑」—— 用户以为排好了定时任务，而什么都不会发生。
               *
               * 现在只说**真实会发生的事**：切成择期执行、落一个待执行文件、**需要你自己回来点**。
               */
              h(
                'span',
                { className: 'wb-choiceTone' },
                '保存待执行文件 · 不会自己跑，回头由你点「生成任务并执行」',
              ),
            ),
          ),
            ),  // 关 wb-decideOpts
          ),
        ),
      )

      // ── ② 执行：上排「概览 | 执行方式」并排，下面只有生成任务与启动 agent ──
      // 其余区块（结果、复制路径）都挪进了 ⚙ 设置。
      const goZone = h(
        Zone,
        { key: 'go', title: '② 执行' },
        h('div', { className: 'wb-pair', key: 'pair' }, infoZone, decideZone),
        // 生成任务 + 两个复制按钮 + 启动 agent：融合成一块，只留必要信息
        h(
          'div',
          { className: 'wb-sub', key: 'exec', style: { marginTop: '8px' } },
          h(
            'div',
            { className: 'wb-actions wb-stack', style: { marginTop: 0 } },
            h(
              'button',
              {
                className: 'wb-btn primary big',
                disabled: busy !== null || !confirmed || !decision,
                onClick: async () => {
                  // 顺序：存提示词 → 生成任务文件+台账 → 按所选方式执行
                  await run('prompt', { prompt })
                  await run('task', { prompt })
                  if (decision === 'now') await run('run', { decision: 'now', ignorePeak: true, prompt })
                  else await run(decision, { prompt })
                },
              },
              busy ? '执行中…' : !confirmed ? '请先提交确认' : !decision ? '请先选择执行方式' : '生成任务并执行',
            ),
            h(
              'div',
              { className: 'wb-tools' },
              h(
                'button',
                {
                  className: 'wb-btn primary',
                  // 门禁：上一步「选择执行方案」没完成就不给复制
                  disabled: busy !== null || !hasTask || !decision,
                  title: !confirmed ? '先提交确认' : !decision ? '先选择执行方案' : '复制执行指令',
                  onClick: () => void copy(COPY_LAUNCH, launchPrompt),
                },
                copyLabel(COPY_LAUNCH, '一键复制执行指令'),
              ),
              h(
                'button',
                { className: 'wb-btn', disabled: busy !== null || !taskMdPath, onClick: () => void copy(COPY_WORKORDER, taskMdPath ?? '') },
                copyLabel(COPY_WORKORDER, '复制文件路径'),
              ),
            ),
          ),
          // 指令全文**不再显示**（用户要求删掉）：面板只留一个复制按钮。
          // 那段文字既占地方，又让人误以为要手工拼指令。
          hasTask ? null : h('p', { className: 'wb-hint' }, '提交确认并选好执行方式后，点上面的按钮生成任务文件。'),
          // 引导只说**下一步做什么**。原来那句「面板唤不醒它，正文只能由它写」是在解释
          // 面板的局限 —— 用户不需要懂这个，他只需要知道点哪里、粘到哪。
          h('p', { className: 'wb-hint' }, '点击一键复制执行指令，粘贴到发送即可'),
        ),
      )
      zones.push(goZone)

      // ── ③ 产出 ──
      // 三行：世界书（打开 / 导出 HTML）、思维导图（生成 / 打开）、条目文档（打开 / 融合预览）。
      // 每行四段：名字 + 短引导 → 按钮 → **一句功能简介（≤20 字）** → 完整路径（弱色，单独一行）。
      // 生成类动作跑完后顺手刷新一次 status，让引导语跟着变。
      /**
       * 产出行（v1.3）：**四行同一套版式**。
       *
       *   名称：无/已生成（左）        拿到产物（右对齐）
       *   一句介绍（左）               重新生成 / 生成文件 / 生成仓库（右对齐）
       *
       * 「拿到产物」永远在上面并做主按钮 —— 那才是用户点这一行的目的；
       * 生成是手段，不是目的。
       */
      const outRow = ({ key, name, done, guide, path, getter, maker }) => {
        const btn = (a, primary) =>
          h(
            'button',
            {
              className: `wb-btn${primary ? ' primary' : ''}`,
              key: a.label,
              disabled: busy !== null || a.disabled === true,
              title: a.disabled === true && a.reason ? a.reason : undefined,
              onClick: a.onClick,
            },
            a.label,
          )
        return h(
          'div',
          { className: 'wb-out', key },
          h(
            'div',
            { className: 'wb-outTitle', key: 'title' },
            `${name}：`,
            h('span', { className: done ? 'st ok' : 'st' }, done ? '已生成' : '无'),
          ),
          btn(getter, done),
          h('div', { className: 'wb-outDesc', key: 'desc' }, guide),
          btn(maker, false),
          path ? h('div', { className: 'wb-outPath', key: 'path' }, path) : null,
        )
      }

      const produce = (action) => async () => {
        const data = await run(action)
        const p = pickPayload(data) ?? {}
        if (p.ok === false) {
          setNotice(`${action}：${(p.errors ?? [])[0] ?? p.hint ?? '失败'}`)
          return false
        }
        if (p.empty === true) {
          setNotice(p.hint ?? '还没有条目文档。')
          return false
        }
        setNotice(p.next ?? `${action} 完成。`)
        void refresh()
        // 返回是否真的产出了东西 —— 调用方据此决定要不要延时打开文件夹
        return true
      }

      /**
       * 「重新生成」= **一条链**：先融合预览（`merge_docs`），再导出成品（`export_docs`）。
       *
       * 这两个动作本来就有先后关系，分两个按钮只会让用户猜「我该点哪个」。
       * 合并成一次点击之后，本地预览与可分享成品一定同时是最新的 —— 不会出现
       * "预览是新的、成品是旧的"这种自相矛盾的状态。
       */
      const regenerateBook = async () => {
        const merged = await produce('merge_docs')()
        const exported = await produce('export_docs')()
        return merged && exported
      }

      /**
       * 条目文档 → 生成文件：把**全库**导成一份只读 txt 快照。
       *
       * 为什么加二次确认（v1.6.4）：
       *   · 它一次写出库里**每一条**设定，之前在产出区是"点一下就全导"，没有回头路；
       *   · 面板其余会写盘的按钮（清草稿、迁移到库）都有确认或明确说明，
       *     只有它没有 —— 同一块面板里两套规矩，用户没法预期。
       *
       * 文案里带上**篇数**与**落点**：用户点之前就该知道会写出多少、写到哪。
       * 总数拿不到（status 还没有 docs 计数）时退回一句不带数字的确认，不假装知道。
       */
      const exportDocsSnapshot = async () => {
        const total = docsCount > 0 ? `库里 ${docsCount} 条设定` : '库里的全部设定'
        const where = docsSnapDir ?? '大肥鱼工作室/导出/设定条目/'
        const ask =
          typeof globalThis.confirm === 'function'
            ? globalThis.confirm(`把${total}导出成只读 txt 快照？\n\n落点：${where}\n\n原有同名文件会被覆盖（改这些文件不会影响 设定条目/ 里的权威源）。`)
            : false
        if (!ask) {
          setNotice('已取消：没有导出任何文件。')
          return
        }
        const data = await run('export_entry', { all: true, format: 'txt' })
        const p = pickPayload(data) ?? {}
        if (p.ok === false) {
          setNotice(`导出条目文档：${(p.errors ?? [])[0] ?? p.error ?? '失败'}`)
          return false
        }
        setNotice(p.next ?? '已导出条目文档快照。')
        void refresh()
        return true
      }

      zones.push(
        h(
          Zone,
          { key: 'out', title: '③ 产出' },
          /**
           * v1.3：四行**同一套版式**（世界书 / 思维导图 / 条目文档 / AI文库）。
           * 每行左边「名称：无/已生成」+ 一句介绍，右边两个右对齐按钮：
           * 上面是「拿到产物」，下面是「重新生成 / 生成文件 / 生成仓库」。
           */
          outRow({
            key: 'book',
            name: '世界书',
            done: bookReady,
            guide: '最终交付物，单文件 HTML，可离线打开、直接分享。',
            path: bookHtmlPath || null,
            getter: {
              label: '导出文件',
              disabled: !bookReady,
              reason: !bookReady ? '尚未生成，先点「重新生成」' : undefined,
              // 优先开成品（成品/世界书.html），没有就开本地预览
              onClick: () => void openFile(outputs.book ? bookHtmlPath : previewPath, '打开世界书'),
            },
            maker: {
              label: '重新生成',
              disabled: docsCount === 0,
              reason: docsCount === 0 ? '条目文档为 0 篇' : undefined,
              // 一条链：融合预览 + 导出成品（两个产物一定同时是最新的）
              onClick: async () => {
                // 脚本写盘后延时 3 秒打开所在文件夹，让用户直接看到成果
                if (await regenerateBook()) openFolderSoon(outDir, '世界书 HTML')
              },
            },
          }),
          outRow({
            key: 'map',
            name: '思维导图',
            done: outputs.mindmap === true,
            guide: '竖版自包含 HTML，另有 .md 与 .json 两种形态。',
            path: mindmapPath || null,
            getter: {
              label: '导出文件',
              disabled: !outputs.mindmap,
              reason: !outputs.mindmap ? '尚未生成，先点「重新生成」' : undefined,
              onClick: () => void openFile(mindmapPath, '打开思维导图'),
            },
            maker: {
              label: '重新生成',
              disabled: docsCount === 0,
              reason: docsCount === 0 ? '条目文档为 0 篇' : undefined,
              onClick: async () => {
                if (await produce('mindmap')()) openFolderSoon(outDir, '思维导图')
              },
            },
          }),
          outRow({
            key: 'docs',
            name: '条目文档',
            done: docsCount > 0,
            guide: '把设定条目导成只读 txt 快照，你打开目录自己取走。一次性导出，不是实时镜像。',
            path: docsSnapDir,
            getter: {
              label: '生成文件',
              disabled: docsCount === 0,
              reason: docsCount === 0 ? '条目文档为 0 篇' : undefined,
              // 走 export_entry(all, txt)：脚本渲染，零 token。
              // 先确认再写 —— 它一次导出全库（见 exportDocsSnapshot 的说明）。
              onClick: async () => {
                if (await exportDocsSnapshot()) openFolderSoon(docsSnapDir, '条目文档快照')
              },
            },
            maker: {
              label: '打开目录',
              disabled: !docsSnapDir,
              reason: docsSnapDir ? undefined : NEED_STATUS,
              onClick: () => void openDir(docsSnapDir, '打开条目文档快照'),
            },
          }),
          outRow({
            key: 'ailib',
            name: 'AI文库',
            done: aiLibDone,
            guide: '给外部 AI 的导航包：先读索引知道去哪找，再只取需要的那几个文件。',
            path: aiLibDir,
            getter: {
              label: '生成仓库',
              disabled: docsCount === 0 || !aiLibraryOn,
              reason: !aiLibraryOn
                ? 'AI文库是高级功能，先在「设置 → 高级功能」里打开'
                : docsCount === 0
                  ? '条目文档为 0 篇'
                  : undefined,
              onClick: async () => {
                if (await produce('export_ai_library')()) openFolderSoon(aiLibDir, 'AI文库')
              },
            },
            maker: {
              label: '打开仓库',
              disabled: !aiLibDone,
              reason: !aiLibDone ? '尚未生成，先点「生成仓库」' : undefined,
              onClick: () => void openDir(aiLibDir, '打开 AI文库'),
            },
          }),
          /**
           * 省 token 提示（v1.7.30）。
           *
           * 实测（404 工作区 332 次模型调用）：最大的一笔浪费是 agent **grep 成品 HTML**
           * （一次 189 KB 结果）和反复 grep 工单。成品是派生的，读它等于让 agent 抄自己。
           * 这条提示放在产出区，因为用户要复制指令时正好在这里。
           */
          h(
            'p',
            { className: 'wb-hint', key: 'tokenTip' },
            '省 token：成品与投影（`成品/*.html`、`工作区/世界书.json`）都是**脚本派生的结果**，别让 agent 读它们 —— ' +
              '一份成品 HTML 就是十万级 token。要查设定，让它用 list_docs / search_docs / read_doc（只回标题/片段/单条）。',
          ),
        ),
      )


      return h(
        'div',
        { className: 'wb-root', ref: rootRef },
        h('style', null, CSS),
        header,
        h('div', { className: 'wb-body' }, notice ? h('div', { className: 'wb-warn', key: 'notice' }, notice) : null, zones),
      )
    }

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
            ctx.slots.register({ name: TAB_SLOT, key: TAB_ID }, WorldbookBody),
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
