// R4-1：面板通道（/api/worldbook）+ 浏览器半包契约。
//
// 面板不走工具，所以这套要分别验两头：
//   ① Host 侧动作：直接调 handlePanelRequest，断言动作表、错误码、core 同源、成品落点；
//   ② 客户端半包：把 client.js 放进假 window.__ModuleLoader__ 里求值，验它注册了页签与两个插槽。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace, docText } from '../support/workspace.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const { handlePanelRequest, PANEL_ACTIONS, decodeSessionDirName } = await load('src/server/index.mjs')
// 任务书口径：设置页的开关改了，这段文字必须跟着变（否则就是"只换了 UI"）
const { settingsContract } = await load('src/panel-settings.mjs')

function panelConfig(ws) {
  return {
    repoDir: '大肥鱼仓库',
    studioDir: '大肥鱼工作室',
    title: '世界观设定书',
    dataDir: ws.dataDir,
    packageDir: ROOT,
    version: '2.1.0',
  }
}

/**
 * 剥掉注释（字符串 / 模板字符串 / 正则字面量原样保留），用于「源码里有没有 JSX」这类扫描。
 *
 * 不能只用正则剥：client.js 的**注释**里就写着 `<Card order={n}>`、`<details>`、`<summary>`、`<a>`，
 * 按「`<` 后跟字母」直接判会误报；而反过来「把反引号里的内容全删」又会把真 JSX 藏掉（源码里模板字符串很多）。
 * 所以按字符扫一遍，区分「代码 / 字符串 / 模板字符串 / 正则字面量 / 注释」，注释替换成空白（块注释保留换行）。
 */
function stripComments(source) {
  const REGEX_AFTER_CHAR = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '^', '~', '<', '>'])
  const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await'])
  const stack = [{ kind: 'code', brace: 0 }]
  let out = ''
  let i = 0
  let prev = '' // 代码态上一个有意义的字符（判断 `/` 是除号还是正则起点）
  let word = '' // 代码态最近一个标识符（`return /re/` 这种要回看前一个词）
  const top = () => stack[stack.length - 1]

  while (i < source.length) {
    const ctx = top()
    const ch = source[i]

    if (ctx.kind === 'string') {
      if (ch === '\\') { out += source.slice(i, i + 2); i += 2; continue }
      out += ch
      i += 1
      if (ch === ctx.quote) stack.pop()
      continue
    }

    if (ctx.kind === 'template') {
      if (ch === '\\') { out += source.slice(i, i + 2); i += 2; continue }
      if (ch === '`') { out += ch; i += 1; stack.pop(); prev = 'x'; word = ''; continue }
      if (ch === '$' && source[i + 1] === '{') { out += '${'; i += 2; stack.push({ kind: 'code', brace: 0 }); prev = '{'; word = ''; continue }
      out += ch
      i += 1
      continue
    }

    // ── 代码态：先处理注释 ──
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n' // 块注释里的换行保留，行号不错位
        i += 1
      }
      i += 2
      out += ' '
      prev = ' '
      word = ''
      continue
    }
    if (ch === '"' || ch === "'") { stack.push({ kind: 'string', quote: ch }); out += ch; i += 1; prev = ''; word = ''; continue }
    if (ch === '`') { stack.push({ kind: 'template' }); out += ch; i += 1; prev = ''; word = ''; continue }
    if (ch === '/' && (prev === '' || REGEX_AFTER_CHAR.has(prev) || REGEX_AFTER_WORD.has(word))) {
      let j = i + 1
      let inClass = false
      let closed = -1
      while (j < source.length) {
        const c = source[j]
        if (c === '\\') { j += 2; continue }
        if (c === '\n') break
        if (inClass) { if (c === ']') inClass = false; j += 1; continue }
        if (c === '[') { inClass = true; j += 1; continue }
        if (c === '/') { closed = j; break }
        j += 1
      }
      if (closed !== -1) {
        j = closed + 1
        while (j < source.length && /[a-z]/i.test(source[j])) j += 1
        out += source.slice(i, j)
        i = j
        prev = 'x'
        word = ''
        continue
      }
    }

    if (ch === '{') ctx.brace += 1
    else if (ch === '}') {
      if (stack.length > 1 && ctx.brace === 0) { stack.pop(); out += ch; i += 1; prev = '}'; word = ''; continue }
      ctx.brace -= 1
    }
    out += ch
    if (!/\s/.test(ch)) {
      if (/[A-Za-z_$0-9]/.test(ch)) word += ch
      else word = ''
      prev = ch
    }
    i += 1
  }
  return out
}

/* ── 渲染烟雾测试的支撑（原先在 _tmp/render-smoke.mjs，一次性脚本不进发布包，故内置）── */

/** 用最小 React 桩求值 client.js，返回正文组件（slots 里 name=sidebar.right.pane.tab 的那个）。 */
function makeRenderHarness(source) {
  let captured = null
  const windowStub = {
    __ModuleLoader__: { load(entry) { captured = entry } },
    localStorage: { getItem: () => null, setItem: () => {} },
  }
  // hook 计数：React 的规则是"同一实例每次渲染 hook 数量/顺序必须一致"，
  // 数量一变就抛错、组件被卸载 → 面板永久黑屏。这里把它变成可断言的东西。
  const hookCounter = { n: 0 }
  const bump = () => {
    hookCounter.n += 1
  }
  const React = {
    /**
     * ⚠️ 必须和真实 React 一样把 children 放进 `props.children`（2026-11-26 修）。
     *
     * 之前桩只给了 `{type, props, children}`，于是 `<Card>…</Card>` / `<Fold>…</Fold>`
     * 这类**读 props.children 的组件**在烟雾里全是空壳 —— 设置页的卡片体、折叠块内容
     * 一条都没被渲染过，守门自然也就看不见"控件变形"。
     */
    createElement: (type, props, ...children) => {
      const flat = children.flat(Infinity)
      const merged = { ...(props ?? {}) }
      if (flat.length > 0) merged.children = flat.length === 1 ? flat[0] : flat
      return { type, props: merged, children: flat }
    },
    useState: (init) => {
      bump()
      return [typeof init === 'function' ? init() : init, () => {}]
    },
    useEffect: () => {
      bump()
    },
    useCallback: (fn) => {
      bump()
      return fn
    },
    useMemo: (fn) => {
      bump()
      return fn()
    },
    useRef: (value) => {
      bump()
      return { current: value }
    },
  }
  const run = new Function('window', 'document', 'fetch', 'localStorage', source)
  run(windowStub, { querySelector: () => null }, () => Promise.resolve({ ok: true, json: async () => ({}) }), windowStub.localStorage)
  const mod = captured.factory((name) => {
    if (name !== 'react') throw new Error(`客户端只许 require('react')，收到 ${name}`)
    return React
  })
  let body = null
  const ctx = {
    effect(fn) { return fn() },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject(_slot, fn) { return fn() },
      register(options, component) { if (options.name === 'sidebar.right.pane.tab') body = component; return () => {} },
    },
  }
  mod.apply(ctx)
  return { body, hookCounter }
}

/**
 * 收集渲染树里的 `<select>` 与 `<details>/<summary>`（2026-11-26：展开方式必须统一）。
 * 面板现在只用 `<details class="wb-dd">` 一种展开方式，触发头是 `summary.wb-ddHead`。
 */
function collectControls(node, out) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) collectControls(child, out)
    return
  }
  if (node.type === 'select') out.selects.push(node)
  if (node.type === 'details') out.details.push(node)
  if (node.type === 'summary') out.summaries.push(node)
  if (node.type === 'textarea') out.textareas.push(node)
  if (node.type === 'input') out.inputs.push(node)
  collectControls(node.children ?? [], out)
}

/**
 * 把函数组件真正展开成元素（最小 React 桩不会自己展开 `<Card>` / `<Fold>`）。
 *
 * 为什么需要：设置页的卡片、折叠块、下拉都是**组件**，不展开的话守门只能看到外层
 * `type=函数` 的节点，卡片/触发头/体一个都查不到 —— 那几条断言会变成空跑。
 */
