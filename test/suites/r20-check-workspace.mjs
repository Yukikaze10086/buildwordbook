// R20：面板「检查工作区 → 智能导入」这条动线的**判据**在服务端是否成立。
//
// 用户报过"点完检查工作区，按钮没变成智能导入"。按钮的判据是客户端一行：
//     const wsReady = phase !== 'idle'   // phase 来自回执 payload.phase
// 所以"按钮不变"只有两种可能：① 回执没到（phase 一直是初始的 idle）；② 回执到了但 phase 仍是 idle。
// 这套把 ② 钉死：只要 check_workspace 成功，回执必须满足"按钮会切换"的全部条件。
// ① 属于链路问题，由客户端「诊断信息 → 自检」与 r16 的面板路由断言覆盖。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const url = (p) => `file:///${p.replace(/\\/g, '/')}`

export const suite = {
  name: 'r20/检查工作区动线（回执必须让按钮变成「智能导入」）',
  layer: 'panel',
  kind: 'new',
  batch: 'R20',
  async run(t) {
    const { bootPlugin } = await import('../support/plugin.mjs')
    const { makeWorkspace } = await import('../support/workspace.mjs')
    const host = await import(url(path.join(ROOT, 'src', 'server', 'index.mjs')))
    const legacy = await import(url(path.join(ROOT, 'src', 'server', 'panel-legacy.mjs')))

    const ws = await makeWorkspace({ name: 'check-workspace' })
    try {
      const plugin = await bootPlugin({
        dataDir: ws.dataDir,
        withConnection: true,
        sessions: { async get(id) { return { header: { id, cwd: ws.cwd } } } },
      })
      const route = plugin.panelRoutes[0]
      t.ok(Boolean(route), '面板路由已注册（否则客户端一个回执都收不到）')
      if (!route) return

      const post = async (action, extra = {}) => {
        const response = await route.fetch({ method: 'POST', body: { action, sessionId: ws.sessionId, ...extra }, headers: {} })
        const body = await response.json()
        // 客户端的 pickPayload：有 result 对象就取 result
        const payload = body?.result && typeof body.result === 'object' ? body.result : body
        return { status: response.status, body, payload }
      }

      const before = await post('status')
      t.eq(before.body.ok, true, 'status 回执 ok')
      t.ok(Array.isArray(before.body.warnings), 'status 回执带 warnings 数组（客户端会读）')

      const check = await post('status', { init: true })
      t.eq(check.status, 200, 'check_workspace 回 200')
      t.eq(check.body.ok, true, 'check_workspace 回执 ok')

      // ── 按钮切换的三个判据 ───────────────────────────────────────────
      t.ok(legacy.REAL_PHASES.includes(check.payload.phase), `payload.phase 是真实阶段（${check.payload.phase}）`)
      t.eq(check.payload.phase !== 'idle', true, 'phase ≠ idle ⇒ 客户端 wsReady 为真 ⇒ 按钮变「智能导入」')
      t.eq(check.payload.ready, true, 'payload.ready 为真（客户端据此不再走 prepare_workspace 分支）')
      t.eq(check.payload.layout?.ready, true, 'layout.ready 为真（否则客户端会报「工作区没建齐」并 return）')
      t.eq((check.payload.layout?.missingLabels ?? []).length, 0, 'layout 没有缺失项')

      // ── 客户端还要用到的字段 ─────────────────────────────────────────
      t.ok(typeof check.payload.workspace === 'string' && check.payload.workspace.length > 0, 'payload 带 workspace（客户端据此记住落点）')
      t.ok(typeof check.payload.workspaceSource === 'string', 'payload 带 workspaceSource（回执里要说清按哪一级解析）')
      t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼仓库')), '检查后 大肥鱼仓库/ 真的在盘上')
      t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '创作台', '设定条目')), '检查后 创作台/设定条目/ 真的在盘上')

      /* ── 2026-12-02 目录改造：工作室三件套 + 拆解 + 回收站 ─────────────── */
      const studio = path.join(ws.cwd, '大肥鱼工作室')
      t.ok(fs.existsSync(path.join(studio, '成品库')), '检查后 成品库/ 在工作室下（旧名「成品」保留为别名）')
      t.ok(fs.existsSync(path.join(studio, '回收站')), '检查后 回收站/ 在工作室**顶层**（以前藏在 草稿/.已删/）')
      t.ok(fs.existsSync(path.join(studio, '创作台', '草稿', '拆解')), '检查后 草稿/拆解/ 显式建好（不再惰性）')

      /**
       * 2026-12-04 用户标准：用户工作区**只允许**两个顶层文件夹 ——
       * 「大肥鱼仓库」（投料侧）与「大肥鱼工作室」（产物侧）。
       * 插件自己的数据（票簿 / 钥匙 / 绑定 / 面板设置 / 库索引）一律在工作区之外，
       * 所以这里把「多建了第三个目录」钉成回归：谁往 cwd 里写新根目录，这条就红。
       */
      const roots = fs
        .readdirSync(ws.cwd, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== '.legacy-layout')
        .map((entry) => entry.name)
        .sort()
      t.eq(roots.join(','), '大肥鱼仓库,大肥鱼工作室', '工作区顶层只有两个文件夹（插件数据不落工作区）')

      // 旧布局兼容：盘上只有「工作区/」时，layoutPaths 仍然指向它 —— 老工作区不用先迁移
      const layout = await import(url(path.join(ROOT, 'src', 'workspace-layout.mjs')))
      const legacyWs = path.join(ws.cwd, '.legacy-layout')
      fs.mkdirSync(path.join(legacyWs, '大肥鱼工作室', '工作区'), { recursive: true })
      const legacyPaths = layout.layoutPaths({ cwd: legacyWs })
      t.eq(path.basename(legacyPaths.workbench), '工作区', '旧布局：有「工作区/」就继续用它（别名生效，不必先迁移）')
      t.eq(path.basename(legacyPaths.results), '成品库', '旧布局：没有「成品/」时才用新名「成品库」')
      fs.rmSync(legacyWs, { recursive: true, force: true })

      // ── 幂等：再点一次不能改变 phase、也不能报错 ──────────────────────
      const again = await post('status', { init: true })
      t.eq(again.body.ok, true, '再检查一次仍然成功（幂等）')
      t.eq(again.payload.phase, check.payload.phase, '再检查一次 phase 不变')

      /**
       * 2026-12-04 用户实测报障：把整个 `大肥鱼工作室/` 删掉后打开面板，目录被**悄悄建回来**，
       * 界面显示"工作区就绪"，用户永远看不到「检查工作区」这个按钮。
       *
       * 新契约（这条钉住）：
       *   · 普通 `status` = **只读体检**：报 layout.ready=false，一个字节都不写；
       *   · `status{init:true}`（= 检查工作区 / 顶栏刷新）= 幂等建齐缺的目录。
       */
      // 先关库：Windows 上 .db 被打开时目录删不掉（EPERM）
      const store = await import(url(path.join(ROOT, 'src', 'store', 'index.mjs')))
      store.closeAllStores()
      fs.rmSync(path.join(ws.cwd, '大肥鱼工作室'), { recursive: true, force: true })
      t.eq(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室')), false, '工作室已删干净（模拟用户操作）')

      const brokenStatus = await post('status')
      t.eq(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室')), false, '普通 status 不建目录（只读体检）')
      t.eq(brokenStatus.payload.layout?.ready, false, '普通 status 如实报 layout.ready=false（按钮停在「检查工作区」）')
      t.ok((brokenStatus.payload.layout?.missing ?? []).length > 0, '回执给出缺了哪些目录')
      const rebuilt = await post('status', { init: true })
      t.eq(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室')), true, 'status{init:true} 才把目录建齐')
      t.eq(rebuilt.payload.layout?.ready, true, '建齐后 layout.ready=true（按钮切成「智能导入」）')
    } finally {
      ws.cleanup()
    }
  },
}
