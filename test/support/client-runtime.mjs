// 客户端渲染的最小运行时（2026-12-03 从 r14 抽出，r14 / r30 共用）。
//
// 为什么单独成文件：面板是 `window.__ModuleLoader__.load({ factory })` 的单文件 IIFE，
// 没有导出、没有 DOM 就能跑的前提是"自己实现 hooks"。之前只有 r14 一套，开屏的触发条件
// 需要**按 storage 逐档渲染**再断言，若复制一份运行时，两套迟早走形。
//
// 这里只做三件事，不含业务断言：
//   ① createRuntime()：最小 React（useState/useRef/useMemo/useEffect/useCallback + Component）
//   ② expand()：把元素树里的函数/类组件展开成宿主元素
//   ③ extractFactoryBody()：花括号配平地取出 client.js 的 factory 体
export function sameDeps(a, b) {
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
export function createRuntime() {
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
export function expand(node, runtime, depth = 0) {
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

export function findAll(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.props?.children ?? []) findAll(child, predicate, out)
  return out
}

export const textOf = (node) => {
  if (!node) return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.text !== undefined) return node.text
  return (node.props?.children ?? []).map(textOf).join('')
}

/** 取 factory(require) 的函数体（花括号配平，避开字符串与注释）。 */
export function extractFactoryBody(source) {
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

/** 渲染若干轮（effect 里的 refresh 会 setState，需要再渲染才看得到结果）。 */
export function renderPasses(component, runtime, { passes = 6, props = {} } = {}) {
  let tree = null
  for (let pass = 0; pass < passes; pass += 1) {
    runtime.resetCounters()
    runtime.effects.length = 0
    tree = expand({ type: component, props }, runtime)
    for (const effect of runtime.effects) {
      try {
        effect()
      } catch {
        /* 真实 React 里 effect 抛错也会被错误边界吃掉 */
      }
    }
  }
  return tree
}
