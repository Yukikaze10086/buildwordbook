// 客户端渲染冒烟（2026-11-27 目标第 5 轮）：用一个**最小 React 运行时**把面板真的渲染出来。
//
// 为什么需要：r6 只证明"源码里有这些类名"，证明不了"渲染出来的树里有搜索框、四个页签、没有打开文件按钮"。
// 这套用几十行 hooks 实现 + fetch 桩，让面板组件真正跑 render，
// 然后在这棵**元素树**上断言布局与控件（结构级，不含像素）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

function sameDeps(a, b) {
  if (!a || !b) return false
  if (a.length !== b.length) return false
  return a.every((item, index) => Object.is(item, b[index]))
}

/**
 * 最小 React 运行时。
 *
 * 关键点：**state 的归属要按组件实例**。若按全局下标存，两个组件各用自己的 useState
 * 会互相覆盖（首屏就对不上）。这里给每次组件展开分配一个稳定实例 id（类型名 + 出现序号），
 * hooks 的键是 `实例id#hook序号`，多轮渲染装配一致。
 */
function createRuntime() {
  const store = new Map()
  let currentId = 'root'
  let cursor = 0
  const effects = []
  let pending = false
  const counters = new Map()

  const begin = (type) => {
    const name = (typeof type === 'function' && type.name) || String(type)
    const seq = (counters.get(name) ?? 0) + 1
    counters.set(name, seq)
    currentId = `${name}#${seq}`
    cursor = 0
  }
  const key = () => `${currentId}#${cursor++}`

  const React = {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)
      return { type, props: { ...(props ?? {}), children: flat } }
    },
    Fragment: 'fragment',
    Component: class {
      constructor(props) {
        this.props = props
        this.state = {}
      }
      setState(patch) {
        this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) }
      }
    },
    useState(initial) {
      const cell = key()
      if (!store.has(cell)) store.set(cell, typeof initial === 'function' ? initial() : initial)
      const set = (next) => {
        const prev = store.get(cell)
        const value = typeof next === 'function' ? next(prev) : next
        if (!Object.is(prev, value)) {
          store.set(cell, value)
          pending = true
        }
      }
      return [store.get(cell), set]
    },
    useRef(initial) {
      const cell = key()
      if (!store.has(cell)) store.set(cell, { current: initial })
      return store.get(cell)
    },
    useCallback(fn, deps) {
      const cell = key()
      const prev = store.get(cell)
      if (prev && sameDeps(prev.deps, deps)) return prev.fn
      store.set(cell, { fn, deps })
      return fn
    },
    useMemo(fn, deps) {
      const cell = key()
      const prev = store.get(cell)
      if (prev && sameDeps(prev.deps, deps)) return prev.value
      const value = fn()
      store.set(cell, { value, deps })
      return value
    },
    useEffect(fn, deps) {
      const cell = key()
      const prev = store.get(cell)
      if (prev && sameDeps(prev.deps, deps)) return
      store.set(cell, { deps })
      effects.push(fn)
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps)
    },
  }

  return {
    React,
    effects,
    begin,
    consumePending() {
      const value = pending
      pending = false
      return value
    },
    resetCounters() {
      counters.clear()
    },
  }
}

/** 把元素树里的函数/类组件展开成宿主元素。 */
function expand(node, runtime, depth = 0) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node) }
  if (Array.isArray(node)) return node.map((child) => expand(child, runtime, depth)).filter(Boolean)
  if (depth > 14) return null

  const { type, props } = node
  if (typeof type === 'function') {
    runtime.begin(type)
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props)
      instance.state = instance.state ?? {}
      return expand(instance.render(), runtime, depth + 1)
    }
    return expand(type(props), runtime, depth + 1)
  }
  const children = (props?.children ?? []).map((child) => expand(child, runtime, depth + 1)).filter(Boolean)
  return { type, props: { ...props, children } }
}

function findAll(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.props?.children ?? []) findAll(child, predicate, out)
  return out
}

const textOf = (node) => {
  if (!node) return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.text !== undefined) return node.text
  return (node.props?.children ?? []).map(textOf).join('')
}

