// 初次安装引导（2026-11-29）。
//
// 覆盖：
//   ① 没有标记时 `status.onboarding.seen === false`（面板据此弹引导）；
//   ② `saveOnboarding` 落 profile 级文件，status 立刻变 true；
//   ③ 面板动作 `onboarding` 走得通（不是只写了函数）；
//   ④ `seen:false` 能把引导放回来（重看 / 测试需要）；
//   ⑤ 引导内容包含用户点名的四块：导入 / 面板介绍 / 设置介绍 / 开始使用；
//   ⑥ 客户端三处接线还在（自动弹、顶栏「引导」、结束时回写服务端）。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r25/初次安装引导（导入 · 面板介绍 · 设置介绍）',
  layer: 'panel',
  kind: 'new',
  batch: 'R25',
  async run(t) {
    const ws = await makeWorkspace({ name: 'onboarding' })
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(path.join(logs, 'features.json'), JSON.stringify({ read: true, write: true }), 'utf8')

      const { contextForExec } = await load('src/core/context.mjs')
      const pipeline = await load('src/panel/pipeline.mjs')
      const ctx = contextForExec(
        { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } },
        { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书' },
        { mode: 'rw' },
      )

      // ① 新装：没看过
      t.eq(pipeline.pipelineStatus(ctx).onboarding?.seen, false, '初次安装时引导应为未看状态')

      // ② 看过之后落 profile 级文件
      const saved = pipeline.saveOnboarding(ctx, { seen: true })
      t.eq(saved.seen, true, 'saveOnboarding 应回 seen:true')
      const file = path.join(ws.dataDir, 'onboarding.json')
      t.eq(fs.existsSync(file), true, '引导标记应落在 dataDir（profile 级，不是工作区）')
      const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
      t.eq(onDisk.seen, true, '落盘内容应为 seen:true')
      t.eq(pipeline.pipelineStatus(ctx).onboarding?.seen, true, 'status 应立刻反映已看过')

      // ④ seen:false 可以放回来
      pipeline.saveOnboarding(ctx, { seen: false })
      t.eq(pipeline.pipelineStatus(ctx).onboarding?.seen, false, 'seen:false 应把引导放回来')

      // ③ 面板动作走得通
      t.eq((await load('src/server/panel-legacy.mjs')).PIPELINE_ALIASES.onboarding, 'onboarding', '动作表应登记 onboarding')
      const { handlePanelRequest } = await load('src/server/index.mjs')
      const res = await handlePanelRequest({
        method: 'POST',
        body: { action: 'onboarding', cwd: ws.cwd, sessionId: ws.sessionId, seen: true },
        config: { ...ws.config, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir },
      })
      t.eq(res.body?.ok, true, '面板 onboarding 动作可用')
      t.eq(pipeline.pipelineStatus(ctx).onboarding?.seen, true, '走完面板动作后应为已看过')

      // ⑤ 引导正文包含用户点名的模块
      const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      for (const title of ['导入', '面板介绍', '设置介绍', '开始使用']) {
        t.includes(clientSrc, `title: '${title}'`, `引导应有「${title}」这一步`)
      }
      t.includes(clientSrc, '新手上路', '引导浮层标题')
      t.includes(clientSrc, '下一步', '引导要有下一步')
      t.includes(clientSrc, '上一步', '引导要有上一步')
      t.includes(clientSrc, '跳过 ✕', '引导要能跳过')

      // ⑥ 接线：自动弹 / 顶栏重看 / 结束回写
      t.includes(clientSrc, 'readOnboardFlag', '客户端要读本机标记（避免每次刷新闪一下）')
      t.includes(clientSrc, 'setOnboardOpen(true)', '首次安装应自动展开引导')
      t.includes(clientSrc, "send('onboarding'", '结束引导应回写服务端标记')
      t.match(clientSrc, /'引导'/, '顶栏要有「引导」按钮可以重看')
      t.includes(fs.readFileSync(path.join(ROOT, 'src/panel/pipeline.mjs'), 'utf8'), 'onboarding: { seen:', 'status 载荷里要带引导状态')
    } finally {
      ws.cleanup()
    }
  },
}
