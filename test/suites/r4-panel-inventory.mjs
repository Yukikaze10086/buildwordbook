// R4-2：投料清单（inventory）+ 引用台账（history）+ 引用统计（refs）。
//
// 这三个模块是面板「检查工作区 → 勾选材料 → 生成任务书」这条链路的确定性部分：
//   · inventory 负责「这个文件是什么」（疑似 + 判据 + 与路径无关的指纹）
//   · history   负责「以前引用过没有」（三级匹配：key → 指纹 → 文件名）
//   · refs       负责「这份稿子被多少篇条目写过」（定位符 → 绝对路径计数）
//
// 验的都是真 fs（makeWorkspace 的临时工作区），不碰用户数据。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace, docText } from '../support/workspace.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const inventory = await load('src/panel-settings.mjs')
const historyMod = await load('src/panel-settings.mjs')
const { countEntryRefs } = await load('src/panel-settings.mjs')

const { SUSPECT, profileFile, fingerprintOf, inventorize, renderInventoryMarkdown } = inventory
const { HISTORY_FILE, HISTORY_MD_FILE, loadHistory, saveHistory, classifySelection, mergeIntoHistory, renderHistoryMarkdown } = historyMod

/** 与 refs.mjs 的 key 口径一致：绝对路径、正斜杠、小写。 */
const normKey = (p) => path.resolve(String(p)).replace(/\\/g, '/').toLowerCase()

/** 台账里的一个文件条目（面板勾选后的形状）。 */
function fileEntry(file, label = path.basename(file)) {
  return { id: `file:${label}`, kind: 'file', label, path: file, checked: true, fingerprint: fingerprintOf(file) }
}
const inventoryOf = (entries) => ({ entries })

