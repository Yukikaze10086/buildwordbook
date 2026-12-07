// 客户端渲染冒烟（2026-11-27 目标第 5 轮）：用一个**最小 React 运行时**把面板真的渲染出来。
//
// 为什么需要：r6 只证明"源码里有这些类名"，证明不了"渲染出来的树里有搜索框、四个页签、没有打开文件按钮"。
// 这套用几十行 hooks 实现 + fetch 桩，让面板组件真正跑 render，
// 然后在这棵**元素树**上断言布局与控件（结构级，不含像素）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, expand, findAll, textOf, extractFactoryBody } from '../support/client-runtime.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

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

    /**
     * 心跳白名单守卫（2026-11-28 用户要求）。
     *
     * 3 秒一次的 `progress` 心跳**只负责时段与进度**。它以前把 `p` 里的东西全往
     * `result` 里塞，甚至在 `result` 为 null 时造一个半截 result —— 顶部"数据没加载到"横幅
     * 就是被它反复制造出来的。这里把白名单钉住：出现 ok/phase/ready/settings 之类就红。
     */
    const heartbeat = source.match(/const HEARTBEAT_KEYS = \[([\s\S]*?)\]/)
    t.ok(Boolean(heartbeat), '心跳有显式白名单（HEARTBEAT_KEYS）')
    if (heartbeat) {
      const keys = [...heartbeat[1].matchAll(/'([^']+)'/g)].map((match) => match[1])
      for (const forbidden of ['ok', 'phase', 'ready', 'layout', 'settings', 'features', 'products', 'docs', 'groups', 'workspace', 'fileStatus']) {
        t.eq(keys.includes(forbidden), false, `心跳白名单不含 ${forbidden}（它不负责这些）`)
      }
      t.ok(keys.includes('offpeak'), '心跳白名单里有 offpeak（时段是它的正职）')
    }
    t.eq(/inventory:\s*p\.inventory\s*\?\?\s*null/.test(source), false, '心跳不再用 `inventory: p.inventory ?? null` 清空清单')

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
          // 服务端真实形状是 `{ ok, workspace, result }`：pickPayload 优先读 result，
          // 用 data 包着会让面板读到包装壳（phase / onboarding 全部失效）。
          result: {
            phase: 'confirmed',
            /** 首次安装：引导应为未看状态（服务端逻辑归 r25；这里验"真的弹出来"） */
            onboarding: { seen: false },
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
          // 同 status：服务端真实形状是 { ok, result }，pickPayload 只读 result；
          // 且 loadPipeline 要求 result.ok 为真，否则整条结果被丢弃（清单永远不出现）
          result: {
            ok: true,
            phase: 'confirmed',
            confirmed: [{ path: '大肥鱼仓库/投递/a.txt' }],
            fresh: [],
            historical: [],
            ledger: { total: 1 },
            inventory: {
              // 按组分节 + 组内全选 + 清单内建组（2026-11-29）：没有 groups 的话这条渲染路径根本不会执行
              groups: [
                {
                  gid: '00',
                  name: '未分组',
                  count: 1,
                  newCount: 1,
                  historyCount: 0,
                  entries: [{ id: 'file:a.txt', label: 'a.txt', relPath: '大肥鱼仓库/投递/a.txt', role: 'user-material', checked: true, selectable: true }],
                },
                {
                  // 第二个组：用来验"展开的组沉到清单底部"（2026-11-30）
                  gid: '01',
                  name: '第二卷',
                  count: 1,
                  newCount: 0,
                  historyCount: 1,
                  entries: [{ id: 'file:b.txt', label: 'b.txt', relPath: '大肥鱼仓库/投递/b.txt', role: 'user-material', checked: false, selectable: true }],
                },
              ],
              entries: [
                { id: 'file:a.txt', label: 'a.txt', relPath: '大肥鱼仓库/投递/a.txt', role: 'user-material', checked: true, selectable: true },
                { id: 'file:b.txt', label: 'b.txt', relPath: '大肥鱼仓库/投递/b.txt', role: 'user-material', checked: false, selectable: true },
              ],
            },
            hasInventory: true,
            hasManifest: true,
            settings: { warnings: false },
            offpeak: { active: false },
          },
        }
      }
      if (action === 'settings') return { ok: true, data: { settings: {} } }
      if (action === 'docs-tree') return { ok: true, data: { categories: [], docsDir: '大肥鱼工作室/创作台/设定条目' } }
      // GET 快照（loadBook）：客户端读的是**顶层** worldbook / products
      return {
        ok: true,
        worldbook: { title: '世界书', sections: [{ name: '世界观', entries: [{ key: 'a', title: '甲条目', summary: '简介', detail: '详情，含关键词甲。' }] }] },
        products: {
          cwd: 'D:/tmp/ws',
          book: { exists: true, path: '大肥鱼工作室/成品库/世界书.html' },
          mindmap: {
            exists: true,
            path: '大肥鱼工作室/成品库/世界书思维导图.html',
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

    const bodyComponent = registered.find((item) => item.key === 'dsh-build-worldbook/pane')?.component ?? registered[0]?.component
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

    /**
     * 首次安装引导（2026-11-29）：`onboarding.seen === false` 时应自动弹出，
     * 并且四步里的第一步是「导入」。这里在**默认视图（流程页）**上断，切到世界书页之前。
     */
    const modalTitles = findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-modalTitle').map(textOf)
    t.ok(modalTitles.some((title) => title.includes('新手上路')), '首次安装应弹出新手引导')
    t.ok(modalTitles.some((title) => title.includes('导入')), '引导第一步是「导入」')
    const onboardButtons = findAll(tree, (node) => node.type === 'button').map(textOf)
    t.includes(onboardButtons, '下一步', '引导有「下一步」')
    t.includes(onboardButtons, '跳过 ✕', '引导可以跳过')
    // 步骤条（2026-11-30 改版）：四步一眼看全，当前一步高亮
    const stepChips = findAll(tree, (node) => /^wb-stepChip/.test(String(node?.props?.className ?? '')))
    t.eq(stepChips.length, 4, '引导顶部有四步步骤条')
    t.eq(stepChips.filter((node) => String(node.props.className).includes('on')).length, 1, '当前步骤高亮，且只有一个')
    t.match(textOf(stepChips[0]), /1.*导入/, '第一步是「导入」')

    // 点一下「下一步」，应走到第二块「面板介绍」（验步骤机，不只是验首屏）
    const nextBtn = findAll(tree, (node) => node.type === 'button' && textOf(node) === '下一步')[0]
    if (nextBtn?.props?.onClick) {
      nextBtn.props.onClick()
      for (let pass = 0; pass < 3; pass += 1) {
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
      t.ok(textOf(tree).includes('面板介绍'), '点「下一步」应走到「面板介绍」')
    }

    // ── 开屏（2026-12-07 静态版式）：中文 14 列网格 / 英文替换页 / 左下角品牌名切换 ──
    const splashOf = (root) => findAll(root, (node) => String(node?.props?.className ?? '').split(' ').includes('wb-splash'))
    t.eq(splashOf(tree).length, 1, '首次打开应出现开屏')
    /**
     * 退出只有一条路（2026-12-03 用户裁决，2026-12-07 保留）：
     * 整层与内层都**不接点击**，只有「让我们开始吧——」能进。
     */
    t.eq(typeof splashOf(tree)[0]?.props?.onClick, 'undefined', '开屏整层不接点击（不是点任意处就进）')
    const splashBody = findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-splashBody')[0]
    t.eq(typeof splashBody?.props?.onClick, 'undefined', '开屏正文层也不接点击（不再 stopPropagation 兜底）')
    const splashText = textOf(splashOf(tree)[0] ?? {})
    t.eq(splashText.includes('点这块幕'), false, '开屏不再提示「点任意处」')

    const poem = findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-poem')[0]
    t.ok(Boolean(poem), '中文页用 14 列网格（wb-poem）')
    const poemCells = poem ? poem.props.children : []
    t.eq(poemCells.length, 5, '中文页五行（不再与英文并排）')
    t.eq(
      poemCells.map((cell) => textOf(cell)).join('|'),
      '你的灵感也会|萌发|交织|填满我|那我也会是你的画布么？',
      '五行文字与设计稿逐字一致（无逗号）',
    )
    t.eq(
      poemCells.map((cell) => String(cell?.props?.className ?? '')).join(','),
      'wb-l1,wb-l2,wb-l3,wb-l4,wb-l5',
      '五行各带列位类名（对齐靠 .wb-lN 的 grid-column）',
    )
    /**
     * 版式守卫（2026-12-07）：把"对齐"从目测变成可回归的断言 ——
     * 从 CSS 里取出五行的起始列，再按字符序号算出每个字落在第几列，
     * 断言 萌↔也、交↔发、织↔填、填满我↔会是你。改字或改列号而不同步，这里就红。
     */
    const splashCss = source.slice(source.indexOf('.wb-poem{'), source.indexOf('/* 英文替换页'))
    const gridOf = (index) => {
      const hit = splashCss.match(new RegExp(`\\.wb-l${index}\\s*\\{[^}]*grid-column\\s*:\\s*(\\d+)\\s*/\\s*span\\s*(\\d+)`))
      return hit ? { start: Number(hit[1]), span: Number(hit[2]) } : null
    }
    const grid = [1, 2, 3, 4, 5].map(gridOf)
    t.eq(grid.map((item) => item?.start).join(','), '1,5,6,7,4', '五行起始列 = 设计稿 1 / 5 / 6 / 7 / 4')
    const poemLines = ['你的灵感也会', '萌发', '交织', '填满我', '那我也会是你的画布么？']
    const colAt = (lineNo, ch) => {
      const offset = poemLines[lineNo - 1].indexOf(ch)
      return offset < 0 || !grid[lineNo - 1] ? null : grid[lineNo - 1].start + offset
    }
    t.eq(colAt(1, '也'), colAt(2, '萌'), '也 ↔ 萌 同列')
    t.eq(colAt(2, '发'), colAt(3, '交'), '发 ↔ 交 同列')
    t.eq(colAt(3, '织'), colAt(4, '填'), '织 ↔ 填 同列')
    t.eq(colAt(4, '填'), colAt(5, '会'), '填 ↔ 会 同列')
    t.eq(colAt(4, '满'), colAt(5, '是'), '满 ↔ 是 同列')
    t.eq(colAt(4, '我'), colAt(5, '你'), '我 ↔ 你 同列')
    t.eq(
      grid.every((item) => item && item.start + item.span - 1 <= 14),
      true,
      '五行都不超出 14 列（不会裁字）',
    )
    t.eq(splashText.includes('Your inspiration'), false, '中文页不混排英文回声')

    // 左下角品牌名 = 语言开关；不是第二个按钮，也不新增元素（顶栏也有同名按钮，必须按类名限定在开屏内）
    const brand = findAll(splashOf(tree)[0], (node) => String(node?.props?.className ?? '').includes('wb-splashBrand'))[0]
    t.ok(Boolean(brand), '左下角「世界书助手」可点（切换语言）')
    const repaintSplash = () => {
      for (let pass = 0; pass < 3; pass += 1) {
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
    if (brand?.props?.onClick) {
      brand.props.onClick()
      repaintSplash()
      t.ok(textOf(splashOf(tree)[0] ?? {}).includes('Your inspiration will sprout'), '点品牌名切到英文页')
      t.eq(findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-poem').length, 0, '英文页不显示中文网格')
      t.ok(textOf(splashOf(tree)[0] ?? {}).includes('Will I also be your canvas'), '英文页带第二行')
      const brandEn = findAll(splashOf(tree)[0], (node) => String(node?.props?.className ?? '').includes('wb-splashBrand'))[0]
      brandEn?.props?.onClick?.()
      repaintSplash()
      t.ok(textOf(splashOf(tree)[0] ?? {}).includes('你的灵感也会'), '再点一次切回中文页')
    }

    const splashGo = findAll(tree, (node) => node.type === 'button' && textOf(node) === '让我们开始吧——')[0]
    t.ok(Boolean(splashGo), '开屏有「让我们开始吧——」按钮')
    if (splashGo?.props?.onClick) {
      splashGo.props.onClick()
      repaintSplash()
      t.eq(splashOf(tree).length, 0, '点「让我们开始吧」后开屏消失')
      // 本机重看入口：双击顶栏 build 号（只在浏览器里生效；测试里 localStorage 是桩，但状态要能复位）
      const buildSpan = findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-meta' && /^(v|\d{4}-)/.test(textOf(node)))[0]
      t.ok(Boolean(buildSpan?.props?.onDoubleClick), '顶栏「版本 · 构建号」可双击重看开屏')
      if (buildSpan?.props?.onDoubleClick) {
        buildSpan.props.onDoubleClick()
        repaintSplash()
        t.eq(splashOf(tree).length, 1, '双击版本号后开屏可重看')
      }
    }

    // ── 顶部标题 = 回首页（2026-12-03 用户要求：点产品名回首页，和通行习惯一致）──
    const repaint = () => {
      for (let pass = 0; pass < 3; pass += 1) {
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
    /**
     * ③ 产出区（2026-12-04 用户要求）：顺序跟「世界书」页四格一致，
     * 每行标题后面必须带**文件数**（`N 个文件` / `无`），数字跟当前组走。
     */
    const outTitles = findAll(tree, (n) => String(n?.props?.className ?? '') === 'wb-outTitle').map((n) => textOf(n))
    t.ok(outTitles.length >= 4, `产出区至少四行（实际 ${outTitles.length}）`)
    t.eq(
      outTitles.slice(0, 4).map((text) => text.replace(/：.*$/, '')).join('|'),
      '世界书|设定文档|思维导图|知识图谱',
      '产出区顺序 = 世界书页四格顺序',
    )
    t.eq(
      outTitles.slice(0, 4).every((text) => /(：\s*\d+ 个文件|：\s*无)$/.test(text)),
      true,
      '产出区每行都带文件数（N 个文件 / 无）',
    )

    const titleBtn = findAll(tree, (node) => node.type === 'button' && String(node?.props?.className ?? '').includes('wb-title'))[0]
    t.ok(Boolean(titleBtn), '顶部标题是按钮（点它可以回首页）')
    t.eq(titleBtn?.props?.['aria-label'], '回到首页', '标题带「回到首页」无障碍标签')
    const settingsBtn = findAll(tree, (node) => node.type === 'button' && textOf(node) === '设置')[0]
    if (titleBtn?.props?.onClick && settingsBtn?.props?.onClick) {
      settingsBtn.props.onClick()
      repaint()
      t.includes(textOf(tree), '版本迁移', '「设置」页已打开（有版本迁移）')
      /**
       * P13：设置卡顺序。
       *
       * 客户端原来有一个运行时守卫 `sortCards()`（对不上就 warn），它零调用、已被删除；
       * 现在顺序由 `settingsCards` 数组字面量决定（DOM 顺序 = 数组顺序），所以把顺序断言放到这里：
       * 谁改了数组顺序、或谁给卡片加了 CSS `order` 覆盖，这条会红。
       */
      const cardNodes = findAll(tree, (n) => String(n?.props?.className ?? '') === 'wb-dd card')
      const cardTitles = cardNodes.map((card) => {
        const value = findAll(card, (n) => String(n?.props?.className ?? '') === 'wb-ddValue')[0]
        return value ? textOf(value) : ''
      })
      t.eq(cardTitles.join('|'), '提示词|基础设置|高级设置|面板设置', '设置卡按声明顺序渲染（4 张，顺序与数组一致）')
      t.eq(
        cardNodes.filter((n) => n?.props?.style && n.props.style.order !== undefined).length,
        0,
        '设置卡不再用 CSS order 排序（DOM 顺序即数组顺序）',
      )
      titleBtn.props.onClick()
      repaint()
      t.eq(textOf(tree).includes('版本迁移'), false, '点标题回到首页（设置页已离开）')
    }

    // ── 待确认清单：面板内浮动大页（2026-11-30 定稿）──
    //
    // 用户否掉了"在滚动流里贴底"的方案：两个组同时展开时先展开的仍会被挤出视野。
    // 现在整块清单脱离载入区：点开 → 绝对定位铺满 .wb-body；上半是展开的组，
    // 下半是"其余分组"的胶囊（点一下展开、本身也是拖放目标）。
    const byClass = (name) => findAll(tree, (node) => String(node?.props?.className ?? '') === name)
    const rerender = () => {
      for (let pass = 0; pass < 3; pass += 1) {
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

    t.eq(byClass('wb-sheet').length, 0, '清单默认不展开（不占载入区高度）')
    const sheetTrigger = byClass('wb-ddHead wb-ddHeadBtn')[0]
    t.ok(Boolean(sheetTrigger), '载入区应有清单入口（.wb-ddHeadBtn）')
    if (sheetTrigger?.props?.onClick) {
      sheetTrigger.props.onClick()
      rerender()
      t.eq(byClass('wb-sheet').length, 1, '点开入口应出现面板内浮动大页')
      t.eq(byClass('wb-sheetMain').length, 1, '大页上半是主区（展开的组）')
      t.eq(byClass('wb-sheetDock').length, 1, '大页下半是停靠区（其余分组）')
      // 必须是定位外壳 .wb-shell 的子节点（不是可滚动的 .wb-body）：绝对定位相对它铺满，
      // 面板内容滚动时大页也不会跟着跑
      const bodyNode = byClass('wb-shell')[0]
      t.ok(
        Boolean(bodyNode) && findAll(bodyNode, (node) => String(node?.props?.className ?? '') === 'wb-sheet').length === 1,
        '大页挂在 .wb-shell 里（局限在面板内且不随滚动偏移）',
      )
      t.eq(byClass('wb-dockChip').length, 2, '未展开的组以胶囊形式停在底部')

      // 提交确认回退到载入区那颗按钮（清单开着时它就地变成「提交确认」），大页头部不再有它
      const sheetHeadText = textOf(byClass('wb-sheetHead')[0])
      t.notOk(sheetHeadText.includes('提交确认'), '大页头部不再放「提交确认」')
      t.includes(sheetHeadText, '收起', '大页头部只留收起')
      const confirmBtn = findAll(tree, (node) => node?.type === 'button').map(textOf).filter((label) => label === '提交确认')
      t.eq(confirmBtn.length, 1, '载入区那颗按钮应就地变成「提交确认」（且只有一个）')
      t.eq(byClass('wb-dd wb-details wb-grpBox').length, 0, '没有展开组时主区是空的')

      const chips = byClass('wb-dockChip')
      if (chips[0]?.props?.onClick) {
        chips[0].props.onClick()
        rerender()
        t.eq(byClass('wb-dockChip').length, 1, '展开一组后停靠区少一个胶囊')
        t.eq(byClass('wb-dd wb-details wb-grpBox').length, 1, '展开的组出现在主区')
        // 「全选本组」行吸顶：组内条目滚很长时它还在顶上
        const selectAllRow = findAll(tree, (node) => String(node?.props?.className ?? '') === 'wb-row wb-allRow')
        t.eq(selectAllRow.length, 1, '展开的组里「全选本组」行带吸顶类')
        const restChip = byClass('wb-dockChip')[0]
        t.ok(typeof restChip?.props?.onDrop === 'function', '停靠区胶囊本身就是拖放目标（不展开也能归类）')
      }
    }

    const clientCss = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
    t.match(clientCss, /\.wb-sheet\{position:absolute;left:0;right:0;top:40%;bottom:0/, '大页从载入区底边开始（默认 40%，打开时按锚点实测覆盖）')
    t.includes(clientCss, "key: 'loadEnd'", '载入区末尾要有 0 高度锚点（量它的位置决定大页 top）')
    t.includes(clientCss, 'style: sheetTop > 0', '大页打开时应使用实测 top')
    // 组框固定：主区不滚，组内列表自己滚，组名与全选不动
    t.match(clientCss, /\.wb-sheetMain\{flex:1;min-height:0;overflow:hidden/, '主区不滚动（否则组名会被拉走）')
    t.match(clientCss, /\.wb-grpBox\{flex:1;min-height:0;display:flex;flex-direction:column/, '每个组框按剩余空间等分并固定')
    t.match(clientCss, /\.wb-grpBox>\.wb-list\{flex:1;min-height:0;overflow:auto/, '只有组内条目列表滚动')
    t.match(clientCss, /\.wb-sheetDock\{flex:none;height:20%/, '停靠区占大页下方五分之一')
    t.match(clientCss, /\.wb-dockChips\{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column/, '分组列表竖排且可滚动')
    t.match(clientCss, /\.wb-allRow\{position:sticky;top:0/, '「全选本组」要吸顶')
    t.match(clientCss, /\.wb-shell\{position:relative;flex:1;min-height:0/, '.wb-shell 必须是定位外壳（不滚动的父级）')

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







