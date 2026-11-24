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

const { handlePanelRequest, PANEL_ACTIONS } = await load('src/server/panel-api.mjs')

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
        t.eq(PANEL_ACTIONS.length, 10, '动作表 10 条（这就是 §6.7 的三态表的落点）')

        const status = await post({ action: 'status' })
        t.eq(status.status, 200, 'status 走通')
        t.eq(status.body.ok, true, 'status ok')
        t.eq(status.body.data.version, '2.1.0', '版本从 package.json 现读')
        t.eq(status.body.data.group.gid, '00', '默认组 00')
        t.ok(status.body.data.features.read === true, 'features 默认 read 开')
        t.ok(status.body.data.paths.docs.endsWith('设定条目'), '回执里给出 docs 路径')
        t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '工作区')), 'status 顺手把工作区目录建好')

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
        t.match(read.body.data.markdown, /^<!-- 天使 · /, 'read 带水印（与工具同源）')

        const noRev = await post({ action: 'write', mode: 'update', sid: created.body.data.sid, markdown: docText({ title: '天使', detail: 'x' }), reason: '缺 baseRev' })
        t.eq(noRev.body.code, 'REV_CONFLICT', '面板同样强制 baseRev（与工具同源）')

        const okRev = await post({ action: 'write', mode: 'update', sid: created.body.data.sid, baseRev: 1, markdown: docText({ title: '天使', detail: '面板改过。' }), reason: '面板改' })
        t.eq(okRev.body.data.rev, 2, '带 baseRev 改成功，rev=2')

        const exported = await post({ action: 'export', kind: 'book', format: 'html' })
        t.eq(exported.body.ok, true, '面板导出成功')
        t.eq(exported.body.data.path, '大肥鱼工作室/成品/世界书.html', '导出落到 成品/')
        t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '成品', '世界书.html')), '成品真的在盘上')

        const mindmap = await post({ action: 'export', kind: 'mindmap', format: 'html' })
        t.eq(mindmap.body.ok, true, '导图导出成功')

        const outside = await post({ action: 'export', kind: 'book', format: 'html', outDir: '../外面' })
        t.eq(outside.body.code, 'INVALID_NAME', 'outDir 越界被拒（禁止事项 16）')

        const features = await post({ action: 'features', patch: { graph: true } })
        t.eq(features.body.data.features.graph, true, '面板能开 graph 开关（2.0 时代只有工具能做）')
        const back = await post({ action: 'features', patch: { graph: false } })
        t.eq(back.body.data.features.graph, false, '也能关')

        const groups = await post({ action: 'groups', create: '第二卷' })
        t.eq(groups.body.data.created.gid, '01', '面板能建组')
        const bound = await post({ action: 'groups', bind: '01' })
        t.eq(bound.body.ok, true, '面板能绑组（D-25：绑定只由面板写）')
        const status2 = await post({ action: 'status' })
        t.eq(status2.body.data.group.gid, '01', '绑组后 status 跟着变')

        const deleted = await post({ action: 'delete', sid: created.body.data.sid, baseRev: 2, reason: '面板删' })
        t.eq(deleted.body.ok, true, '面板能软删')

        // 只读通道不许写
        const getWrite = await handlePanelRequest({ method: 'GET', body: { action: 'write', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(getWrite.body.code, 'INVALID_CONTENT', 'GET 通道拒绝写动作（只读）')
        const getStatus = await handlePanelRequest({ method: 'GET', body: { action: 'status', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(getStatus.body.ok, true, 'GET 通道可以取 status')

        // 工作区不可信/不可用
        // 三级解析：sessionId → sessions.get(id).header.cwd（自动跟随，不靠面板刷新）
        const fakeSessions = { async get(id) { return id === 'sess-A' ? { header: { cwd: ws.cwd } } : null } }
        const bySession = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A' }, config, sessions: fakeSessions })
        t.eq(bySession.body.ok, true, 'sessionId 能解析到工作区（sessions 服务）')
        t.eq(bySession.body.data.workspaceSource, 'session', '来源标注为 session（不是客户端缓存）')
        t.eq(bySession.body.data.sessionId, 'sess-A', '回执回显 sessionId')
        const byExplicit = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: 'sess-A', cwd: ws.cwd, cwdExplicit: true }, config, sessions: fakeSessions })
        t.eq(byExplicit.body.data.workspaceSource, 'explicit', '用户显式选择优先于 sessions')
        const unknownSession = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: '不存在' }, config, sessions: fakeSessions })
        t.eq(unknownSession.body.code, 'WORKSPACE_UNRESOLVED', '会话查不到且无 cwd → WORKSPACE_UNRESOLVED（不猜）')

        const noCwd = await handlePanelRequest({ method: 'POST', body: { action: 'status' }, config })
        t.eq(noCwd.body.code, 'WORKSPACE_UNRESOLVED', '没带工作区 → WORKSPACE_UNRESOLVED')
        t.eq(noCwd.status, 400, 'HTTP 400')
        const badCwd = await handlePanelRequest({ method: 'POST', body: { action: 'status', cwd: path.join(ws.cwd, '不存在') }, config })
        t.eq(badCwd.body.code, 'WORKSPACE_UNRESOLVED', '不存在的目录 → WORKSPACE_UNRESOLVED')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 浏览器半包契约 ─────────────────────────────────── */
    {
      const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      t.eq(/<[A-Za-z]/.test(source.replace(/<!--[\s\S]*?-->/g, '')), false, 'client.js 里没有 JSX（纯 h() 调用）')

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
      t.eq(captured.id, 'dsh-worldbook', '模块 id 与包名一致')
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
    }
  },
}