function expandComponents(node, depth = 0) {
  if (depth > 12) return node
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => expandComponents(child, depth))
  if (typeof node.type === 'function') {
    let rendered = null
    try {
      rendered = node.type(node.props ?? {})
    } catch {
      return node
    }
    return expandComponents(rendered, depth + 1)
  }
  return { ...node, children: (node.children ?? []).map((child) => expandComponents(child, depth)) }
}

/** 走一遍渲染树，收集「undefined 子节点 / 文本里 undefined|NaN / 元素没有 type」。 */
function walkRenderTree(node, where, problems) {
  // null 是合法的"这一格不画"（React 会忽略）；undefined 才是漏了返回值
  if (node === undefined) {
    problems.push(`${where}: undefined 子节点`)
    return
  }
  if (node === null) return
  if (typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') {
    if (String(node).includes('undefined') || String(node).includes('NaN')) problems.push(`${where}: 文本里出现 ${JSON.stringify(String(node).slice(0, 80))}`)
    return
  }
  if (Array.isArray(node)) {
    node.forEach((child, index) => walkRenderTree(child, `${where}[${index}]`, problems))
    return
  }
  if (typeof node !== 'object') return
  if (!node.type) problems.push(`${where}: 元素没有 type`)
  const typeName = typeof node.type === 'function' ? node.type.name || 'anonymous' : String(node.type)
  walkRenderTree(node.children ?? [], `${where}>${typeName}`, problems)
}

/** populated 场景的初始 state：真机上第一帧之后（status 已经填进去）就是这个样子。 */
const RENDER_POPULATED = {
  busy: null,
  error: null,
  phase: 'workspace_ready',
  result: {
    ok: true,
    phase: 'workspace_ready',
    version: '2.1.0',
    workspace: 'D:/ws',
    group: { gid: '00', name: '未分组', dir: '' },
    groups: [
      { gid: '00', name: '未分组', dir: '' },
      { gid: '01', name: '第二卷', dir: '第二卷' },
    ],
    counts: { entries: 2, children: 1, revisions: 3, deleted: 0, relations: 4 },
    /** 面板设置（真机上是 settings.json）：校验卡要靠 strictValidate 才出现 */
    settings: { citeEnabled: true, useUserSource: true, useAiSupplement: true, twoPhase: false, mindmap: true, splitLinks: true, graph: false, evolution: false, strictValidate: true, unrestricted: false, warnings: true, logs: true },
    offpeak: { isPeak: true, changeAt: null, source: 'local' },
    /** 提示词库：四个注入片段（真机上来自 core/prompt 的 PROMPT_TAGS） */
    promptLibrary: {
      defaultPrompt: '默认提示词正文',
      tags: [
        { key: 'injectA', label: '注入A', text: '片段 A 的正文' },
        { key: 'injectB', label: '注入B', text: '片段 B 的正文' },
        { key: 'injectC', label: '注入C', text: '片段 C 的正文' },
        { key: 'injectD', label: '注入D', text: '片段 D 的正文' },
      ],
    },
    docs: { count: 2, errors: 0 },
    outputs: { book: true, preview: false, mindmap: true },
    repo: 'D:/ws/大肥鱼仓库',
    studio: 'D:/ws/大肥鱼工作室',
    docsDir: 'D:/ws/大肥鱼工作室/创作台/设定条目',
    tempDocsDir: 'D:/ws/大肥鱼工作室/创作台/草稿',
    resultsDir: 'D:/ws/大肥鱼工作室/成品',
    resultsBookHtml: 'D:/ws/大肥鱼工作室/成品库/世界书.html',
    resultsMindmap: 'D:/ws/大肥鱼工作室/成品库/世界书思维导图.html',
    previewPath: null,
    features: { read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: false, evolution: false, validate: false },
    featureOrder: ['read', 'search', 'write', 'delete', 'append', 'export', 'mindmap', 'graph', 'evolution', 'validate'],
    settings: {},
    log: [{ at: '2026-11-25T01:00:00.000Z', phase: 'workspace_ready', detail: { files: 2, urls: 0 } }],
    prompt: null,
    validationText: '条目文档校验：2 篇，通过 2 篇，0 篇结构错误',
    // 区域2：已确认来源 + 三种方案里生成出来的任务书
    confirmed: 3,
    fresh: 2,
    historical: 1,
    // 区域2：生成清单时自动算出来的四组数（时段 / 价格 / 体量 / 文件状态）
    offpeak: {
      isPeak: true,
      tone: 'peak',
      nowIso: '2026-11-25T10:00:00+08:00',
      hhmm: '10:00',
      weekdayLabel: '周三',
      remainMs: 7200000,
      changeAt: 1795579200000,
      remainLabel: '2 小时 0 分',
      nextStateLabel: '低价时段',
      headline: '高峰期，还剩 2 小时 0 分',
      canWait: false,
    },
    estimate: {
      caveat: '预计值（启发式）',
      counts: { files: 2, urls: 1, bytes: 41994, baseTokens: 10582, inputTokens: 23281, outputTokens: 6350, totalTokens: 29631 },
      cost: { currency: 'CNY', model: 'deepseek-flash', offpeak: 0.0487, peak: 0.0974, peakMultiplier: 2 },
      factors: { inputFactor: 2.2, outputFactor: 0.6 },
    },
    fileStatus: { total: 3, fresh: 2, historical: 1, files: 2, urls: 1, currentGroupTotal: 2 },
    settings: { warnings: true, logs: true, autoOpen: true },
    // 区域2 的状态区：面板状态由 busy 现算，这里给"客观进度 + 里程碑"
    progress: {
      ok: true,
      headline: 'agent 正在写条目',
      writing: true,
      confirmed: 3,
      counts: { entries: 2, revisions: 5 },
      lastWriteAt: '2026-11-25T02:59:00.000Z',
      productAt: null,
      hasInventory: true,
      milestones: [
        { key: 'workspace', label: '工作区就绪', state: 'done' },
        { key: 'inventory', label: '清单已生成（3 项）', state: 'done' },
        { key: 'confirm', label: '来源已确认（3 项）', state: 'done' },
        { key: 'write', label: '条目 2 篇', state: 'active' },
        { key: 'write-now', label: 'agent 正在写条目（5 秒前还在写）', state: 'active' },
        { key: 'export', label: '导出成品', state: 'pending' },
      ],
      reported: [{ at: '2026-11-25T02:58:00.000Z', label: 'agent 正在阅读文件' }],
      progressPath: '大肥鱼工作室/创作台/工作日志/进度.json',
    },
    instruction: '# 世界书任务书 · 全量运行\n\n## 来源清单\n- [user-material] 大肥鱼仓库/投递/稿子.txt',
    taskPath: '大肥鱼工作室/任务书.md',
    // 区域1：按组分节的清单（含「引用 N 次 / 被 M 条设定引用 / 新增·历史」）
    inventory: {
      generatedAt: '2026-11-25T01:00:00.000Z',
      counts: { files: 2, urls: 1, invalid: 0, fresh: 2, historical: 1 },
      groups: [
        {
          gid: '00',
          name: '未分组',
          newCount: 1,
          historyCount: 0,
          entries: [
            { id: 'file:/ws/大肥鱼仓库/投递/稿子.txt', kind: 'file', label: '稿子.txt', relPath: '大肥鱼仓库/投递/稿子.txt', bytes: 1234, size: '1.2 KB', role: 'user-material', status: 'new', times: 0, refEntries: 0, refLocators: 0, checked: true, selectable: true },
          ],
        },
        {
          gid: '01',
          name: '第二卷',
          newCount: 1,
          historyCount: 1,
          entries: [
            { id: 'file:/ws/大肥鱼仓库/投递/卷二.txt', kind: 'file', label: '卷二.txt', relPath: '大肥鱼仓库/投递/卷二.txt', bytes: 2048, size: '2.0 KB', role: 'user-material', status: 'history', times: 3, refEntries: 2, refLocators: 3, checked: true, selectable: true },
            { id: 'url:https://chat.deepseek.com/share/abc', kind: 'url', label: 'https://chat.deepseek.com/share/abc', role: 'share', status: 'new', times: 0, refEntries: 0, refLocators: 0, checked: true, selectable: true },
          ],
        },
      ],
      entries: [],
    },
  },
}

