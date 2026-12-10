// 契约守卫（2026-11-27 新增）：把"发出去必炸"的三类漂移钉在测试里。
//
// 为什么要有这一套：1868 条断言全绿，但发布包漏了 `src/`、`wb_append` 的参数名不在 schema 里、
// `wb_graph{action:"link"}` 被 schema 挡在门外 —— 三件事都是"测试全绿、用户装不上"。
// 根因是断言只测函数、不测**包**与**schema 本身**。这套只做静态守卫，不碰业务逻辑：
//   ① `files` 必须覆盖 `main` 可达的每一个文件（否则 npm 包缺文件）
//   ② 每个注册工具的 `parameters` 必须是非空 object schema（否则旧名挂 null 会 TypeError）
//   ③ 旧名别名的 schema 必须与它的真实参数一致（wb_append 要 markdown_text、wb_graph 要 link）
//   ④ PANEL_TOOL 指到的主名必须真的注册过（面板不会点到一个不存在的工具）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 抓一个模块里的相对 import（静态 + 动态 import()）。 */
function relativeImportsOf(file) {
  const text = fs.readFileSync(file, 'utf8')
  const out = new Set()
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) out.add(match[1])
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) out.add(match[1])
  return [...out]
}

/** 从入口出发，收集它可达的全部文件（相对包根，正斜杠）。 */
function reachableFiles(entryRel) {
  const seen = new Set()
  const queue = [entryRel]
  while (queue.length > 0) {
    const rel = queue.pop()
    if (seen.has(rel)) continue
    seen.add(rel)
    const abs = path.join(ROOT, rel)
    if (!fs.existsSync(abs)) continue
    for (const spec of relativeImportsOf(abs)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec.replace(/\\/g, '/')))
      queue.push(resolved)
    }
  }
  return [...seen]
}

