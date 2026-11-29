// 两段式闸门（先拆解 → 后聚合）。
//
// 覆盖：
//   ① enforce 档：声明了「用户原文：路径#行区间」但没拆过 → NEEDS_DRAFT，且**什么都不写**；
//   ② 草稿覆盖后放行，回执带 TWO_PHASE_OK；
//   ③ 引用区间超出草稿覆盖面 → 仍然拦（防"拆了一半就聚合"）；
//   ④ 只写 basename、草稿写全路径 → 视为同一来源；
//   ⑤ 草稿用 `#12-40` 省略路径时，按最近的来源文件名继承；
//   ⑥ 聚合取料：wb_draft_read{entity} 只回该实体碎片；
//   ⑦ warn 档（默认）：照写但挂 TWO_PHASE_GAP，缺口可见；
//   ⑧ 没有溯源声明的条目不受影响（纯 AI 补充/占位）。
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

const entryDoc = (title, sources) =>
  [`# ${title}`, '', '简介：一句话简介。', '', '详情：一段详情。', '', '用户原文：', ...sources, ''].join('\n')

const draftDoc = (file, start, end) =>
  [`# 拆解：天使`, '', `来源：${file}`, '', '## 片段 1', `- #${start}-${end}：天使的子宫、卵巢、阴道与人类结构类似，可混血。`, ''].join('\n')

