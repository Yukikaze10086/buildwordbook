// S3 · W-19 链接浮层 26a–26f（第一步，不依赖抓取）。
//
//   26a Esc 关闭 + 未保存二次确认
//   26b 一行粘 3 条 → 自动拆 3 行
//   26c 短标签 share/abc123
//   26d 重名标红 + 指向行号
//   26e 名称含 `|` 拒绝
//   26f 回执拆「新增 N / 重复 M」
//
// 客户端是三处静态守门（React 里没法在测试里点），服务端是行为断言。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const { createContext } = await load('src/core/context.mjs')
const { importSources, scanSources } = await load('src/panel/pipeline.mjs')
const { openStoreCached, closeAllStores } = await load('src/store/index.mjs')

const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

export const suite = {
  name: 'r4/链接浮层',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── 26a / 26b / 26c：客户端静态守门 ─────────────────── */
    {
      t.includes(CLIENT, "ev.key !== 'Escape'", '26a Esc 有关闭浮层的监听')
      t.includes(CLIENT, '还有没导入的内容，确定关掉吗？', '26a 未保存时二次确认')
      const hookAt = CLIENT.indexOf("ev.key !== 'Escape'")
      const firstBranch = CLIENT.indexOf("if (view === 'book')")
      t.ok(hookAt > 0 && firstBranch > 0 && hookAt < firstBranch, '26a Esc 的 hook 在第一个视图分支**之前**（黑屏守门）')

      t.includes(CLIENT, 'onPaste', '26b 链接输入框接管粘贴')
      t.includes(CLIENT, 'lines.length <= 1', '26b 只有多行才拆（单行照常输入）')
      t.includes(CLIENT, 'share/', '26c 显示短标签 share/xxx')
      t.includes(CLIENT, 'chat\\.deepseek\\.com\\/share\\/', '26c 短标签从分享链接里取 id')

      t.includes(CLIENT, '与第 ${dupRow} 行重复', '26d 重名时指出行号')
      t.includes(CLIENT, 'borderColor: duplicated ? \'#d33\'', '26d 重名那行标红')
      t.includes(CLIENT, "includes('｜')", '26e 竖线（全角）也拒收')
      t.includes(CLIENT, '不能带竖线', '26e 输入框占位写清规则')
      t.includes(CLIENT, '重复 ${dup} 条（已跳过）', '26f 回执把重复分开说')
    }

    /* ── 26e / 26f：服务端拒收与去重口径 ─────────────────── */
    {
      const ws = await makeWorkspace({ name: 'link-overlay' })
      try {
        const context = createContext({ cwd: ws.cwd, mode: 'rw' })
        // 先登记一条，后面再造一个"重复"
        const first = await importSources(context, { links: [{ url: 'https://example.com/a', name: '第一页' }] })
        t.eq(first.ok, true, '26f 第一次导入成功')
        t.eq(first.counts.added, 1, '26f 新增 1 条')
        t.eq(first.counts.duplicates, 0, '26f 第一次没有重复')

        const second = await importSources(createContext({ cwd: ws.cwd, mode: 'rw' }), {
          links: [
            { url: 'https://example.com/a', name: '第一页' },
            { url: 'https://example.com/b', name: '第二页' },
            { url: 'https://example.com/c', name: '带|竖线的名字' },
          ],
        })
        t.eq(second.counts.added, 1, '26f 第二次只新增 1 条')
        t.eq(second.counts.duplicates, 1, '26f 重复 1 条单独计数')
        t.eq(second.duplicates, ['https://example.com/a'], '26f duplicates 里是那条重复的 URL')
        t.eq(second.skipped.length, 1, '26e 带竖线的名字被拒收')
        t.includes(second.skipped[0].reason, '竖线', '26e 拒收原因写清是竖线')

        const linksText = fs.readFileSync(context.paths.linksFile, 'utf8')
        const lines = linksText.split(/\r?\n/).filter(Boolean)
        t.eq(lines.filter((line) => line === 'https://example.com/a').length, 1, '26f 链接清单里同一条只出现一次')
        t.eq(linksText.includes('https://example.com/c'), false, '26e 被拒收的那条不落地')
        t.eq(linksText.includes('https://example.com/b'), true, '26f 新的那条落地了')

        // 清单里能看到它们（勾选/判层的入口）
        const scanned = scanSources(createContext({ cwd: ws.cwd, mode: 'rw' }))
        const urls = scanned.inventory.entries.filter((entry) => entry.kind === 'url').map((entry) => entry.url)
        t.eq(urls.sort(), ['https://example.com/a', 'https://example.com/b'], '26f 清单里正好两条链接')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
  },
}