export const suite = {
  name: 'r4/投料清单与引用台账',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── 1. 文件画像 / 内容指纹 / 目录展开 ───────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel-inv' })
      try {
        // 口语化、几乎没有 Markdown 结构 → 判据指向「用户手写素材」
        const prose = [
          '我们见过这种事。',
          '你可以先看这一段。',
          '如果不对就改。',
          '是否还要继续？',
          '那么就这样定了。',
          '比如说最后一条。',
        ].join('\n')
        const corpus = path.join(ws.paths.repoInbox, '稿子.txt')
        const other = path.join(ws.paths.repoInbox, '另一份.txt')
        // 同内容、不同路径：改名的模拟（指纹必须一致）
        const copyDir = path.join(ws.paths.repo, '副本')
        fs.mkdirSync(copyDir, { recursive: true })
        const copy = path.join(copyDir, '稿子-副本.txt')
        fs.writeFileSync(corpus, `${prose}\n`, 'utf8')
        fs.writeFileSync(copy, `${prose}\n`, 'utf8')
        fs.writeFileSync(other, `${prose}\n多出一行\n`, 'utf8')

        const profile = profileFile(corpus)
        t.eq(profile.mode, 'unmarked', '普通 txt 的形态 = unmarked（没有角色标记）')
        t.eq(profile.suspected, SUSPECT.USER_MATERIAL, '口语化且无 Markdown 结构 → 疑似用户素材')
        t.ok(Object.values(SUSPECT).includes(profile.suspected), 'suspected 永远落在枚举里（面板可以安全地查表）')
        t.match(profile.fingerprint, /^sha256:[0-9a-f]{32}$/, 'profileFile 带内容指纹')
        t.eq(profile.bytes, Buffer.byteLength(`${prose}\n`), 'bytes 是真实字节数')
        t.eq(profile.name, '稿子.txt', 'name 是文件名（面板表格直接用）')
        t.ok(profile.reasons.length >= 1, '画像附判据（不是黑箱结论）')

        t.eq(fingerprintOf(copy), profile.fingerprint, '同内容不同路径 → 同一个指纹（改名认亲的基础）')
        t.neq(fingerprintOf(other), profile.fingerprint, '内容多一行 → 指纹就变（不会误认亲）')
        t.eq(fingerprintOf(path.join(ws.paths.repoInbox, '不存在.txt')), null, '读不到的文件 → 指纹 null（不抛错）')

        const marked = path.join(ws.paths.repoInbox, '对话.txt')
        fs.writeFileSync(marked, '▶ USER\n你好\n▶ ASSISTANT\n你好呀\n', 'utf8')
        const markedProfile = profileFile(marked)
        t.eq(markedProfile.mode, 'marked', '带 ▶ USER / ▶ ASSISTANT → mode=marked')
        t.eq(markedProfile.suspected, SUSPECT.CONVERSATION, 'marked → 疑似对话记录（要走去对话分离）')

        const listed = inventorize([ws.paths.repoInbox])
        t.eq(listed.length, 3, 'inventorize 把目录自动展开成下一层的文件（3 个）')
        t.eq(
          listed.filter((it) => it.path === path.resolve(corpus)).length,
          1,
          '展开结果里含 稿子.txt 的绝对路径',
        )
        t.eq(listed.every((it) => typeof it.fingerprint === 'string'), true, '每个文件都有指纹（面板可以整列拿去比对）')

        const md = renderInventoryMarkdown(listed)
        t.includes(md, '# 采集清单', 'renderInventoryMarkdown 有标题')
        t.includes(md, '稿子.txt', '清单里能看到文件')
        t.includes(md, '疑似角色', '渲染出「疑似角色」列（结论标为疑似）')

        // 大文件口径不能悄悄被改掉：只取前 64MB + 文件大小
        const inventorySource = fs.readFileSync(path.join(ROOT, 'src/panel-settings.mjs'), 'utf8')
        t.includes(inventorySource, 'const FINGERPRINT_LIMIT = 64 * 1024 * 1024', 'FINGERPRINT_LIMIT 仍是 64MB')
        t.includes(inventorySource, 'stat.size <= FINGERPRINT_LIMIT', '小文件整读、大文件截断的两条路径都在')
        t.eq(/\.\.\/adapters\//.test(inventorySource), false, '合并到 src/ 根后不会再出现 ../adapters（那是 src/panel/ 时期的写法）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 2. 台账：累计次数 / 改名认亲 / 三级匹配 ──────────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel-history' })
      try {
        const ledgerFile = path.join(ws.paths.logs, HISTORY_FILE)
        const prose = '我们这样写。\n你可以再改。\n如果不行就算了。\n是否要留？\n那么就删掉。\n比如说这段。\n'
        const corpus = path.join(ws.paths.repoInbox, '稿子.txt')
        fs.writeFileSync(corpus, prose, 'utf8')

        t.eq(HISTORY_FILE, '引用历史.json', '机器可读台账文件名不变')
        t.eq(HISTORY_MD_FILE, '引用历史.md', '人读台账文件名不变')

        let history = loadHistory(ledgerFile)
        t.eq(history.entries, [], '台账还不存在 → 空台账（不抛错）')
        t.eq(history.version, 1, '空台账版本仍是 1')

        // 第一次：全 new
        let classified = classifySelection(inventoryOf([fileEntry(corpus)]), history)
        t.eq(classified.items.length, 1, '勾选 1 项')
        t.eq(classified.items[0].status, 'new', '第一次出现 = 新增引用')
        t.eq(classified.items[0].matchedBy, null, '新增项没有匹配来源')
        t.eq(classified.counts.fresh, 1, 'counts.fresh 自洽')
        history = mergeIntoHistory(history, classified)
        t.eq(history.entries.length, 1, '合并后台账里一条')
        t.eq(history.entries[0].times, 1, '第一次 → times=1')

        const firstSeen = history.entries[0].firstSeenAt
        const saved = saveHistory(ledgerFile, history)
        t.eq(saved.path, ledgerFile, 'saveHistory 收「台账文件路径」，不再拼状态目录')
        t.eq(fs.existsSync(ledgerFile), true, '台账落在传入的绝对路径上')
        t.eq(
          fs.readdirSync(ws.paths.logs).filter((n) => n.endsWith('.tmp')).length,
          0,
          '原子写不留 .tmp（tmp + rename）',
        )
        history = loadHistory(ledgerFile)
        t.eq(history.entries[0].times, 1, '重新读回来的次数一致')
        t.ok(Boolean(history.updatedAt), 'saveHistory 写了 updatedAt')

        // 第二次：全 history，且 times 累加
        classified = classifySelection(inventoryOf([fileEntry(corpus)]), history)
        t.eq(classified.items[0].status, 'history', '第二次出现 = 历史引用')
        t.eq(classified.items[0].matchedBy, 'key', '同路径靠 key 认出来（第一级）')
        t.eq(classified.items[0].times, 1, '带上历史次数')
        t.eq(classified.counts.historical, 1, 'counts.historical 自洽')
        history = mergeIntoHistory(history, classified)
        saveHistory(ledgerFile, history)
        t.eq(history.entries[0].times, 2, '连跑两次 → times 1→2')
        t.eq(history.entries[0].firstSeenAt, firstSeen, '首次引用时间全程不变')

        // 改名（同内容）：靠指纹认亲，次数接着累加，且不留孤儿键
        const renamedPath = path.join(ws.paths.repoInbox, '稿子-改名.txt')
        fs.renameSync(corpus, renamedPath)
        history = loadHistory(ledgerFile)
        classified = classifySelection(inventoryOf([fileEntry(renamedPath, '稿子-改名.txt')]), history)
        t.eq(classified.items[0].status, 'history', '改了名仍然是历史引用（不是新料）')
        t.eq(classified.items[0].matchedBy, 'fingerprint', '路径变了、内容没变 → 靠指纹认亲')
        t.eq(classified.items[0].renamed?.from, path.resolve(corpus), 'renamed.from = 原路径')
        t.eq(classified.items[0].renamed?.to, path.resolve(renamedPath), 'renamed.to = 现路径')
        t.includes(renderHistoryMarkdown({ classified, history }), '改名 / 移动过的来源', '给 agent 的 md 明确写出改名')

        history = mergeIntoHistory(history, classified)
        saveHistory(ledgerFile, history)
        t.eq(history.entries.length, 1, '改名后台账仍是一条（不留孤儿键）')
        t.eq(history.entries[0].key, `file:${path.resolve(renamedPath)}`, 'key 换成新路径')
        t.eq(history.entries[0].times, 3, 'times 接着累加：1→2→3')
        t.eq(history.entries[0].firstSeenAt, firstSeen, '改名不改首次引用时间')
        t.eq(history.entries[0].renamedFrom, path.resolve(corpus), '留下改名痕迹便于事后核对')

        // counts 自洽：文件 2 + 链接 1，未勾选的不算
        const another = path.join(ws.paths.repoInbox, '另一份.txt')
        fs.writeFileSync(another, `${prose}多一行\n`, 'utf8')
        const unchecked = { id: 'x', kind: 'file', label: '没勾.txt', path: path.join(ws.paths.repoInbox, '没勾.txt'), checked: false }
        const urlEntry = { id: 'u', kind: 'url', label: '分享页', url: 'https://chat.deepseek.com/share/abc123', checked: true }
        const mixed = classifySelection(inventoryOf([fileEntry(renamedPath, '稿子-改名.txt'), fileEntry(another), urlEntry, unchecked]), history)
        t.eq(mixed.counts.total, 3, '未勾选的条目不进对比（4 个候选 → 3 项）')
        t.eq(mixed.counts.files, 2, 'counts.files = 2')
        t.eq(mixed.counts.urls, 1, 'counts.urls = 1')
        t.eq(mixed.counts.historical + mixed.counts.fresh, mixed.counts.total, 'historical + fresh = total')
        t.eq(mixed.counts.historical, 1, '只有改过名的那份是历史引用')
        t.eq(mixed.counts.fresh, 2, '另一个文件 + 链接都是新增')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 3. 损坏台账：备份成 .bad 后当空台账 ─────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel-history-bad' })
      try {
        const badFile = path.join(ws.paths.logs, HISTORY_FILE)
        const garbage = '{ 这不是 JSON —— 手动改坏了'
        fs.writeFileSync(badFile, garbage, 'utf8')

        let bad = null
        try {
          bad = loadHistory(badFile)
        } catch (error) {
          t.note(`loadHistory 抛错了：${error.message}`)
        }
        t.eq(bad?.entries, [], '损坏的台账 → 返回空台账（不抛错，面板照常可用）')
        t.eq(bad?.version, 1, '损坏也归一成版本 1')
        t.eq(bad?.updatedAt, null, '损坏后 updatedAt 为 null')
        t.eq(fs.existsSync(badFile), false, '坏文件被改名挪走（下不为例地重新开始）')
        t.eq(fs.existsSync(`${badFile}.bad`), true, '留一份 .bad 备份便于排障')
        t.eq(fs.readFileSync(`${badFile}.bad`, 'utf8'), garbage, '.bad 里是原样内容（没被改写）')

        saveHistory(badFile, { entries: [] })
        t.eq(loadHistory(badFile).entries, [], '坏台账救回来之后能正常写/读')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 4. 引用统计：定位符 → 绝对路径 ──────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel-refs' })
      try {
        const corpus = path.join(ws.paths.repoInbox, '稿子.txt')
        const unrelated = path.join(ws.paths.repoInbox, '无关.txt')
        fs.writeFileSync(corpus, '原文若干。\n', 'utf8')
        fs.writeFileSync(unrelated, '没人引用我。\n', 'utf8')

        // 两篇条目都引用同一份稿子；第一篇引用两次（一次带行区间、一次不带）→ entries 2 / locators 3
        fs.writeFileSync(
          path.join(ws.paths.docs, '种族与生命｜天使.txt'),
          docText({ title: '天使', sources: ['大肥鱼仓库/投递/稿子.txt#12-20', '大肥鱼仓库/投递/稿子.txt'] }),
          'utf8',
        )
        fs.writeFileSync(
          path.join(ws.paths.docs, '种族与生命｜羽族.txt'),
          docText({ title: '羽族', sources: ['大肥鱼仓库/投递/稿子.txt'] }),
          'utf8',
        )

        const result = countEntryRefs({ docsDir: ws.paths.docs, files: [corpus, unrelated] })
        const hit = result.byPath.get(normKey(corpus))
        t.eq(result.scanned, 2, '解析成功的条目文档数 = 2')
        t.eq(result.byPath.size, 2, 'byPath 覆盖传进来的每个语料文件（没被引用也有 0）')
        t.eq(hit?.entries, 2, '同一份稿子被 2 篇条目引用 → entries=2')
        t.eq(hit?.locators, 3, '定位符命中 3 次（带不带行区间都算同一文件）')
        t.eq(result.byPath.get(normKey(unrelated)), { entries: 0, locators: 0 }, '无关文件 = 0 / 0')
        t.eq(
          [...result.byPath.keys()].every((k) => k === k.toLowerCase() && !k.includes('\\')),
          true,
          'byPath 的 key = 归一化后的绝对路径小写（正斜杠）',
        )
        t.match([...result.byPath.keys()].find((k) => k.includes('稿子.txt')), /^[a-z]:\/.*\/大肥鱼仓库\/投递\/稿子\.txt$/i, 'key 形如 d:/ws/大肥鱼仓库/投递/稿子.txt')
        t.eq(result.warnings, [], '正常场景没有告警')

        // 解析失败的条目：跳过 + 记 warning，不影响别的篇
        fs.writeFileSync(path.join(ws.paths.docs, '坏条目.txt'), '这不是条目文档，没有井号标题。\n', 'utf8')
        const withBad = countEntryRefs({ docsDir: ws.paths.docs, files: [corpus, unrelated] })
        t.eq(withBad.scanned, 2, 'UNPARSABLE 的那篇跳过，scanned 不变')
        t.eq(withBad.byPath.get(normKey(corpus)).entries, 2, '坏篇不影响其它篇的统计')
        t.eq(withBad.warnings.some((w) => w.includes('UNPARSABLE')), true, '解析失败记进 warnings（不是静默跳过）')

        // 空 / 不存在的 docsDir：空 Map，原因写 warns，不抛错
        const empty = countEntryRefs({ docsDir: path.join(ws.base, '不存在的设定条目'), files: [] })
        t.eq(empty.byPath.size, 0, '没有条目目录 → 空 Map')
        t.eq(empty.scanned, 0, '没扫到任何条目')
        t.eq(empty.warnings.length >= 1, true, '把原因写进 warnings（不静默算 0）')
        const noArgs = countEntryRefs()
        t.eq(noArgs.byPath.size, 0, '无参数调用也返回空结果（不抛错）')
        t.eq(Array.isArray(noArgs.warnings), true, 'warnings 永远是数组')

        // 拿不到基准目录：解析照做，但相对定位符不猜 → 0 + 明确告警
        const stray = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-refs-stray-'))
        try {
          fs.writeFileSync(path.join(stray, '天使.txt'), docText({ title: '天使', sources: ['大肥鱼仓库/投递/稿子.txt'] }), 'utf8')
          const noBase = countEntryRefs({ docsDir: stray, files: [] })
          t.eq(noBase.scanned, 1, '没有基准目录也照常解析条目')
          t.eq(noBase.byPath.size, 0, '换算不了绝对路径 → 不凭空造 key')
          t.eq(noBase.warnings.some((w) => w.includes('基准目录')), true, '基准目录拿不到 → 写进 warnings')

          const withCwd = countEntryRefs({ docsDir: stray, files: [corpus], cwd: ws.cwd })
          t.eq(withCwd.byPath.get(normKey(corpus)).entries, 1, '显式 cwd 就把定位符换算对了')
        } finally {
          fs.rmSync(stray, { recursive: true, force: true })
        }
      } finally {
        ws.cleanup()
      }
    }
  },
}