export const suite = {
  name: 'r21/两段式闸门（先拆解 → 后聚合）',
  layer: 'core',
  kind: 'new',
  batch: 'R21',
  async run(t) {
    const ws = await makeWorkspace({ name: 'two-phase' })
    try {
      const { createContext } = await load('src/core/context.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { draftWrite, draftRead } = await load('src/core/drafts.mjs')
      const { twoPhaseMode, extractSpans, twoPhaseStatus } = await load('src/core/two-phase.mjs')

      const enforced = createContext({ cwd: ws.cwd, config: { ...ws.config, twoPhase: 'enforce' }, subject: ws.subject, mode: 'rw' })
      const warned = createContext({ cwd: ws.cwd, config: { ...ws.config, twoPhase: 'warn' }, subject: ws.subject, mode: 'rw' })

      const SOURCE = '大肥鱼仓库/投递/天使.txt'
      const draftName = '拆解-天使'

      // ① 没有草稿 → 拒写
      t.eq(twoPhaseMode(enforced), 'enforce', 'enforce 档应生效')
      let blocked = null
      try {
        commitEntry(enforced, {
          action: 'create',
          target: { name: '天使', category: 'species' },
          markdown: entryDoc('天使', [`${SOURCE}#1-30`]),
          reason: '测试：没拆解就写',
        })
      } catch (error) {
        blocked = error
      }
      t.ok(blocked, '未拆解时应拒绝写入')
      t.eq(blocked?.code, 'NEEDS_DRAFT', '应回 NEEDS_DRAFT')
      t.includes(blocked?.data?.missing?.[0]?.path ?? '', '天使.txt', '缺口应指出具体来源')
      t.eq(blocked?.data?.missing?.[0]?.from, 1, '缺口应带起止行')
      // 拒写要"什么都不写"：盘上不该出现条目文件
      const fs = await import('node:fs')
      const entriesDir = path.join(ws.cwd, '大肥鱼工作室', '工作区', '设定条目')
      const after = fs.existsSync(entriesDir) ? fs.readdirSync(entriesDir).filter((f) => f.endsWith('.txt')) : []
      t.eq(after.length, 0, '拒写后不应留下条目文件')

      // ⑤ 草稿用 `#1-30` 省略路径：按标题里的来源文件名继承
      const written = draftWrite(enforced, { name: draftName, text: draftDoc(SOURCE, 1, 30), mode: 'create', reason: '拆解天使' })
      t.ok(written.spans >= 1, '草稿应解析出来源区间')
      t.ok((written.spans ?? 0) > 0, '草稿覆盖数应大于 0')
      t.match(written.next ?? '', /wb_draft_read\{entity/, '回执应提示按实体取碎片')

      // ② 覆盖后放行
      const ok1 = commitEntry(enforced, {
        action: 'create',
        target: { name: '天使', category: 'species' },
        markdown: entryDoc('天使', [`${SOURCE}#1-30`]),
        reason: '测试：拆过再写',
      })
      t.ok(Boolean(ok1?.sid), '草稿覆盖后应写入成功')
      t.ok((ok1.warnings ?? []).some((w) => w.code === 'TWO_PHASE_OK'), '回执应带 TWO_PHASE_OK')

      // ③ 区间超出草稿覆盖面 → 仍然拦
      let partial = null
      try {
        commitEntry(enforced, {
          action: 'create',
          target: { name: '天使', category: 'species', subPath: ['生理'] },
          markdown: entryDoc('天使', [`${SOURCE}#100-140`]),
          reason: '测试：拆了一半就聚合',
        })
      } catch (error) {
        partial = error
      }
      t.eq(partial?.code, 'NEEDS_DRAFT', '未覆盖的区间应被拦下')
      t.eq(partial?.data?.missing?.length, 1, '应只报这一段缺口')

      // ④ 条目只写 basename，草稿写全路径 → 同一来源
      const okBase = commitEntry(enforced, {
        action: 'create',
        target: { name: '天使', category: 'species', subPath: ['别名'] },
        markdown: entryDoc('天使', ['天使.txt#1-30']),
        reason: '测试：basename 视为同一来源',
      })
      t.ok(Boolean(okBase?.sid), 'basename 应能对上草稿的全路径')

      // ⑥ 按实体取碎片
      const frag = draftRead(enforced, { entity: '天使', maxChars: 4000 })
      t.eq(frag.total, 1, '应命中 1 份草稿')
      t.includes(frag.drafts[0].text, '子宫', '碎片应带回草稿正文')
      t.ok(frag.totalChars > 0, '应报碎片总字数')

      // ⑦ warn 档：照写但缺口可见
      const okWarn = commitEntry(warned, {
        action: 'create',
        target: { name: '精灵', category: 'species' },
        markdown: entryDoc('精灵', ['大肥鱼仓库/投递/精灵.txt#1-20']),
        reason: '测试：warn 档',
      })
      t.ok(Boolean(okWarn?.sid), 'warn 档应照写')
      t.ok((okWarn.warnings ?? []).some((w) => w.code === 'TWO_PHASE_GAP'), 'warn 档应挂 TWO_PHASE_GAP')

      // ⑧ 没有溯源声明 → 不查
      const okNone = commitEntry(enforced, {
        action: 'create',
        target: { name: '占位', category: 'other' },
        markdown: '# 占位\n\n简介：先占个位。\n\n详情：等语料。\n',
        reason: '测试：无溯源',
      })
      t.ok(Boolean(okNone?.sid), '无溯源声明不应被拦')
      t.notOk((okNone.warnings ?? []).some((w) => /TWO_PHASE/.test(w.code ?? '')), '无溯源不应产生两段式警告')

      // 解析器细节：一行多段（`#1-3、#19、#106`）继承同一来源
      const multi = extractSpans(`用户原文：\n${SOURCE}#1-3、#19、#106\n`, { mode: 'entry' })
      t.eq(multi.length, 3, '一行多段应解析成 3 段')
      t.eq(multi[2].path, SOURCE, '省略路径的段应继承上一段来源')

      // 解析器细节：整份来源不带行号时 from 必须是 null（历史上会被 Number(null) 变成 0）
      const whole = extractSpans('用户原文：\n大肥鱼仓库/投递/整份.txt\n', { mode: 'entry' })
      t.eq(whole.length, 1, '整份来源应解析出 1 段')
      t.eq(whole[0].from, null, '整份来源的 from 必须是 null')

      // 解析器细节：`标签：路径#行` 的标签不能吸进路径（真实草稿就这么写）
      const labelled = extractSpans('用户原文：\n- 定义与三条要点：大肥鱼仓库/投递/设定.txt#43-48\n', { mode: 'entry' })
      t.eq(labelled[0].path, '大肥鱼仓库/投递/设定.txt', '标签不应吸进路径')

      // 解析器细节：标题里的行号（`## 片段 1（#21-28）`）要算进草稿覆盖
      const headingRange = extractSpans('# 拆解\n\n来源：大肥鱼仓库/投递/设定.txt\n\n## 片段 1（#21-28）\n- 正文\n', { mode: 'draft' })
      t.ok(headingRange.some((span) => span.from === 21 && span.to === 28), '标题里的行号应被计入')

      // 空壳草稿（只写文件名、不写区间）不能给整份文件背书
      const shell = extractSpans('来源：大肥鱼仓库/投递/设定.txt\n', { mode: 'draft' })
      t.ok(shell.every((span) => span.from === null), '只写文件名的草稿不应产生带区间的覆盖')

      const st = twoPhaseStatus(enforced)
      t.ok(st.drafts >= 1, '状态应能看到草稿数')
      t.eq(st.ready, true, '有草稿时 ready 应为 true')
    } finally {
      ws.cleanup()
    }
  },
}