const VIEW_NEEDLE = "const [view, setView] = React.useState('flow')"
const STATE_NEEDLE = "React.useState({ busy: null, error: null, phase: 'idle', result: null })"
/** 清单默认收起、快速打开窗口默认关 —— populated 场景要强制打开，否则区域1 的行/分节根本没渲染过。 */
const INVENTORY_NEEDLE = 'const [inventoryOpen, setInventoryOpen] = React.useState(false)'
const DOCS_NEEDLE = 'const [docsQuickOpen, setDocsQuickOpen] = React.useState(false)'
/** 悬浮导入面板默认关着；populated 场景要打开，否则浮层一次都没渲染过。 */
const IMPORT_NEEDLE = 'const [importOpen, setImportOpen] = React.useState(false)'

/**
 * 把一个场景渲染一遍，返回去重后的问题列表（空 = 干净）。
 *
 * 探针字面量找不到 → 直接算问题（**不许静默跳过**）：源码里 `useState('flow')` 这种
 * 字面量一变，烟雾测试就会白跑，所以先把它钉住。
 */
function renderScenario(source, { scenario, view }) {
  if (!source.includes(VIEW_NEEDLE)) return ['找不到 view 的 useState 字面量，渲染烟雾需要更新']
  if (!source.includes(STATE_NEEDLE)) return ['找不到初始 state 字面量，渲染烟雾需要更新']
  let patched = source.replace(VIEW_NEEDLE, `const [view, setView] = React.useState('${view}')`)
  if (scenario === 'populated') {
    patched = patched.replace(STATE_NEEDLE, `React.useState(${JSON.stringify(RENDER_POPULATED)})`)
    if (!patched.includes(INVENTORY_NEEDLE)) return ['找不到 inventoryOpen 的 useState 字面量，渲染烟雾需要更新']
    if (!patched.includes(DOCS_NEEDLE)) return ['找不到 docsQuickOpen 的 useState 字面量，渲染烟雾需要更新']
    if (!patched.includes(IMPORT_NEEDLE)) return ['找不到 importOpen 的 useState 字面量，渲染烟雾需要更新']
    patched = patched
      .replace(INVENTORY_NEEDLE, 'const [inventoryOpen, setInventoryOpen] = React.useState(true)')
      .replace(DOCS_NEEDLE, 'const [docsQuickOpen, setDocsQuickOpen] = React.useState(true)')
      .replace(IMPORT_NEEDLE, 'const [importOpen, setImportOpen] = React.useState(true)')
  }
  const harness = makeRenderHarness(patched)
  const body = harness.body
  const empty = { selects: [], details: [], summaries: [], textareas: [], inputs: [] }
  if (typeof body !== 'function') return { problems: ['没抓到正文组件（slots.register 的 name 变了）'], hookCount: 0, ...empty }
  const problems = []
  const controls = { selects: [], details: [], summaries: [], textareas: [], inputs: [] }
  try {
    const tree = body({ sessionId: 'sess-smoke' })
    /**
     * hook 数只能量**主组件那一次渲染**：下面的 `expandComponents()` 会手动调用子组件
     * （Card / Fold / WbDropdown），它们各自也会调 useState，会把这个计数撑大 ——
     * 而黑屏守门比较的是"四个视图的主组件 hook 数"，被污染就成了假警报。
     */
    const hooksAtRender = harness.hookCounter.n
    walkRenderTree(tree, `${scenario}/${view}`, problems)
    // 组件要展开后才看得到卡片/触发头/下拉这些内部结构
    collectControls(expandComponents(tree), controls)
    harness.hookCounter.n = hooksAtRender
  } catch (error) {
    problems.push(`渲染抛错：${error?.message}`)
  }
  return { problems: [...new Set(problems)], hookCount: harness.hookCounter.n, ...controls }
}