/** `files` 白名单能不能覆盖这个相对路径。 */
function coveredByFiles(filesList, rel) {
  return filesList.some((entry) => {
    const clean = String(entry).replace(/^\.\//, '').replace(/\/$/, '')
    return rel === clean || rel.startsWith(`${clean}/`)
  })
}

export const suite = {
  name: 'r16/契约守卫（发布包覆盖 · schema 非空 · 旧名 schema · 面板映射）',
  layer: 'infra',
  kind: 'new',
  batch: 'R16',
  async run(t) {
    const pkg = readJson(path.join(ROOT, 'package.json'))
    const filesList = Array.isArray(pkg.files) ? pkg.files : []

    /* ── ① 发布包必须覆盖 main 的全部可达文件 ───────────────────────── */
    const entry = String(pkg.main ?? './index.js').replace(/^\.\//, '')
    const reachable = reachableFiles(entry)
    const missing = reachable.filter((rel) => !coveredByFiles(filesList, rel))
    t.eq(missing.length, 0, missing.length === 0 ? `${reachable.length} 个可达文件都在 files 里` : `files 漏了：${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` 等 ${missing.length} 个` : ''}`)
    t.ok(reachable.length >= 20, `入口可达文件数看起来是真的（${reachable.length}）`)
    t.ok(coveredByFiles(filesList, 'src/index.js') || coveredByFiles(filesList, 'src'), 'files 里有 src（2.1.0 曾漏掉，npm 装上直接 ERR_MODULE_NOT_FOUND）')
    t.eq(filesList.includes('test'), true, '测试目录随包发布（用户机器上可自证：node test/run.mjs）')
    t.eq(filesList.includes('tools'), false, '禁止 tools/ 进发布包')

    /* ── ② engines 与 node:sqlite 的实际门槛对齐 ───────────────────── */
    const nodeRange = String(pkg.engines?.node ?? '')
    const nodeMinor = Number((nodeRange.match(/>=\s*22\.(\d+)/) ?? [])[1] ?? NaN)
    t.ok(Number.isFinite(nodeMinor) ? nodeMinor >= 13 : /23\.|24\./.test(nodeRange), `engines.node 覆盖 node:sqlite 免 flag 的版本（现在 ${nodeRange}）`)

    /* ── ②' README ⇄ 代码 一致性（缺口 2，2026-12-02）───────────────────
     * 目录改名之后两份 README 都还写着「工作区/成品」，兼容性表也还写着旧 Node 下限 ——
     * 文档漂移没有任何守卫，全靠人记得改。这里把它钉住：目录块只认新名，engines 对得上。 */
    for (const readme of ['README.md', 'README.en.md']) {
      const text = fs.readFileSync(path.join(ROOT, readme), 'utf8')
      const layoutBlock = (text.match(/```[\s\S]*?```/g) ?? []).find((block) => block.includes('未分组') && block.includes('设定')) ?? ''
      t.ok(layoutBlock.includes('未分组'), `${readme} 的目录块有默认组「未分组」`)
      t.ok(layoutBlock.includes('设定'), `${readme} 的目录块用新名「设定」`)
      t.ok(layoutBlock.includes('成品'), `${readme} 的目录块用新名「成品」`)
      t.ok(layoutBlock.includes('工作区'), `${readme} 的目录块有「工作区」`)
      t.eq(/创作台|成品库/.test(layoutBlock), false, `${readme} 的目录块不再出现旧名（创作台/成品库）`)

      const nodeRow = (text.match(/^\|\s*Node\s*\|.*$/m) ?? [''])[0]
      const floor = (String(pkg.engines?.node ?? '').match(/(\d+)\.(\d+)/) ?? []).slice(1).join('.')
      t.ok(floor ? nodeRow.includes(floor) : true, `${readme} 的 Node 下限与 package.json 一致（${floor}）`)

      const dshRow = (text.match(/^\|\s*DSH\s*\|.*$/m) ?? [''])[0]
      t.ok(dshRow.includes(String(pkg.engines?.dsh ?? '')), `${readme} 的 DSH 下限与 package.json 一致`)
    }

    /* ── ②'' 打包面（缺口 6，2026-12-02）───────────────────────────────
     * 「npm 装出来的包能跑」以前只靠人上去试。这里退一步做**可判定的部分**：
     * package.json 的 files 必须覆盖运行期真的会读到的每一处（入口/源码/脚本/技能/语言包/资源）。
     * 真跑 `npm pack` 需要 npm 与网络，属于发布流水线，不在单测里装作验过。 */
    const filesField = JSON.stringify(pkg.files ?? [])
    for (const need of ['index.js', 'client.js', 'dist', 'src', 'scripts', 'skills', 'locale', 'assets']) {
      t.ok(filesField.includes(need), `package.json 的 files 覆盖 ${need}（否则装出来的包缺文件）`)
    }

    /* ── ③ 注册出来的 schema 与旧名别名 ─────────────────────────────── */
    const { bootPlugin } = await import('../support/plugin.mjs')
    const plugin = await bootPlugin({ dataDir: path.join(ROOT, 'test', '.tmp-r16-data') })
    const catalog = await import(`file:///${path.join(ROOT, 'src', 'tool-catalog.mjs').replace(/\\/g, '/')}`)

    t.eq(plugin.tools.size, catalog.TOOL_CATALOG.length, '注册数 = 主名数（旧名别名已摘除）')

    for (const [name, definition] of plugin.tools) {
      const params = definition.parameters
      t.ok(params && params.type === 'object', `${name} 的 parameters 是 object schema`)
      // wb_status 这类不吃参数的工具允许空 properties，但必须**有** properties 对象
      t.ok(params?.properties && typeof params.properties === 'object', `${name} 的 parameters 带 properties 对象`)
      t.eq(typeof definition.execute, 'function', `${name} 有 execute`)
    }
    const withParams = [...plugin.tools.values()].filter((definition) => Object.keys(definition.parameters?.properties ?? {}).length > 0)
    t.ok(withParams.length >= plugin.tools.size - 1, `几乎每个工具都有参数声明（${withParams.length}/${plugin.tools.size}）`)

    // 旧名别名已在 2.2 摘除（2026-11-30），这里不再验旧名 schema

    // 主名的 schema 必须声明实现真的会读的参数
    const writeDef = plugin.tools.get('wb_write')
    t.ok(Boolean(writeDef?.parameters?.properties?.markdown), 'wb_write 声明了 markdown')
    const lineageDef = plugin.tools.get('wb_lineage')
    t.ok(Boolean(lineageDef?.parameters?.properties?.out), 'wb_lineage 声明了 out（导出演变 Markdown 要用）')
    t.ok(Boolean(lineageDef?.parameters?.properties?.all), 'wb_lineage 声明了 all')

    /* ── ④ 面板映射指到的主名必须真的注册过 ─────────────────────────── */
    for (const [panelAction, tool] of Object.entries(catalog.PANEL_TOOL)) {
      t.ok(plugin.tools.has(tool), `面板动作 ${panelAction} → ${tool} 是已注册的工具`)
    }
    for (const entryRow of catalog.TOOL_CATALOG) {
      t.ok(catalog.CATEGORIES.some((category) => category.id === entryRow.category), `${entryRow.tool} 的分类 ${entryRow.category} 合法`)
      t.ok(plugin.tools.has(entryRow.tool), `catalog 里的 ${entryRow.tool} 真的注册了`)
    }

    /**
     * 覆盖率（原 r12 的唯一独有断言，2026-12-02 合并进来，删掉一整个套件）：
     * 「19 个工具都注册了」r16 已经验；这里只补「每个工具都真的在测试里被调过」——
     * 否则某个工具可以大半年没人跑过、坏了也不知道。
     */
    const testCorpus = []
    const walkTests = (dir, depth) => {
      if (depth > 3) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkTests(full, depth + 1)
        else if (entry.name.endsWith('.mjs')) testCorpus.push(fs.readFileSync(full, 'utf8'))
      }
    }
    walkTests(path.join(ROOT, 'test'), 0)
    const corpusText = testCorpus.join('\n')
    const uncovered = catalog.TOOL_CATALOG.map((row) => row.tool).filter((name) => !corpusText.includes(name))
    t.eq(uncovered.length, 0, `每个工具都在测试里被调用过${uncovered.length ? '：缺 ' + uncovered.join(', ') : ''}`)

    /* ── ⑤ 面板路由注册链：connection.fetch.register → fetch → Response ── */
    // 以前这条链一次都没被测试执行过（假 ctx 不支持 connection/sessions），
    // 所以"路由没注册 / 返回的不是 Response / requestBody 写错"全都能绿到用户机器上。
    const { makeWorkspace } = await import('../support/workspace.mjs')
    const ws = await makeWorkspace({ name: 'contract-guards' })
    try {
      const routed = await bootPlugin({
        dataDir: ws.dataDir,
        withConnection: true,
        sessions: {
          async get(id) {
            return { header: { id, cwd: ws.cwd } }
          },
        },
      })
      t.eq(routed.panelRoutes.length, 1, '面板路由注册了一次')
      const route = routed.panelRoutes[0] ?? {}
      t.eq(route.path, '/api/worldbook', '面板路由路径')
      t.eq(route.methods, ['GET', 'POST'], '面板路由方法')
      t.eq(route.requestBody, 'buffered', '面板路由要 buffered body')
      t.eq(typeof route.fetch, 'function', '面板路由给了 fetch 处理函数')

      const response = await route.fetch({ method: 'GET', body: { action: 'status', sessionId: ws.sessionId }, headers: {} })
      t.ok(response instanceof Response, 'fetch 返回的是标准 Response（宿主只认这个）')
      t.eq(response.status, 200, 'GET status 回 200')
      t.eq(response.headers.get('content-type'), 'application/json; charset=utf-8', 'Response 的 content-type 是 JSON')
      const payload = await response.json()
      t.eq(payload.ok, true, 'Response 体是成功回执')
      t.eq(payload.data?.core, 'status', '回执落到 status 内核动作')
      t.eq(payload.workspace, ws.cwd, '回执里带着解析出来的工作区')

      // 不带 action 的裸 GET 也必须能用（面板首帧就是这么问的）
      const bare = await route.fetch({ method: 'GET', body: { sessionId: ws.sessionId }, headers: {} })
      const bareBody = await bare.json()
      t.eq(bare.status, 200, '裸 GET 回 200')
      t.ok(bareBody.ok === true, '裸 GET 也给成功回执')

      /**
       * 宿主把 body 当**文本/字节**递过来时，动作也必须能认出来（2026-11-28 实盘 bug）。
       *
       * 现场：`panel-requests.log` 里全是 `POST {}` —— `request.body` 不是现成对象，
       * `body.action` 读不到，于是每次请求都掉进"无 action 的快照分支"，回执里没有 phase，
       * 面板的「检查工作区 → 智能导入」永远不切换。这里把三种形态都钉住。
       */
      for (const [label, payload] of [
        ['JSON 文本', JSON.stringify({ action: 'status', sessionId: ws.sessionId })],
        ['字节', Buffer.from(JSON.stringify({ action: 'status', sessionId: ws.sessionId }), 'utf8')],
        ['query 文本', `action=status&sessionId=${encodeURIComponent(ws.sessionId)}`],
      ]) {
        const probe = await route.fetch({ method: 'POST', body: payload, headers: {} })
        const probeBody = await probe.json()
        t.eq(probeBody.ok, true, `${label} 形态的 body 被解析（回执 ok）`)
        t.eq(probeBody.data?.core, 'status', `${label} 形态能认出 action=status（不是掉进快照分支）`)
        t.ok(typeof probeBody.result?.phase === 'string', `${label} 形态的回执带 phase（按钮判据）`)
      }

      /**
       * 实盘形状：宿主递进来的是 **Web Request**（`body` 是 ReadableStream，键都在原型上）。
       * 这正是 2026-11-28 面板"有工作区但按钮不动"的现场，必须钉住。
       */
      const webRequest = new Request('http://127.0.0.1/api/worldbook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', sessionId: ws.sessionId }),
      })
      const webResponse = await route.fetch(webRequest)
      const webBody = await webResponse.json()
      t.eq(webBody.ok, true, 'Web Request 形态：有回执')
      t.eq(webBody.data?.core, 'status', 'Web Request 形态能认出 action=status（ReadableStream 被读出来了）')
      t.ok(typeof webBody.result?.phase === 'string', 'Web Request 形态的回执带 phase（按钮会切换）')

      // 只读 GET 不该建目录：删掉成品目录后再 GET，目录不应该被建回来
      const productsDir = path.join(ws.cwd, '大肥鱼工作室', '成品库')
      fs.rmSync(productsDir, { recursive: true, force: true })
      await route.fetch({ method: 'GET', body: { sessionId: ws.sessionId }, headers: {} })
      t.eq(fs.existsSync(productsDir), false, '只读 GET 不建目录（2026-11-27 修）')

      // 未登记的显式 cwd 必须被拒（写入口不能凭一个绝对路径就建库）
      const outside = path.join(ROOT, 'test', '.tmp-r16-untrusted')
      fs.mkdirSync(outside, { recursive: true })
      const rejected = await route.fetch({ method: 'POST', body: { action: 'status', sessionId: 'ghost', cwd: outside, cwdExplicit: true }, headers: {} })
      const rejectedBody = await rejected.json()
      t.eq(rejectedBody.code, 'WORKSPACE_UNRESOLVED', '未登记的显式 cwd 被拒（不越界建目录）')
      fs.rmSync(outside, { recursive: true, force: true })

      /**
       * ── P4：请求日志不能再把「参数本身是结论」的动作截断（2026-12-02）──
       *
       * 实机现场：三条 confirm 行 342–540 字符，`selected` 断在第一个元素、`roles` 整块丢失，
       * 于是「当时到底勾了哪些来源」永远查不出来 —— 而那是定位 P1 最想要的数据。
       */
      await route.fetch({
        method: 'POST',
        body: { action: 'confirm', sessionId: ws.sessionId, selected: ['file:a', 'file:b', 'file:c'], roles: { 'file:a': 'user-material' }, revoke: ['file:z'] },
        headers: {},
      })
      const reqLog = path.join(ws.dataDir, 'panel-requests.log')
      const logLines = fs.readFileSync(reqLog, 'utf8').trim().split('\n')
      const confirmLine = [...logLines].reverse().find((line) => line.includes('confirm')) ?? ''
      t.ok(confirmLine.includes('selectedCount'), 'P4：confirm 行要带结构化 summary（selectedCount）')
      t.match(confirmLine, /"selectedCount":3/, 'P4：勾选条数要落盘（3 条）')
      t.match(confirmLine, /"rolesCount":1/, 'P4：roles 数量要落盘')
      t.match(confirmLine, /"revokeCount":1/, 'P4：撤销数量要落盘')
      t.match(confirmLine, /parsedKeys=.*selected/, 'P4：解析后的键名要落盘（旧版 stream body 恒为「空」）')

      /**
       * ── P5：两个会话交替解析工作区，不该每次请求都重写 last-workspace.json ──
       *
       * 现场：一次抓取里该文件 1718 行 ≈ 573 次写，而同期面板请求 798 条 ——
       * 单值 memo 在 A/B 交替时每请求失效。
       */
      const lastWsFile = path.join(ws.dataDir, 'last-workspace.json')
      // 先各自热身一次（每个会话的第一笔写是允许的），之后再量"是否反复重写"
      await route.fetch({ method: 'GET', body: { sessionId: ws.sessionId }, headers: {} })
      await route.fetch({ method: 'GET', body: { sessionId: 'alternate-session' }, headers: {} })
      const wsMtimeBefore = fs.existsSync(lastWsFile) ? fs.statSync(lastWsFile).mtimeMs : null
      t.ok(wsMtimeBefore !== null, 'last-workspace.json 应已生成')
      for (let i = 0; i < 6; i += 1) {
        await route.fetch({ method: 'GET', body: { sessionId: i % 2 === 0 ? ws.sessionId : 'alternate-session' }, headers: {} })
      }
      t.eq(fs.statSync(lastWsFile).mtimeMs, wsMtimeBefore, 'P5：30 秒内交替会话不该反复重写 last-workspace.json')
    } finally {
      ws.cleanup()
    }

    /* ── ⑥ 两张 RETIRED 表必须同源（Host 9 条 ↔ 客户端 9 条）─────────── */
    // 它们只能人工保持同步（client.js 不能 import Host 模块），所以用一条守卫钉住。
    const host = await import(`file:///${path.join(ROOT, 'src', 'server', 'index.mjs').replace(/\\/g, '/')}`)
    const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

    /**
     * ── rc.5 元数据 / 声明守卫（2026-12-02）───────────────────────────────
     *
     * 这几条都是「RC5 兼容性校验」里抓到的缺口，用断言钉住，防止下次又漂：
     *   ① locale 自述只讲已实现的工具（旧版还在列 5 个已移除的旧名）；
     *   ② engines.node 与运行时要求对齐（存储层用 node:sqlite，22 上是 experimental）；
     *   ③ files 覆盖 icon / locale / docs / assets（漏 assets 会丢市场卡片图）；
     *   ④ dsh.client 三键与 ./client、./locale、./icon 导出齐全；
     *   ⑤ 可见文案走 locale 服务且**必须有中文兜底**（rc.3 没有该服务）。
     */
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    const locales = ['zh', 'en'].map((id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', `${id}.json`), 'utf8')))

    const REMOVED_TOOLS = ['wb_append', 'wb_export_', 'wb_mindmap', 'wb_evolution']
    for (const [index, doc] of locales.entries()) {
      const lang = ['zh', 'en'][index]
      const description = String(doc?.meta?.description ?? '')
      t.ok(description.length > 40, `locale/${lang}.json 有实质 meta.description`)
      for (const banned of REMOVED_TOOLS) {
        // wb_export_book 是现役工具，所以只禁 `wb_export_` 之外的旧名精确形态
        const hit = banned === 'wb_export_' ? /wb_export(?![_a-z])/.test(description) : description.includes(banned)
        t.eq(hit, false, `locale/${lang}.json 自述不含已移除的工具名（${banned.replace('_', '')}）`)
      }
      t.ok(/19\s*(个|wb_)/.test(description), `locale/${lang}.json 写明 19 个工具`)
    }
    t.ok(fs.existsSync(path.join(ROOT, locales[0].meta.detail)), 'zh 的 meta.detail 文件存在')
    t.ok(fs.existsSync(path.join(ROOT, locales[1].meta.detail)), 'en 的 meta.detail 文件存在')

    const nodeFloor = String(manifest?.engines?.node ?? '')
    const floor = Number((/(\d+)\.(\d+)/.exec(nodeFloor) ?? []).slice(1).reduce((acc, part, i) => acc + Number(part) * (i === 0 ? 1000 : 1), 0))
    t.ok(floor >= 24009, `engines.node 覆盖 Node 24.9+（现在 ${nodeFloor}）`)
    t.ok(typeof manifest?.engines?.dsh === 'string' && manifest.engines.dsh.startsWith('>='), 'engines.dsh 是 >= 范围（rc 预发布版也能被 includePrerelease 接受）')

    for (const need of ['cordis.patch.yml', 'icon.svg', 'locale', 'docs', 'assets', 'index.js', 'client.js']) {
      t.eq((manifest.files ?? []).includes(need), true, `files 覆盖 ${need}`)
    }
    for (const path2 of ['assets/icon-180.png', 'docs/DETAIL.md', 'docs/DETAIL.zh.md']) {
      t.eq(fs.existsSync(path.join(ROOT, path2)), true, `${path2} 真的存在（声明了就不能缺）`)
    }

    t.eq(manifest?.dsh?.client?.platform, 'web', 'dsh.client.platform = web')
    t.eq(manifest?.dsh?.client?.immediately, true, 'dsh.client.immediately = true')
    t.ok(Array.isArray(manifest?.dsh?.client?.inject) && manifest.dsh.client.inject.length > 0, 'dsh.client.inject 非空')
    for (const sub of ['./client', './locale/*.json', './icon']) {
      t.eq(typeof manifest.exports?.[sub], 'string', `exports 保留 ${sub}`)
    }

    /* ⑤ 文案：走 locale 服务 + 中文兜底（rc.3 没有 ctx.locale，必须还能显示） */
    t.includes(clientSrc, 'resolveText', '可见文案接 Client locale 服务（ctx.locale.resolveText）')
    t.includes(clientSrc, 'return zh', '服务缺席时回退中文（兼容 rc.3）')
    t.includes(clientSrc, "tr('刷新', 'Refresh')", '顶层按钮文案已走 tr()')
    t.eq((clientSrc.match(/\btr\('/g) ?? []).length >= 10, true, '至少 10 处可见文案走 tr()')

    /**
     * ⑥ 打包器形状守卫（2026-12-02 踩到）：`build-dist` 按行首的 `export ` 切模块，
     * 一旦某处注释和 export 粘在同一行（注释结束符紧跟 export），那个模块不会被包进
     * 工厂里，dist 里就留下一个裸 export → import 时报 "Unexpected token 'export'"。
     * 注意：这条注释本身也不能写出「星号斜杠 + export」的连写，否则会把注释提前结束。
     */
    const srcFiles = []
    const walkSrc = (dir, depth) => {
      if (depth > 4) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkSrc(full, depth + 1)
        else if (entry.name.endsWith('.mjs')) srcFiles.push(full)
      }
    }
    walkSrc(path.join(ROOT, 'src'), 0)
    // 只抓"同一行"的粘连（注释结束符后面只允许空格/制表符，不允许换行）
    const glued = srcFiles.filter((file) => /\*\/[ \t]*export\s/.test(fs.readFileSync(file, 'utf8')))
    t.eq(glued.length, 0, `没有"注释和 export 粘在一行"（会破坏 dist 打包）：${glued.map((f) => path.relative(ROOT, f)).join(', ')}`)
  },
}

