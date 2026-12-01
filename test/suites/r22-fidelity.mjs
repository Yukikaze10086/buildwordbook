// 保真校验 + 来源正文读取（2026-11-28）。
//
// 覆盖：
//   ① `checkFidelity`：原文里的数值/引号术语/感官词，在"临床化改写"的正文里会报缺；
//   ② `wb_write` 回执带 FIDELITY_GAP / NO_OMISSION_NOTE；
//   ③ 写了「未收录：」就不再报 NO_OMISSION_NOTE；
//   ④ `wb_sources{action:"text"}` 能按行区间读来源正文（行号以工具为准）；
//   ⑤ 工具层默认强制两段式（DEFAULT_CONFIG.twoPhase），而 core 默认兼容档。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

const SOURCE = '大肥鱼仓库/投递/体感.txt'
const SOURCE_TEXT = [
  '体感记录（用户原话）',
  '',
  '温度集中在 38 度左右，接触时会有一阵灼热感。',
  '她明确说过「不要照抄这段」，但快感描述是这本设定书的核心。',
  '触感偏紧致，持续 10 分钟以上会转为麻木。',
].join('\n')

export const suite = {
  name: 'r22/保真校验与来源正文（改写必须可见）',
  layer: 'core',
  kind: 'new',
  batch: 'R22',
  async run(t) {
    const ws = await makeWorkspace({ name: 'fidelity' })
    try {
      // 来源要落在仓库收件目录里（与真实工作区一致），不是设定条目目录
      const inbox = path.join(ws.cwd, '大肥鱼仓库', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '体感.txt'), SOURCE_TEXT, 'utf8')
      const { createContext } = await load('src/core/context.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { checkFidelity, extractPoints, omissionNote } = await load('src/core/fidelity.mjs')
      const { sourceText, resolveSource } = await load('src/core/sources.mjs')
      const { twoPhaseMode } = await load('src/core/two-phase.mjs')

      const ctx = createContext({ cwd: ws.cwd, config: { ...ws.config, twoPhase: 'off' }, subject: ws.subject, mode: 'rw' })

      // ① 信息点抽取：数值带单位、引号术语、感官词
      const points = extractPoints(SOURCE_TEXT)
      t.ok(points.some((p) => p.kind === 'number' && /38度/.test(p.value)), '应抽到「38度」')
      t.ok(points.some((p) => p.kind === 'sensory' && p.value === '快感'), '应抽到感官词「快感」')
      t.ok(points.some((p) => p.kind === 'sensory' && p.value === '灼热'), '应抽到感官词「灼热」')
      t.ok(points.some((p) => p.kind === 'quoted' && p.value.includes('不要照抄')), '应抽到引号里的原话')

      // ①' 临床化改写的正文 → 缺口一堆（要带用户原文声明，否则无从对照）
      const clinical = `# 体感\n\n简介：一段记录。\n\n详情：温度约 38 度，接触后有热感，触感偏紧。\n\n用户原文：\n${SOURCE}#1-4\n`
      const sanitized = checkFidelity(ctx, { markdown: clinical })
      t.ok(sanitized.checked, '应真的读了来源并核对')
      t.ok(sanitized.missing.length >= 3, `清洗后的正文应报出多个缺口（实际 ${sanitized.missing.length}）`)
      t.ok(sanitized.ratio < 1, '覆盖率应小于 1')

      // ② 通过 wb_write 写同样内容 → 回执里要能看到缺口
      const writeRes = commitEntry(ctx, {
        action: 'create',
        target: { name: '体感', category: 'species' },
        markdown: `# 体感\n\n简介：一段记录。\n\n详情：温度约 38 度，接触后有热感。\n\n用户原文：\n${SOURCE}#1-4\n`,
        reason: '测试：保真缺口',
      })
      t.ok((writeRes.warnings ?? []).some((w) => w.code === 'FIDELITY_GAP'), '回执应带 FIDELITY_GAP')
      t.ok((writeRes.warnings ?? []).some((w) => w.code === 'NO_OMISSION_NOTE'), '没申报时应带 NO_OMISSION_NOTE')

      // ③ 加「未收录：」→ NO_OMISSION_NOTE 消失（但缺口仍然报）
      const declared = commitEntry(ctx, {
        action: 'create',
        target: { name: '体感二', category: 'species' },
        markdown: `# 体感二\n\n简介：一段记录。\n\n详情：温度约 38 度。\n\n用户原文：\n${SOURCE}#1-4\n\n未收录：本次删去了快感/灼热等主观描述，按其本人的要求不照抄。\n`,
        reason: '测试：申报后不再提示',
      })
      const codes = (declared.warnings ?? []).map((w) => w.code)
      t.ok(codes.includes('FIDELITY_GAP'), '有缺口仍应报 FIDELITY_GAP')
      t.notOk(codes.includes('NO_OMISSION_NOTE'), '申报了「未收录」就不该再报 NO_OMISSION_NOTE')
      t.eq(omissionNote('# x\n\n未收录：删了A、B\n')?.present, true, 'omissionNote 应认出申报段')

      // ③' 强制档：大面积删减 + 不申报 = 拒写（"杜绝"就落在这一条）
      const strict = createContext({ cwd: ws.cwd, config: { ...ws.config, twoPhase: 'enforce' }, subject: ws.subject, mode: 'rw' })
      const { draftWrite } = await load('src/core/drafts.mjs')
      draftWrite(strict, { name: '拆解-体感', text: `来源：${SOURCE}\n\n- #1-4 温度 38 度、快感、紧致、麻木。\n` })
      let loss = null
      try {
        commitEntry(strict, {
          action: 'create',
          target: { name: '体感三', category: 'species' },
          markdown: `# 体感三\n\n简介：x\n\n详情：温度约 38 度。\n\n用户原文：\n${SOURCE}#1-4\n`,
          reason: '测试：删了不申报',
        })
      } catch (error) {
        loss = error
      }
      t.eq(loss?.code, 'FIDELITY_LOSS', '强制档下大面积删减且不申报应拒写')
      const declaredStrict = commitEntry(strict, {
        action: 'create',
        target: { name: '体感四', category: 'species' },
        markdown: `# 体感四\n\n简介：x\n\n详情：温度约 38 度。\n\n用户原文：\n${SOURCE}#1-4\n\n未收录：删去主观感受与引语。\n`,
        reason: '测试：申报后放行',
      })
      t.ok(Boolean(declaredStrict?.sid), '申报了「未收录」就应允许写')

      // ③'' 「未收录」要能局部写（不必整篇重写），并且必须出现在导出的成品里
      const secWrite = commitEntry(strict, {
        action: 'update',
        target: { sid: declaredStrict.sid },
        mode: 'section',
        anchor: '未收录',
        baseRev: declaredStrict.rev,
        markdown: '删去主观感受与引语；保留温度数值。',
        reason: '测试：局部改申报',
      })
      t.ok(Boolean(secWrite?.sid), 'anchor:未收录 应能局部写')
      const { exportWorldbook } = await load('src/core/export.mjs')
      const exp = exportWorldbook(strict, { format: 'html', outDir: '大肥鱼工作室/成品' })
      const html = fs.readFileSync(path.join(ws.cwd, exp.path ?? exp.data?.path ?? '大肥鱼工作室/成品库/世界书.html'), 'utf8')
      t.includes(html, '未收录', '成品里必须看得到删减申报（否则等于没申报）')

      // ④ 读来源正文（行号以工具为准）
      const resolved = resolveSource(ctx, SOURCE)
      t.ok(resolved, '应按相对路径解析到来源文件')
      const slice = sourceText(ctx, { path: SOURCE, from: 3, to: 4 })
      t.eq(slice.kind, 'text', '文本来源应标 text')
      t.includes(slice.text, '灼热', '应读回请求的行区间')
      t.eq(slice.range, '3-4', 'range 应是 3-4')
      t.ok(slice.totalLines >= 5, '应报总行数')

      // ⑤ 两段式开关：工具层默认强制，core 默认兼容
      const { DEFAULT_CONFIG } = await load('index.js')
      t.eq(DEFAULT_CONFIG.twoPhase, 'enforce', 'DEFAULT_CONFIG 应把 twoPhase 设为 enforce（工具层强制）')
      const bare = createContext({ cwd: ws.cwd, config: { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir }, subject: ws.subject, mode: 'ro' })
      t.eq(twoPhaseMode(bare), 'warn', 'core 无配置时走兼容档（面板/脚本不被一刀切）')

      // ⑥ 感官词表外置（2026-12-01）：默认表不变，但可以被配置覆盖；配坏了退回默认
      // extractPoints 在文件头已经取过，这里只补词表相关的新出口
      const { DEFAULT_SENSORY_LEXICON, sensoryLexiconOf } = await load('src/core/fidelity.mjs')
      t.ok(DEFAULT_SENSORY_LEXICON.includes('灼热'), '默认词表里仍有「灼热」（行为不变）')
      t.eq(sensoryLexiconOf(bare), DEFAULT_SENSORY_LEXICON, '没配时取默认表')

      const custom = createContext({
        cwd: ws.cwd,
        config: { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir, sensoryLexicon: [' 独创词 ', '灼热', '独创词', ''] },
        subject: ws.subject,
        mode: 'ro',
      })
      t.eq(Array.from(sensoryLexiconOf(custom)), ['独创词', '灼热'], '配置的表被采用，且去空白/去重')

      const withCustom = extractPoints('这句里有独创词，也有快感。', { lexicon: sensoryLexiconOf(custom) })
      t.ok(withCustom.some((point) => point.value === '独创词'), '自定义词会被抽成信息点')
      t.eq(withCustom.some((point) => point.value === '快感'), false, '不在自定义表里的词不再算信息点')

      const broken = createContext({
        cwd: ws.cwd,
        config: { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir, sensoryLexicon: '不是数组' },
        subject: ws.subject,
        mode: 'ro',
      })
      t.eq(sensoryLexiconOf(broken), DEFAULT_SENSORY_LEXICON, '配置写坏了退回默认表（不把写路径炸掉）')
    } finally {
      ws.cleanup()
    }
  },
}