export const suite = {
  name: 'r4/面板通道与客户端契约',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── Host 侧动作 ─────────────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel' })
      try {
        const config = panelConfig(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { ...body, cwd: ws.cwd, sessionId: ws.sessionId }, config })

        t.eq((await post({ action: 'nope' })).body.code, 'INVALID_CONTENT', '未知动作 → INVALID_CONTENT')
        t.eq(PANEL_ACTIONS.length, 13, '动作表 13 条（revisions + migrate + catalog）')
    t.includes(PANEL_ACTIONS, 'revisions', '修订时间线是面板动作之一')
    t.includes(PANEL_ACTIONS, 'migrate', '「版本迁移」是面板动作之一')

        const status = await post({ action: 'status' })
        t.eq(status.status, 200, 'status 走通')
        t.eq(status.body.ok, true, 'status ok')
        t.eq(status.body.data.version, '2.1.0', '版本从 package.json 现读')
        t.eq(status.body.data.group.gid, '00', '默认组 00')
        t.ok(status.body.data.features.read === true, 'features 默认 read 开')
        t.ok(status.body.data.paths.docs.endsWith('设定条目'), '回执里给出 docs 路径')
        t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '创作台')), '工作区目录齐备')

        // 写入走的是与工具同一个 core：带 reason / baseRev 规则、台账落库
        const created = await post({
          action: 'write',
          mode: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '面板写入',
        })
        t.eq(created.body.ok, true, '面板新建条目成功')
        t.ok(created.body.data.sid, '回 sid')
        t.eq(created.body.data.rev, 1, '新建 rev=1')

        const list = await post({ action: 'list' })
        t.eq(list.body.data.rows.map((row) => row.name), ['天使'], 'list 回一条')

        const read = await post({ action: 'read', sid: created.body.data.sid })
        t.eq(read.body.ok, true, 'read 成功')
        t.match(read.body.data.watermark, /^<!-- 天使 · /, 'read 回 watermark 字段（与工具同源）')
    t.eq(String(read.body.data.markdown).startsWith('<!--'), false, 'read 的 markdown 是干净正文（水印不再混进正文）')

        const noRev = await post({ action: 'write', mode: 'update', sid: created.body.data.sid, markdown: docText({ title: '天使', detail: 'x' }), reason: '缺 baseRev' })
        t.eq(noRev.body.code, 'REV_CONFLICT', '面板同样强制 baseRev（与工具同源）')

        const okRev = await post({ action: 'write', mode: 'update', sid: created.body.data.sid, baseRev: 1, markdown: docText({ title: '天使', detail: '面板改过。' }), reason: '面板改' })
        t.eq(okRev.body.data.rev, 2, '带 baseRev 改成功，rev=2')

        const exported = await post({ action: 'export', kind: 'book', format: 'html' })
        t.eq(exported.body.ok, true, '面板导出成功')
        t.eq(exported.body.data.path, '大肥鱼工作室/成品库/世界书.html', '导出落到 成品/')
        t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '成品库', '世界书.html')), '成品真的在盘上')

        const mindmap = await post({ action: 'export', kind: 'mindmap', format: 'html' })
        t.eq(mindmap.body.ok, true, '导图导出成功')

        const outside = await post({ action: 'export', kind: 'book', format: 'html', outDir: '../外面' })
        t.eq(outside.body.code, 'INVALID_NAME', 'outDir 越界被拒（禁止事项 16）')

        const features = await post({ action: 'features', patch: { graph: true } })
        t.eq(features.body.data.features.graph, true, '面板能开 graph 开关（2.0 时代只有工具能做）')
        const back = await post({ action: 'features', patch: { graph: false } })
        t.eq(back.body.data.features.graph, false, '也能关')

        /* ── 2026-11-26 新开关：引用总闸 / 链接拆解 / 放开限制 ──
         * 这三个是设置页新长的，必须有真后端：能被 settings 接受、能落到 features、
         * 关掉引用总闸时任务书口径必须跟着改（不是只换个 UI）。 */
        const citeOff = await post({ action: 'settings', patch: { citeEnabled: false } })
        t.eq(citeOff.body.data.settings.citeEnabled, false, '「开启引用」总闸可关')
        t.includes(citeOff.body.data.changed, 'citeEnabled', '改动如实回执')

        const splitOff = await post({ action: 'settings', patch: { splitLinks: false } })
        t.eq(splitOff.body.data.settings.splitLinks, false, '「链接拆解」可关（关=只本地保存）')

        const unrestricted = await post({ action: 'settings', patch: { unrestricted: true } })
        t.eq(unrestricted.body.data.settings.unrestricted, true, '「放开限制」可开')
        t.eq(unrestricted.body.data.features?.unrestricted, true, '放开限制会同步到 features（agent 那边读得到）')

        const contractOff = settingsContract({ citeEnabled: false, useUserSource: true, useAiSupplement: true })
        t.ok(contractOff.some((line) => line.includes('不要求')), '引用总闸关掉 → 任务书说不要求溯源')
        const contractOn = settingsContract({ citeEnabled: true, useUserSource: true, useAiSupplement: true })
        t.ok(contractOn.some((line) => line.includes('要求') && line.includes('定位符')), '总闸打开 → 恢复溯源要求')
        const contractFree = settingsContract({ unrestricted: true })
        t.ok(contractFree.some((line) => line.includes('放开限制')), '放开限制会写进任务书口径')

        /* 版本迁移：新工作区没有 设定条目 文本 → 必须明确报「前置不满足」，且不写坏东西 */
        const migrateDry = await post({ action: 'migrate', dryRun: true })
        t.eq(migrateDry.body.ok, true, '迁移动作有回执（不抛）')
        t.ok(Array.isArray(migrateDry.body.data.lines), '迁移回执带日志行')
        t.ok(migrateDry.body.data.lines.length > 0, '演练至少有一行日志')
        t.eq(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '创作台', '设定条目', '设定条目.db')), false, '演练不写库文件')

        // 软删必须赶在切组之前：条目建在组 00，`groups bind 01` 之后拿组 00 的 sid 去删就是越组
        // （core 回 NOT_FOUND，看着像「面板删不了」）。删除前那次 update 已把 rev 推到 2。
        const deleted = await post({ action: 'delete', sid: created.body.data.sid, baseRev: 2, reason: '面板删' })
        t.eq(deleted.body.ok, true, '面板能软删')

        const groups = await post({ action: 'groups', create: '第二卷' })
        t.eq(groups.body.data.created.gid, '01', '面板能建组')
        const bound = await post({ action: 'groups', bind: '01' })
        t.eq(bound.body.ok, true, '面板能绑组（D-25：绑定只由面板写）')
        const status2 = await post({ action: 'status' })
        t.eq(status2.body.data.group.gid, '01', '绑组后 status 跟着变')

        // 只读通道不许写
        const getWrite = await handlePanelRequest({ method: 'GET', body: { action: 'write', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(getWrite.body.code, 'INVALID_CONTENT', 'GET 通道拒绝写动作（只读）')
        const getStatus = await handlePanelRequest({ method: 'GET', body: { action: 'status', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(getStatus.body.ok, true, 'GET 通道可以取 status')

        /**
         * 回归（用户实测看到红字「面板请求缺少 action。」）：
         * 某些宿主/中间层会往注册过的路由发"探测式 POST"（空 body）。
         * 这种请求没危险也没意义 —— 当只读快照回就行，不该在面板上挂一条错误。
         */
        const postNoAction = await handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(postNoAction.body.ok, true, 'POST 没有 action 也当只读快照（不弹红字）')
        t.eq(postNoAction.body.route, 'api/worldbook', '无 action 的 POST 回的是快照')
        const postUnknown = await handlePanelRequest({ method: 'POST', body: { action: 'nope', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(postUnknown.body.code, 'INVALID_CONTENT', '有 action 但不认识 → 仍然报错（别把真错也吞掉）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 会话 → 工作区解析（干净工作区：只有默认组 00）───── */
    //
    // 这几条必须在**还没建第二个组**的工作区里跑：假会话 `sess-A` 没有绑定组，
    // 单组世界里 core 会 autoBind 默认组 00；一旦工作区里已经有 00 和第二卷两个组，
    // core 就只剩 GROUP_REQUIRED（403），看着像「sessionId 解析不到工作区」，其实是另一个人设。
    // 所以这里单开一个干净工作区，验的才是「sessionId → sessions 服务 → cwd」这条链。
    {
      const ws = await makeWorkspace({ name: 'panel-session' })
      try {
        const config = panelConfig(ws)

        // ① 会话解析（最可靠）
        const fakeSessions = { async get(id) { return id === 'sess-A' ? { header: { cwd: ws.cwd } } : null } }
        const bySession = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A' }, config, sessions: fakeSessions })
        t.eq(bySession.body.ok, true, 'sessionId 能解析到工作区（sessions 服务）')
        t.eq(bySession.body.data.workspaceSource, 'session', '来源标注为 session（不是客户端缓存）')
        t.eq(bySession.body.data.sessionId, 'sess-A', '回执回显 sessionId')

        // ② 会话登记表（2.0 的第 3 级）：sessions 服务这次拿不到，但这条会话登记过 → 仍能站起来
        const deadSessions = { async get() { return null } }
        const byMemo = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A' }, config, sessions: deadSessions })
        t.eq(byMemo.body.ok, true, 'sessions 服务失手时，会话登记表兜得住（2.0 同款设计）')
        t.eq(byMemo.body.data.workspaceSource, 'session-memo', '来源标注为 session-memo')

        // ②' 顺序守卫：会话服务**必须有最高优先级**，不能被登记表里的旧值压住
        //     （2026-11-26 自查：先前登记表排在会话之前，换工作区后仍用旧目录且看不出异常）
        //     注意：候选目录还必须"像世界书工作区"（有 大肥鱼仓库/）—— 否则会被判成空壳目录跳过
        const otherCwd = path.join(ws.cwd, '世界书工作区-另一个')
        fs.mkdirSync(path.join(otherCwd, '大肥鱼仓库'), { recursive: true })
        const movedSessions = { async get() { return { header: { cwd: otherCwd } } } }
        const byMoved = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A' }, config, sessions: movedSessions })
        t.eq(byMoved.body.data.workspace, otherCwd, '会话说了新目录就用新目录（不被登记表旧值压住）')
        t.eq(byMoved.body.data.workspaceSource, 'session', '来源仍是 session（权威）')

        /* ── 2026-11-27 用户裁决：**会话工作区就是唯一真相** ──
         * 插件的工作目录 = 这个会话挂在哪个目录，产物就属于哪个目录；
         * 旁边的另一个工作区（哪怕语料更多）不允许自动抢。缺骨架就让「检查工作区」在这里建。
         * 这两条是反向守门：以前那种"看起来像不像 / 去下一层找更像的"已被明确否掉。 */
        const shellRoot = path.join(ws.cwd, 'shell-root')
        fs.mkdirSync(path.join(shellRoot, '大肥鱼工作室', '创作台'), { recursive: true })
        fs.writeFileSync(path.join(shellRoot, '大肥鱼工作室', '创作台', '设定条目.db'), '')
        const shellSessions = { async get() { return { header: { cwd: shellRoot } } } }
        const byShell = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A' }, config, sessions: shellSessions })
        t.eq(byShell.body.data.workspace, shellRoot, '空壳目录也照用（会话在哪儿，产物就在哪儿）')
        t.eq(byShell.body.data.workspaceSource, 'session', '来源为 session（不因为"看着不像"就换）')

        // 会话目录下还有另一个"更像工作区"的子目录 → **不许**自动跳过去
        const parentOnly = path.join(ws.cwd, 'parent-only')
        fs.mkdirSync(parentOnly, { recursive: true })
        const childWs = path.join(parentOnly, '另一个工作区')
        fs.mkdirSync(path.join(childWs, '大肥鱼仓库'), { recursive: true })
        const childConfig = { ...config, dataDir: path.join(ws.dataDir, 'child-profile') }
        const childSessions = { async get() { return { header: { cwd: parentOnly } } } }
        const byChild = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-child' }, config: childConfig, sessions: childSessions })
        t.eq(byChild.body.data.workspace, parentOnly, '不因为下一层有"更像的目录"就跳过去（会话目录优先）')
        t.eq(byChild.body.data.workspaceSource, 'session', '来源仍是 session')

        // ③ 「不猜」契约：换一个**从没对齐过**的 profile，没 cwd + 会话查不到 → 必须报错
        const freshConfig = { ...config, dataDir: path.join(ws.dataDir, 'fresh-profile') }
        const unknownSession = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: '不存在' }, config: freshConfig, sessions: deadSessions })
        t.eq(unknownSession.body.code, 'WORKSPACE_UNRESOLVED', '从没对齐过 + 会话查不到 → WORKSPACE_UNRESOLVED（不猜）')
        t.eq(unknownSession.body.data.sessionsService, true, '诊断里写明 sessions 服务在不在')
        t.eq(Array.isArray(unknownSession.body.data.candidates), true, '诊断里给候选目录（可能为空）')
        t.eq(unknownSession.status, 400, 'HTTP 400（不是 200 的空数据）')

        const badCwd = await handlePanelRequest({ method: 'POST', body: { action: 'status', cwd: path.join(ws.cwd, '不存在') }, config: freshConfig })
        t.eq(badCwd.body.code, 'WORKSPACE_UNRESOLVED', '不存在的目录不算工作区')

        // ④ 显式 cwd 优先，且**上一次对齐的目录**可以沿用（2.0 的 lastBuiltWorkspace）
        const byExplicit = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A', cwd: ws.cwd, cwdExplicit: true }, config, sessions: fakeSessions })
        t.eq(byExplicit.body.data.workspaceSource, 'explicit', '用户显式选择优先于 sessions')
        const freshSessionId = 'sess-never-seen'
        const afterPick = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: freshSessionId }, config, sessions: deadSessions })
        t.eq(afterPick.body.ok, true, '本 profile 对齐过之后：会话解析失效也能站起来（2026-11-26 的回归守门）')
        t.eq(afterPick.body.data.workspaceSource, 'last-built', '来源标注为 last-built（2.0 的 lastBuiltWorkspace）')
        t.ok((afterPick.body.warnings ?? []).some((warning) => warning.code === 'WORKSPACE_INFERRED'), '回执带 WORKSPACE_INFERRED 告警（说清是按上次对齐的目录推的）')
        // 显式 cwd 也接受 GET 那种字符串形式（`cwdExplicit=1`）
        const byQuery = await handlePanelRequest({ method: 'GET', body: { action: 'status', cwd: ws.cwd, cwdExplicit: '1' }, config })
        t.eq(byQuery.body.data.workspaceSource, 'explicit', 'GET 的 cwdExplicit=1 也认（面板 GET 快照带的就是字符串）')

        // 手填路径的常见脏输入：带引号 / 行尾空格（从资源管理器复制就是这样）
        const quoted = await handlePanelRequest({ method: 'POST', body: { action: 'status', cwd: `"${ws.cwd}"  ` }, config: freshConfig })
        t.eq(quoted.body.ok, true, '带引号与行尾空格的路径也能认（2026-11-26 手填路径容错）')
        t.eq(quoted.body.data.workspaceSource, 'client-cache', '按面板缓存的 cwd 解析')

        /* 诊断流水：宿主日志不落盘，所以每条面板请求写一行到 dataDir */
        const diagFile = path.join(freshConfig.dataDir, 'panel-diagnostics.jsonl')
        t.eq(fs.existsSync(diagFile), true, '面板请求写诊断流水（panel-diagnostics.jsonl）')
        const diagLines = fs.readFileSync(diagFile, 'utf8').trim().split('\n').filter(Boolean)
        t.ok(diagLines.length >= 2, '流水里有多条记录')
        const lastDiag = JSON.parse(diagLines.at(-1))
        t.eq(lastDiag.action, 'status', '流水记了动作名')
        t.eq(lastDiag.workspaceSource, 'client-cache', '流水记了工作区来源（排障关键字段）')
        t.includes(lastDiag.workspace, 'panel-session', '流水记了解析到的目录')
        // 失败也必须留痕（这正是"定位不到工作区"要查的那条）
        const failedDiag = diagLines.map((line) => JSON.parse(line)).filter((item) => item.kind === 'error')
        t.ok(failedDiag.some((item) => item.code === 'WORKSPACE_UNRESOLVED'), '失败的请求也记了错误码')

        /* 候选目录：把 ~/.dsh/sessions 的目录名解回路径（面板拿不到会话时的兜底入口） */
        // 用合成的路径，不写真实本机路径：这条测的是**编码可逆**，与具体目录无关。
        const decoded = decodeSessionDirName('--C-~793A~4F8B-~4E16~754C~4E66~5DE5~4F5C~533A--')
        t.eq(decoded, 'C:\\示例\\世界书工作区', '会话目录名的编码可逆（\\ 与 : 都是 -，非 ASCII 是 ~XXXX~）')
        t.eq(decodeSessionDirName('not-a-session-dir'), null, '不是会话目录就回 null（不瞎解）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 浏览器半包契约 ─────────────────────────────────── */
    {
      const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      // 先剥注释再判：client.js 的注释里就写着 `<Card order={n}>` / `<details>` / `<a>`，
      // 不剥会误报。剥的是注释而不是「反引号内容」——源码里模板字符串很多，删错会把真 JSX 藏起来。
      t.eq(/<[A-Za-z][A-Za-z0-9.]*[\s/>]/.test(stripComments(source)), false, 'client.js 里没有 JSX（纯 h() 调用）')

      let captured = null
      const windowStub = { __ModuleLoader__: { load(entry) { captured = entry } }, localStorage: { getItem: () => null, setItem: () => {} } }
      const ReactStub = { createElement: (type, props, ...children) => ({ type, props, children }), useState: (v) => [v, () => {}], useEffect: () => {}, useCallback: (fn) => fn, useMemo: (fn) => fn() }
      const requireStub = (name) => {
        if (name !== 'react') throw new Error(`客户端只允许 require('react')，收到：${name}`)
        return ReactStub
      }
      const run = new Function('window', 'document', 'fetch', 'localStorage', source)
      run(windowStub, { querySelector: () => null }, () => { throw new Error('no fetch in test') }, windowStub.localStorage)

      t.ok(captured, 'client.js 通过 window.__ModuleLoader__.load 注册')
      t.eq(captured.id, 'dsh-build-worldbook', '模块 id 与包名一致')
      const mod = captured.factory(requireStub)
      t.eq(mod.inject, ['slots', 'sidebarRightTabs', 'sidebarRight'], 'inject 声明了三个客户端服务')
      t.eq(typeof mod.apply, 'function', '有 apply')

      const registered = { tabs: [], slots: [] }
      let cleanup = null
      const ctx = {
        effect(fn) {
          cleanup = fn()
        },
        sidebarRightTabs: { register(options) { registered.tabs.push(options); return () => {} } },
        slots: {
          inject(_slot, fn) { return fn() },
          register(options, component) { registered.slots.push({ options, component }); return () => {} },
        },
      }
      mod.apply(ctx)
      t.eq(registered.tabs.length, 1, '注册了 1 个右侧栏页签')
      t.eq(registered.tabs[0].kind, 'worldbook', '页签 kind = worldbook')
      t.eq(registered.tabs[0].keepMounted, true, '页签 keepMounted（切会话不丢状态）')
      t.eq(registered.slots.length, 2, '注册了正文与标题两个插槽')
      t.eq(registered.slots.map((slot) => slot.options.name).sort(), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'], '插槽名正确')
      t.eq(new Set(registered.slots.map((slot) => slot.options.key)).size, 1, '正文与标题使用**同一个 key**（否则标题不显示）')
      t.eq(typeof cleanup, 'function', 'effect 返回了清理函数')

      // 面板只经由 api/worldbook，不直连 core
      t.includes(source, "const ROUTE = 'api/worldbook'", '面板走 api/worldbook（文档相对形式）')
      t.eq(/from 'node:/.test(source), false, '客户端不 import node 内置（浏览器半包）')

      /**
       * 工作区**只由 Host 解析**（2026-11-26 用户裁决：删掉手选卡片）。
       * 三条守门防止「选工作区」这类入口再被加回来：
       *   ① 客户端不再有任何手选/写盘的实现；② 不再自报 `cwdExplicit`；③ 刷新按钮仍在。
       */
      t.eq(source.includes('applyWorkspace('), false, '不再有手选工作区的实现（applyWorkspace 已删）')
      t.eq(source.includes('cwdExplicit: true'), false, '客户端不再自报 cwdExplicit（工作区只由 Host 解析）')
      t.eq(source.includes('wb-headWrap'), false, '不再有工作区选择条（wb-headWrap 已删）')
      // 2026-11-26：面板设置改由 localStorage 存（用户裁决），但**工作区**绝不写进去
      t.eq(/localStorage[\s\S]{0,80}workspace/i.test(source), false, '客户端不把工作区写进 localStorage')
      // 2026-12-05 用户裁决（推翻 11-26）：设置改由**服务侧统一保存**，浏览器不再存，避免与工作区 features 分叉
      t.eq(source.includes("'dsh-worldbook:settings'"), false, '面板设置不再存 localStorage（服务侧权威）')
      t.includes(source, "send('settings'", '设置写入走服务端 settings 动作')
      /**
       * 2026-12-04 用户实测：打开「智能导入」后拖文件，插件把宿主（DSH）的拖拽事件整条掐断
       * （window capture + 无条件 preventDefault + 区域外 stopPropagation），宿主遮罩关不掉，
       * 只能强制重启。契约改成：只在虚线框内接管，且 drop/离开/关闭时给宿主补复位事件。
       */
      t.includes(source, 'if (!zone) return', '区域外不拦截拖拽（宿主原生行为不受影响）')
      t.includes(source, 'resetHostDrag()', 'drop / 拖出 / 弹窗关闭时补发复位')
      t.includes(source, "['dragleave', 'dragend']", '复位同时补 dragleave 与 dragend')
      t.ok(
        source.indexOf('if (!zone) return') > 0 &&
          source.indexOf('if (!zone) return') < source.indexOf('if (typeof ev.preventDefault === ', source.indexOf('if (!zone) return')),
        'preventDefault 只在区域判定之后（不会误伤区域外）',
      )
      // 2026-12-02：按钮文案走 tr()（先 Client locale 服务、缺席回退中文），断言跟着改
      // 2026-12-04：刷新顺带做一次工作区体检（status{init:true}），缺目录就地建齐
      t.includes(source, "void refresh({ check: true }) }, tr('刷新', 'Refresh')", '「刷新」仍是重新对齐工作区的入口（并顺带建齐缺的目录）')
      t.eq(/void refresh\(\)/.test(source), true, '打开面板那一次只读体检（不建目录）')
    }

    /* ── 渲染烟雾：empty / populated × flow / settings / book / map ──
     * 用最小 React 桩真把正文组件跑一遍，抓「渲染期 ReferenceError」与「文本里渲染出 undefined」。
     * 这是把一次性脚本（_tmp/render-smoke.mjs）搬进来的版本：只验"画得出来"，不验像素。 */
    {
      const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      t.includes(source, VIEW_NEEDLE, 'view 的 useState 字面量还在（烟雾探针；字面量一改，测试必须跟着更新）')
      t.includes(source, STATE_NEEDLE, '初始 state 字面量还在（烟雾探针）')
      for (const scenario of ['empty', 'populated']) {
        const hookCounts = []
        for (const view of ['flow', 'settings', 'book', 'map']) {
          const { problems, hookCount } = renderScenario(source, { scenario, view })
          t.eq(problems.length, 0, `渲染 ${scenario}/${view} 干净${problems.length ? `：${problems.slice(0, 3).join(' / ')}` : ''}`)
          hookCounts.push({ view, hookCount })
        }
        /**
         * **黑屏守门（动态）**：React 的规则是同一个组件实例每次渲染 hook 数量必须一致；
         * 一旦某个 hook 落在「某个 view 提前 return 之后」，切换页面时数量就变，
         * React 抛 "Rendered fewer hooks than expected" 并把组件卸载 —— 面板从那一刻起永久黑屏。
         * 用户实测过：重启后只有第一次操作能显示。这条断言就是钉住它。
         */
        const counts = [...new Set(hookCounts.map((h) => h.hookCount))]
        t.eq(counts.length, 1, `${scenario}：四个视图的 hook 数量一致（实际 ${hookCounts.map((h) => `${h.view}=${h.hookCount}`).join(' / ')}）`)
        t.ok(hookCounts[0].hookCount > 20, `${scenario}：确实跑到了 hook（${hookCounts[0].hookCount} 个，不是空跑）`)
      }

      /**
       * **黑屏守门（静态）**：第一个视图分支之后不许再出现 hook。
       * 动态那条只在"每个视图都渲染成功"时才有意义；这条直接钉源码位置。
       */
      const firstBranch = source.indexOf("if (view === 'book')")
      const tail = firstBranch > 0 ? source.slice(firstBranch) : ''
      const strayHooks = tail.match(/React\.(useState|useEffect|useCallback|useMemo|useRef)\(/g) ?? []
      // 无条件断言：锚找不到时 tail 为空 → 这条会假绿，所以先单独钉住锚
      t.ok(firstBranch > 0, '找到视图分支起点（静态守门的锚）')
      t.eq(strayHooks.length, 0, `视图分支之后没有 hook（否则切页面必黑屏）：${strayHooks.join(' ') || '无'}`)
    }

    /* ── 展开/下拉只有一套：同一个组件、同一套配色、同一套尺寸、同一套交互（2026-11-26） ── */
    {
      const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      // CSS 就是 `const CSS = \`…\`` 的那一段
      const cssStart = source.indexOf('const CSS')
      const cssEnd = source.indexOf('\n`', cssStart)
      const css = cssStart >= 0 && cssEnd > cssStart ? source.slice(cssStart, cssEnd) : ''
      t.ok(css.length > 2000, '抓到了 CSS 段（守门的锚）')

      /* ① 同一个组件：不再有原生 select，也不再有第二/第三套展开类名 */
      t.eq(/'select'\s*,/.test(source), false, '不再创建原生 select（各平台箭头不一致、选中态不可控）')
      for (const dead of ['wb-select', 'wb-dirSelect', 'wb-foldBtn', 'wb-foldArrow', 'wb-setRowHead', 'wb-caret', 'wb-drop']) {
        t.eq(source.includes(dead), dead === 'wb-drop', `${dead} 已退役（只剩一套 .wb-dd${dead === 'wb-drop' ? '；wb-drop 是拖入区、不是展开控件' : ''}）`)
      }
      t.eq(/[▾▸]/.test(source), false, '不再用 ▾/▸ 文字箭头（箭头一律 CSS 画）')

      // 先剥掉注释：注释不是选择器，夹在两条规则之间会把下一条规则的选择器污染掉
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks = [...cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ sel: match[1].trim(), body: match[2] }))
      const ddBlocks = blocks.filter((block) => /\.wb-dd/.test(block.sel))
      t.ok(ddBlocks.length >= 5, `展开/下拉相关规则都在这一份表里（${ddBlocks.length} 条）`)

      /* ② 同一套尺寸：高度只有一个变量、只在一处给触发头定义（箭头 8px 是图标，不算） */
      t.eq((css.match(/--wb-ctl-h:24px/g) ?? []).length, 1, '控件高度只有一个规范值（--wb-ctl-h:24px）')
      const withHeight = ddBlocks.filter(
        (block) => /(^|[;\s])(height|min-height)\s*:/.test(block.body) && !/--wb-ctl-h/.test(block.body) && !/wb-ddChev/.test(block.sel),
      )
      t.eq(withHeight.length, 0, `触发头高度只走 var(--wb-ctl-h)，没有第二处写死（实际 ${withHeight.length} 处）`)

      /* ③ 同一套配色：触发头的文字色只定义一次（选项/组标签/收起态各有语义，不算） */
      const withColor = ddBlocks.filter(
        (block) => /(^|[;\s])color\s*:/.test(block.body) && /wb-ddHead/.test(block.sel) && !/:hover|switchTitle/.test(block.sel),
      )
      t.eq(withColor.length, 1, `触发头文字色只有一处定义（实际 ${withColor.length} 处）`)
      t.eq(/(#b8860b|#ffd88a|#ffe7b0|#e6b02f|#a06c00|#7a5200)/.test(source), false, '旧琥珀配色已彻底移除（不再有第二套色值）')

      /* ④ 同一套交互：箭头（currentColor 两笔）+ 展开翻转 + hover/焦点/选中态 */
      t.eq(
        (css.match(/linear-gradient\((45deg|135deg)\s*,\s*transparent 50%\s*,\s*currentColor 50%\)|linear-gradient\((45deg|135deg)\s*,\s*currentColor 50%\s*,\s*transparent 50%\)/g) ?? []).length,
        2,
        '箭头两笔都在（currentColor，主题自适应）',
      )
      t.includes(css, '.wb-dd[open]>.wb-ddHead .wb-ddChev{transform:rotate(180deg)}', '展开时箭头翻转')
      t.includes(css, '.wb-ddOption.on::after{content:', '选中态有统一标记（✓）')
      t.includes(css, ':focus-visible', '有键盘焦点态')

      /* ⑤ 宽度只有两档：.wb-dd（auto）与 .wb-dd.fill（填满） */
      t.includes(css, '.wb-dd.fill{', '长值有 .fill 这一档')
      // 自绘下拉要把原生下拉的行为补齐：Esc 关闭 + 点外部关闭
      t.includes(source, "ev.key === 'Escape'", '下拉支持 Esc 关闭')
      t.includes(source, "document.addEventListener('mousedown'", '下拉支持点外部关闭')

      /* ⑥ 动态：4 个视图真渲染一遍，所有 details/summary 必须同一套 */
      const seenDetails = []
      const seenSummaries = []
      let detailsCount = 0
      for (const scenario of ['empty', 'populated']) {
        for (const view of ['flow', 'settings', 'book', 'map']) {
          const { selects = [], details = [], summaries = [] } = renderScenario(source, { scenario, view })
          t.eq(selects.length, 0, `渲染 ${scenario}/${view}：没有任何原生 select`)
          for (const node of details) {
            const cls = String(node?.props?.className ?? '')
            detailsCount += 1
            seenDetails.push(cls)
            t.ok(/(^|\s)wb-dd(\s|$)/.test(cls), `展开容器都带 .wb-dd（${scenario}/${view}：${JSON.stringify(cls)}）`)
          }
          for (const node of summaries) {
            const cls = String(node?.props?.className ?? '')
            seenSummaries.push(cls)
            t.ok(cls === 'wb-ddHead' || cls.startsWith('wb-ddHead '), `触发头都是 .wb-ddHead（${scenario}/${view}：${JSON.stringify(cls)}）`)
          }
        }
      }
      t.ok(detailsCount > 5, `确实渲染到折叠/下拉（${detailsCount} 个 details）`)
      t.ok(seenSummaries.length >= detailsCount, '每个 details 都有 summary 触发头')
    }

    /* ── 设置页：2026-11-26 用户定版（指示灯开关 / 卡片填色 / 引用组 / 提示词三行） ──
     * 这段把新设计钉住：五张卡、卡片有底色、勾选项统一是 .wb-led（灯+轨道）、
     * 只有「开启引用」是可展开组、提示词卡是"输入框 → 注入片段 → 三个动作"、
     * 面板设置含版本迁移、危险项必须走二次确认。
     */
    {
      const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      const cssStart = source.indexOf('const CSS')
      const cssEnd = source.indexOf('\n`', cssStart)
      const css = cssStart >= 0 && cssEnd > cssStart ? source.slice(cssStart, cssEnd) : ''
      const { problems, details = [], summaries = [], inputs = [], textareas = [] } = renderScenario(source, { scenario: 'populated', view: 'settings' })
      t.eq(problems.length, 0, `设置页渲染干净${problems.length ? `：${problems.slice(0, 3).join(' / ')}` : ''}`)

      const cls = (node) => String(node?.props?.className ?? '')
      const kidsOf = (node) => (Array.isArray(node?.children) ? node.children : node?.children == null ? [] : [node.children])
      const text = (node) => {
        const out = []
        ;(function walk(n) {
          if (n === null || n === undefined) return
          if (typeof n === 'string' || typeof n === 'number') return out.push(String(n))
          if (Array.isArray(n)) return n.forEach(walk)
          if (typeof n === 'object') kidsOf(n).forEach(walk)
        })(node)
        return out.join(' ')
      }

      /* ① 四张卡，顺序：提示词 → 基础设置 → 高级设置 → 面板设置
         （2026-11-28 用户定版：能力开关 / 维护仓库 / 诊断信息 收进「面板设置」做二级子页） */
      const cards = details.filter((node) => /(^|\s)card(\s|$)/.test(cls(node)))
      t.eq(cards.length, 4, `四张设置卡（实际 ${cards.length}）`)
      const cardTitles = cards.map((card) => text(card).slice(0, 12))
      const expectedTitles = ['提示词', '基础设置', '高级设置', '面板设置']
      t.eq(
        cardTitles.map((title) => expectedTitles.findIndex((prefix) => title.startsWith(prefix))),
        expectedTitles.map((_, index) => index),
        `卡片顺序固定（实际 ${cardTitles.join(' | ')}）`,
      )

      /* ①b 面板设置里三个二级子页：默认折叠、名字对得上 */
      const panelCard = cards.find((card) => text(card).slice(0, 12).startsWith('面板设置'))
      t.ok(Boolean(panelCard), '找得到「面板设置」卡')
      if (panelCard) {
        const bodyNode = (panelCard.children ?? []).find((kid) => /wb-ddBody/.test(cls(kid)))
        const subFolds = (bodyNode?.children ?? []).filter((kid) => kid && kid.type === 'details')
        t.eq(subFolds.length, 3, `面板设置里有 3 个二级子页（实际 ${subFolds.length}）`)
        const subTitles = subFolds.map((node) => text(node).slice(0, 8))
        for (const want of ['能力开关', '维护仓库', '诊断信息']) {
          t.ok(subTitles.some((title) => title.startsWith(want)), `二级子页里有「${want}」（实际 ${subTitles.join(' | ')}）`)
        }
        t.eq(subFolds.every((node) => node.props?.open !== true), true, '三个二级子页默认折叠')
      }
      for (const card of cards) {
        const kids = (card.children ?? []).filter(Boolean)
        t.ok(kids.some((kid) => kid.type === 'summary' && cls(kid) === 'wb-ddHead'), '卡片头是 .wb-ddHead')
        t.ok(kids.some((kid) => /wb-ddBody/.test(cls(kid))), '卡片体是 .wb-ddBody')
      }

      /* ② 卡片填充底色 + 正文用可读色（用户明确要求） */
      t.includes(css, '.wb-dd.card{border:.5px solid var(--dsw-alias-border-l2)', '卡片仍是卡片外观')
      t.includes(css, 'background-color:var(--dsw-alias-bg-layer-2)', '卡片有填充底色（不再是透明）')
      t.includes(css, 'color:var(--dsw-alias-label-primary)', '卡片正文用主文案色（可读性）')

      /* ③ 勾选项统一是「轨道滑块」，开/关差异是双重的 */
      // 指示灯按用户要求删掉了：现在只靠"轨道 + 滑块"表达开关状态
      t.eq(/wb-ledLamp/.test(source), false, '指示灯已删除（加了滑块之后它多余）')

      const ledRows = []
      ;(function walk(node) {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node)) return node.forEach(walk)
        if (/(^|\s)wb-led(\s|$)/.test(cls(node)) && node.type === 'label') ledRows.push(node)
        kidsOf(node).forEach(walk)
      })({ children: cards })
      t.ok(ledRows.length >= 10, `开关行都用 .wb-led（实际 ${ledRows.length}）`)
      for (const row of ledRows) {
        const kids = (row.children ?? []).filter(Boolean)
        t.ok(kids.some((kid) => /wb-ledTrack/.test(cls(kid))), '每行有轨道滑块')
        t.ok(kids.some((kid) => kid.type === 'input'), '每行仍保留真实 checkbox（键盘可操作）')
      }
      t.includes(css, '.wb-led.on .wb-ledKnob', '开：滑块右移（CSS 有开态）')
      t.includes(css, '.wb-led.on .wb-ledTrack', '开：轨道变主色（CSS 有开态）')
      // 真 input 铺满整行：点哪儿都能切（不再依赖 label 转发）
      t.includes(css, '.wb-led>input{position:absolute;inset:0;width:100%;height:100%', '勾选框铺满整行（可点）')
      t.includes(css, '.wb-led.danger.on', '危险项开态有独立配色')
      t.ok(ledRows.some((row) => /\bon\b/.test(cls(row))), '默认开启的项渲染出 .on 态')

      /* ④ 只有「开启引用」是展开组（真的有子项），且下面两个子项各自可开关 */
      const groups = details.filter((node) => /(^|\s)wb-ledGroup(\s|$)/.test(cls(node)))
      t.eq(groups.length, 1, `只有一个可展开的开关组（实际 ${groups.length}）`)
      t.includes(text(groups[0]), '开启引用', '展开组是「开启引用」')
      t.includes(text(groups[0]), '引用原文', '组内有「引用原文」')
      t.includes(text(groups[0]), '引用拓展', '组内有「引用拓展」')

      /* ⑤ 提示词卡：输入框 → 注入片段 → 三个动作 */
      const promptCard = cards.find((card) => text(card).includes('提示词'))
      const promptText = text(promptCard)
      t.ok(promptCard, '有提示词卡')
      t.ok(textareas.length >= 1, '提示词卡有文本域')
      t.includes(promptText, '保存提示词', '动作 1：保存提示词')
      t.includes(promptText, '恢复提示词', '动作 2：恢复提示词')
      t.includes(promptText, '清空提示词', '动作 3：清空提示词')
      t.includes(promptText, '保存提示词', '三个按钮直接跟在注入片段后面（用户定版布局）')
      // 真顺序守门：输入框 → 注入片段 → 三个按钮（用源码里三处锚的先后关系钉住）
      const atArea = source.indexOf("style: { minHeight: '120px' }")
      const atInject = source.indexOf("className: 'wb-injectRow'")
      const atSave = source.indexOf("'保存提示词',")
      t.ok(atArea > 0 && atInject > atArea && atSave > atInject, `提示词卡布局顺序正确（输入框 ${atArea} → 注入片段 ${atInject} → 按钮 ${atSave}）`)
      // 折叠区里的库不抢主布局：库在按钮之后
      t.ok(source.indexOf('提示词库（已存') > atSave, '提示词库收在三个按钮之后')
      // 构建号显示在标题栏（缓存排查用）
      t.includes(source, '`v${hostVersion} · ${CLIENT_BUILD}`', '标题栏把「版本 · 构建号」合成一处显示（一眼看出是不是旧缓存）')
      const injects = []
      ;(function walk(node) {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node)) return node.forEach(walk)
        if (/(^|\s)wb-inject(\s|$)/.test(cls(node))) injects.push(node)
        kidsOf(node).forEach(walk)
      })({ children: promptCard })
      const injectTags = Array.isArray(RENDER_POPULATED.result.promptLibrary?.tags) ? RENDER_POPULATED.result.promptLibrary.tags : []
      t.eq(injects.length, injectTags.length, `注入片段按钮 = 提示词库里的片段数（${injectTags.length} 个）`)
      t.ok(injects.length >= 1, '至少渲染出一个注入片段')
      /**
       * 四个注入片段**等分整行**（用户 2026-12-01）。
       * 守两件事：flex:1 1 0（平分宽度，不是按内容长短排）+ min-width:0（窄了先省略，
       * 而不是把其中一个挤到第二行 —— 那看起来像少了一个按钮）。
       */
      t.match(source, /\.wb-inject\{flex:1 1 0;min-width:0;/, '注入片段等分整行（flex:1 1 0 + min-width:0）')
      t.match(source, /\.wb-injectRow\{display:flex;flex-wrap:wrap;gap:6px;align-items:stretch\}/, '注入片段行是 flex 容器且竖向拉伸（四个按钮等高）')
      /**
       * 点一下就能在模板里看到那一句（用户 2026-12-01）：
       * 之前片段只改 promptTags，输入框里的文本不变 —— 人看不到"最终会注入什么"。
       * 现在点击会走 applyTagToPrompt 把片段正文并进提示词，并同时落到本地设置 + 服务端。
       */
      t.includes(source, 'applyTagToPrompt(shown, tag.text, on)', '片段点击会把正文并进提示词模板')
      t.includes(source, 'const applyTagToPrompt = (text, piece, on)', '提示词合并是具名函数（可单独读、可单独改）')
      t.includes(source, 'if (has) return body', '重复点同一片段不会把句子插两遍（幂等）')
      t.includes(source, 'patchLocalSettings({ prompt: nextText, promptTags: nextTags })', '注入结果落本地设置（刷新后仍在）')
      t.includes(source, "void savePanelSetting({ prompt: nextText, promptTags: nextTags }, null, { quiet: true })", '注入结果同步服务端（任务书要用）')

      /* ⑥ 面板设置：高峰期警告 / 工作日志 / 版本迁移（一键 + 演练） */
      const panelText = text(cards.find((card) => text(card).startsWith('面板设置')))
      t.includes(panelText, '高峰期警告', '面板设置有高峰期警告')
      t.includes(panelText, '工作日志', '面板设置有工作日志')
      t.includes(panelText, '版本迁移', '面板设置有版本迁移')
      t.includes(source, "send('migrate'", '版本迁移真的调面板动作（不是死按钮）')

      /* ⑦ 危险项：放开限制必须二次确认 */
      t.includes(source, "danger: true", '「放开限制」标成危险项')
      t.includes(source, 'setAsk({ title: confirm.title', '危险项开启前先弹确认')
      t.includes(source, "if (ev.target === ev.currentTarget) setAsk(null)", '确认弹窗可以点外部取消')

      /* ⑧ 静态：旧的 .wb-switch 方案已退役（统一到 .wb-led） */
      t.eq(/className: 'wb-switch/.test(source), false, '设置页不再用旧的 .wb-switch 行')
      t.eq(/(^|[^.\w-])wb-setRowSw/.test(source), false, '旧的行布局类已删')

      /* ⑨ 提示词库：下拉选一份 + 保存/另存/删除（用户 2026-11-26 要求"同时保存多份"） */
      t.includes(source, '提示词库（已存', '多份提示词收进可折叠的「提示词库」')
      t.includes(source, '另存为新提示词', '能另存为一份新的提示词')
      t.includes(source, '删除这份', '能删掉当前这份')
      t.includes(source, 'savedPrompts.map((item) => ({ value: item.id, label: item.name }))', '下拉里列出已保存的每一份')
      t.includes(source, 'activePromptId', '记住当前选中的那一份')
      t.includes(source, '设置存在面板自己的配置文件里，不跟工作区走', '说明设置不再存进工作区')

      /* ⑩ 设定校验开启 → 首页产出区多一张「设定校验」卡（用户要求） */
      // 产出区整块在 zones 里，用源码里的条件 + 文案双钉（渲染烟雾已覆盖 flow 视图不炸）
      t.includes(source, "result.settings?.strictValidate === true", '校验卡只在「设定校验」开启时出现')
      t.includes(source, '复制校验指令', '校验卡给的是可复制指令（面板不跑 agent）')
      t.includes(source, 'COPY_VERIFY', '校验指令有独立的复制键')

      /* ⑩ 高峰期复制指令 → 弹窗提醒，且可以直接关掉 */
      t.includes(source, 'setPeakAsk(', '复制执行指令时会弹高峰期提醒')
      t.includes(source, 'warningsOn && peakTone', '只在"高峰期"且「高峰期警告」开着时弹')
      t.includes(source, "h('button', { className: 'wb-btn', title: '关闭', onClick: () => setPeakAsk(null) }, '✕')", '弹窗有可点的 X')

      /* ⑪ 2026-11-26 三处修复的守门 */
      // 预览整块已按用户要求删除（2026-11-26）
      t.eq(/预览：任务书里会写成什么/.test(source), false, '预览块彻底删除（含文案与残留）')
      // 开关：本地立即生效（权威）+ 服务端尽力同步；不再"失败翻回去"（那正是"闪一下又弹回"）
      t.includes(source, 'patchLocalSettings({ [field]: next })', '开关先落本地（立即生效、刷新也在）')
      t.includes(source, 'void savePanelSetting({ [field]: next }, null, { quiet: true })', '再静默同步给服务端，失败不影响界面')
      t.eq(/apply\(!next\)/.test(source), false, '不再有失败翻回去的逻辑（本地是权威）')
      // 数据没加载到 → 明说"改动不会生效"
      t.includes(source, '面板数据还没加载到', '数据为空时给出明确横幅（不再假装一切正常）')
      // 注入片段缺失时给出原因，而不是空一片
      t.includes(source, '提示词库还没加载到', '提示词库为空时说明原因')
    }
  },
}