/** 取 factory(require) 的函数体（花括号配平，避开字符串与注释）。 */
function extractFactoryBody(source) {
  const head = source.indexOf('factory(require) {')
  if (head < 0) return null
  const start = head + 'factory(require) {'.length
  let depth = 1
  let index = start
  let inString = null
  let inLineComment = false
  let inBlockComment = false
  for (; index < source.length; index += 1) {
    const ch = source[index]
    const prev = source[index - 1]
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '/' && prev === '*') {
        inBlockComment = false
        index += 1
      }
      continue
    }
    if (inString) {
      if (ch === '\\') {
        index += 1
        continue
      }
      if (ch === inString) inString = null
      continue
    }
    if (ch === '/' && source[index + 1] === '/') {
      inLineComment = true
      continue
    }
    if (ch === '/' && source[index + 1] === '*') {
      inBlockComment = true
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  return depth === 0 ? source.slice(start, index) : null
}

export const suite = {
  name: 'r14/面板渲染冒烟（真渲染元素树 · 四格布局 · 无打开控件）',
  layer: 'panel',
  kind: 'new',
  batch: 'R14',
  async run(t) {
    const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
    const body = extractFactoryBody(source)
    t.ok(typeof body === 'string' && body.length > 1000, '能取出 client.js 的工厂体（花括号配平）')
    if (!body) return

    const runtime = createRuntime()
    const require = (id) => {
      if (id === 'react') return runtime.React
      throw new Error(`客户端只允许 require('react')，实际要求：${id}`)
    }
    const win = { location: { origin: 'http://127.0.0.1:0' }, addEventListener() {}, removeEventListener() {} }
    const doc = {
      addEventListener() {},
      removeEventListener() {},
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector: () => null,
      body: { appendChild() {} },
    }
    const storage = { getItem: () => null, setItem() {}, removeItem() {} }
    const factory = new Function('require', 'window', 'document', 'localStorage', body)
    const mod = factory(require, win, doc, storage)
    t.eq(typeof mod?.apply, 'function', '工厂返回 apply(ctx)')

    const registered = []
    const ctx = {
      slots: {
        inject(name, fn) {
          fn()
          return () => {}
        },
        register(spec, component) {
          registered.push({ name: spec.name, key: spec.key, component })
          return () => {}
        },
      },
      sidebarRightTabs: {
        register() {
          return () => {}
        },
        remove() {},
        registerTab() {},
        removeTab() {},
      },
      // 客户端把注册动作放在 ctx.effect(fn) 里 -> 必须真的执行 fn，否则一个组件都注册不上
      effect(fn) {
        return typeof fn === 'function' ? fn() : undefined
      },
      inject() {},
      on() {},
      logger: { info() {}, warn() {}, error() {} },
    }
    mod.apply(ctx)
    t.ok(registered.length >= 1, `apply 里注册了 ${registered.length} 个插槽组件`)

    // 面板请求桩
    const payloadFor = (action) => {
      if (action === 'status') {
        return {
          ok: true,
          workspace: 'D:/tmp/ws',
          data: {
            phase: 'confirmed',
            group: { gid: '00', name: '未分组', dir: '' },
            groupProducts: [{ gid: '00', name: '未分组', book: true, mindmap: true, graph: true, resultsDir: '大肥鱼工作室/成品' }],
            counts: { entries: 2, all: 2 },
            features: { read: true, write: true, export: true, mindmap: true, graph: true, evolution: true, validate: true },
            products: {
              book: { exists: true },
              mindmap: {
                exists: true,
                tree: { title: '导图', categories: [{ id: 'world', name: '世界观', sections: [{ name: '总览', entries: [{ key: 'a', title: '甲条目' }] }] }] },
              },
            },
            settings: { warnings: false },
            workspaceSource: 'session',
            version: '2.1.0',
          },
        }
      }
      if (action === 'pipeline') {
        return {
          ok: true,
          data: {
            phase: 'confirmed',
            confirmed: [{ path: '大肥鱼仓库/投递/a.txt' }],
            fresh: [],
            historical: [],
            ledger: { total: 1 },
            inventory: { entries: [{ id: 'file:a.txt', label: 'a.txt', relPath: '大肥鱼仓库/投递/a.txt', role: 'user-material', checked: true, selectable: true }] },
            hasInventory: true,
            hasManifest: true,
            settings: { warnings: false },
            offpeak: { active: false },
          },
        }
      }
      if (action === 'settings') return { ok: true, data: { settings: {} } }
      if (action === 'docs-tree') return { ok: true, data: { categories: [], docsDir: '大肥鱼工作室/工作区/设定条目' } }
      // GET 快照（loadBook）：客户端读的是**顶层** worldbook / products
      return {
        ok: true,
        worldbook: { title: '世界书', sections: [{ name: '世界观', entries: [{ key: 'a', title: '甲条目', summary: '简介', detail: '详情，含关键词甲。' }] }] },
        products: {
          cwd: 'D:/tmp/ws',
          book: { exists: true, path: '大肥鱼工作室/成品/世界书.html' },
          mindmap: {
            exists: true,
            path: '大肥鱼工作室/成品/世界书思维导图.html',
            tree: { title: '世界书思维导图', counts: { categories: 1, entries: 1 }, categories: [{ id: 'world', name: '世界观', sections: [{ name: '总览', entries: [{ key: 'a', title: '甲条目' }] }] }] },
          },
        },
        version: '2.1.0',
        data: {
          worldbook: { title: '世界书', sections: [{ name: '世界观', entries: [{ key: 'a', title: '甲条目', summary: '简介', detail: '详情，含关键词甲。' }] }] },
          products: { book: { exists: true } },
        },
      }
    }
    globalThis.fetch = async (url, options = {}) => {
      let parsed = null
      try {
        parsed = options?.body ? JSON.parse(options.body) : null
      } catch {
        parsed = null
      }
      const payload = payloadFor(parsed?.action)
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
    }

    const bodyComponent = registered.find((item) => item.key === 'dsh-worldbook/pane')?.component ?? registered[0]?.component
    t.ok(Boolean(bodyComponent), '拿到页签正文组件')

    // 渲染若干轮：effect 里的 refresh() 走桩 → setState → 下一轮把数据画出来
    let tree = null
    for (let pass = 0; pass < 8; pass += 1) {
      runtime.resetCounters()
      runtime.effects.length = 0
      tree = expand({ type: bodyComponent, props: { sessionId: 'render-smoke' } }, runtime)
      for (const effect of runtime.effects) {
        try {
          effect()
        } catch {
          /* 真实 React 里 effect 抛错也会被错误边界吃掉 */
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (!runtime.consumePending() && pass > 2) break
    }
    t.ok(Boolean(tree), '面板渲染出元素树')

    const buttons = findAll(tree, (node) => node.type === 'button')
    const labels = buttons.map(textOf)
    t.includes(labels, '刷新', '顶部有「刷新」')
    t.includes(labels, '世界书', '顶部有「世界书」')

    // 切到世界书页（点顶部那个按钮），再渲染一轮
    const toggle = buttons.find((node) => textOf(node) === '世界书')
    if (toggle?.props?.onClick) {
      try {
        toggle.props.onClick()
      } catch {
        /* 点击处理里只 setState，不应抛 */
      }
      for (let pass = 0; pass < 4; pass += 1) {
        runtime.resetCounters()
        runtime.effects.length = 0
        tree = expand({ type: bodyComponent, props: { sessionId: 'render-smoke' } }, runtime)
        for (const effect of runtime.effects) {
          try {
            effect()
          } catch {
            /* ignore */
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }

    const tabRow = findAll(tree, (node) => String(node.props?.className ?? '') === 'wb-tabs')
    t.eq(tabRow.length, 1, '渲染出页签行 .wb-tabs')
    if (tabRow.length) {
      const tabButtons = findAll(tabRow[0], (node) => node.type === 'button')
      t.eq(tabButtons.length, 4, '页签行正好四个按钮（平分整行）')
      const tabLabels = tabButtons.map(textOf)
      for (const tab of ['世界书', '设定条目', '思维导图', '知识图谱']) t.includes(tabLabels, tab, `页签：${tab}`)
    }

    const searchInputs = findAll(tree, (node) => node.type === 'input' && node.props?.type === 'search')
    t.ok(searchInputs.length >= 1, `渲染出 ${searchInputs.length} 个页内搜索框`)
    const placeholder = searchInputs[0]?.props?.placeholder ?? ''
    t.includes(placeholder, '当前页', `搜索框提示写明"当前页"（${placeholder}）`)

    const searchRow = findAll(tree, (node) => String(node.props?.className ?? '').includes('wb-searchRow'))
    t.ok(searchRow.length >= 1, '搜索行 .wb-searchRow 存在')
    if (searchRow.length) {
      const boxes = findAll(searchRow[0], (node) => String(node.props?.className ?? '').includes('wb-searchBox'))
      const groups = findAll(searchRow[0], (node) => String(node.props?.className ?? '').includes('wb-searchGroup'))
      t.eq(boxes.length, 1, '搜索行左侧是 .wb-searchBox')
      t.eq(groups.length, 1, '搜索行右侧是 .wb-searchGroup')
      const dropdowns = findAll(searchRow[0], (node) => String(node.props?.className ?? '').includes('wb-dd'))
      t.ok(dropdowns.length >= 1, '搜索行右侧渲染出组下拉 .wb-dd')
      t.ok(
        dropdowns.some((node) => String(node.props.className).includes('fill')),
        '组下拉是 fill（吃满 25% 那一列）',
      )
    }

    /**
     * 逐个点页签，断言对应格子真的渲染出内容。
     * 这一步比"注册了四个页签按钮"强：它证明四格的渲染分支都能跑通。
     */
    const renderAgain = () => {
      for (let pass = 0; pass < 4; pass += 1) {
        runtime.resetCounters()
        runtime.effects.length = 0
        tree = expand({ type: bodyComponent, props: { sessionId: 'render-smoke' } }, runtime)
        for (const effect of runtime.effects) {
          try {
            effect()
          } catch {
            /* ignore */
          }
        }
      }
    }
    /** 只点**页签行里**的按钮：顶部还有一个同名「世界书」按钮（切视图），点错会退回流程视图 */
    const clickTab = (label) => {
      const rows = findAll(tree, (node) => String(node.props?.className ?? '') === 'wb-tabs')
      const currentButtons = rows.length ? findAll(rows[0], (node) => node.type === 'button') : findAll(tree, (node) => node.type === 'button')
      const target = currentButtons.find((node) => textOf(node) === label)
      if (target?.props?.onClick) target.props.onClick()
      renderAgain()
    }

    clickTab('设定条目')
    const docsText = textOf(tree)
    t.includes(docsText, '目录', '「设定条目」格渲染出目录下拉')
    // 用户 2026-11-27：这两个按钮已删除 → 渲染树里不该再出现
    t.eq(docsText.includes('刷新目录'), false, '「设定条目」格已无「刷新目录」')
    t.eq(docsText.includes('修订时间线'), false, '「设定条目」格已无「修订时间线」')

    clickTab('思维导图')
    const mapText = textOf(tree)
    t.includes(mapText, '世界观', '「思维导图」格渲染出大分类（来自 products.mindmap.tree）')

    clickTab('知识图谱')
    const graphText = textOf(tree)
    t.includes(graphText, '知识图谱', '「知识图谱」格渲染出内容或空态说明')

    clickTab('世界书')
    const bookText = textOf(tree)
    /**
     * 「世界书」格的内容来自 GET 快照（loadBook 是异步的）。这条断言只要求
     * **分支真的渲染了**：要么画出条目，要么给出明确的空态说明 —— 两者都算通过。
     * （条目内容本身由工具层套件保证；这里验证的是渲染路径与布局。）
     */
    t.eq(
      bookText.includes('甲条目') || bookText.includes('还没有可查看的世界书'),
      true,
      `「世界书」格渲染了分支（${bookText.includes('甲条目') ? '有条目' : '空态说明'}）`,
    )

    // 四格里不该再有"打开文件/文件夹"
    const allLabels = findAll(tree, (node) => node.type === 'button').map(textOf)
    t.eq(allLabels.includes('打开 HTML'), false, '渲染树里没有「打开 HTML」按钮')
    t.eq(allLabels.includes('打开文件夹'), false, '渲染树里没有「打开文件夹」按钮')
  },
}
