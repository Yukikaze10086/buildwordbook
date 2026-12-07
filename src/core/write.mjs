// 写路径（施工 §6.4）——**写序不可换**。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-write
//
// 2026-12-01 把纯守卫拆成五个具名阶段（不改行为，只让顺序显形）：
//   commitEntry = 目标解析① → rev/hash 三判② → 算出新正文③ → 两段式+保真④ → 结构校验⑤
//                 → 写租约 → 原子写 txt → 库事务 → 台账 → 放锁
// 前五步是纯判断（不持有状态、不改盘），后三段的**顺序本身就是契约**，所以留在原地。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseBody, parseFileName } from '../shortdoc.mjs'
import { normalizeCategory } from '../shortdoc.mjs'
import { outlineOf, replaceField, sliceLines } from './outline.mjs'
import { fileNameOf, safeSegment, entryKeyOf, newSid, ensureCategoryCode, ensureFileCode, displayId, contentHash, safeDumpName, assertInside, validateName } from './identity.mjs'
import { acquireLock, withWriteLease } from './lock.mjs'
import { deleteEntry } from './remove.mjs'
import { ensureGroupDirsFor } from './groups.mjs'
import { reconcile } from './reconcile.mjs'
import { appendRevision, withWriteTx } from '../store/index.mjs'
import * as dao from '../store/dao.mjs'
import { wbError, CODES, warn, faulted, nowIso } from './envelope.mjs'
import { pushReasonWarning } from './reason.mjs'
import { changedSummary, claimTicket, releaseTicket } from './tickets.mjs'
import { relPath } from './context.mjs'
import { assertTwoPhase } from './two-phase.mjs'
import { checkFidelity, describeGaps, omissionNote } from './fidelity.mjs'

const MAX_ENTRY_CHARS = 200_000
export const MAX_APPEND_CHARS = 2000

const TS_RE = /@ts=([0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9:.]+(?:Z|[+-][0-9:]+)?)?)/

function normalizeText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\s+$/u, '') + '\n'
}

/**
 * 读文件；**只有"不存在"算正常分支**。
 *
 * 2026-12-01 收紧：以前一律 `catch { return null }`，于是 EACCES / EBUSY / EISDIR 与 ENOENT
 * 不可区分 —— 「盘上有残留文件」那道守卫（commitEntry 里 `!row && oldText.trim()`）会因为
 * 读失败而被跳过，然后一路走到 atomicWrite，最后抛的是一个跟真实原因无关的裸 errno。
 * 现在只有 ENOENT / ENOTDIR 返回 null，其余原样上抛。
 */
function readIf(file) {
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

function fileRelOf(context, fileName) {
  if (context.layout === 'v2') return String(fileName).replace(/\\/g, '/')
  return context.group.dir ? `${context.group.dir}/${fileName}`.replace(/\\/g, '/') : fileName
}

function fileAbsOf(context, fileName) {
  if (context.layout === 'v2') return assertInside(context.paths.docs, fileName)
  return context.group.dir ? assertInside(context.paths.docs, path.join(context.group.dir, fileName).replace(/\\/g, '/')) : assertInside(context.paths.docs, fileName)
}

/** 定位目标：sid 优先，其次 分类+（子路径）+名称。 */
function locateTarget(db, { groupId, sid, category, subPath = [], name }) {
  if (sid) return dao.getEntryBySidInGroup(db, sid, groupId)
  const categoryId = normalizeCategory(category)
  if (!categoryId || !name) return null
  const sectionPath = (subPath ?? []).filter(Boolean).join('｜')
  return dao.findTopEntry(db, { groupId, categoryId, sectionPath, name }) ?? null
}

function conflictPackage(context, { entryKey, sid, baseRev, currentRev, oldText, newText, reason }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = path.join(context.paths.conflicts, `${entryKey ?? sid ?? 'unknown'}-${stamp}`)
  const oldLines = String(oldText ?? '').split('\n')
  const newLines = String(newText ?? '').split('\n')
  const payload = {
    at: nowIso(),
    sid: sid ?? null,
    entryKey: entryKey ?? null,
    baseRev: baseRev ?? null,
    currentRev: currentRev ?? null,
    reason: reason ?? '',
    diff: {
      onlyInOld: oldLines.filter((line) => !newLines.includes(line)).slice(0, 200),
      onlyInNew: newLines.filter((line) => !oldLines.includes(line)).slice(0, 200),
    },
    oldText: String(oldText ?? '').slice(0, 40000),
    newText: String(newText ?? '').slice(0, 40000),
  }
  try {
    fs.mkdirSync(path.dirname(base), { recursive: true })
    fs.writeFileSync(`${base}.json`, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    fs.writeFileSync(
      `${base}.md`,
      [
        `# 冲突包：${sid ?? entryKey}`,
        '',
        `- 时间：${payload.at}`,
        `- baseRev：${baseRev ?? '(未给)'}`,
        `- 当前 rev：${currentRev ?? '(未知)'}`,
        `- 原因：${payload.reason}`,
        '',
        '## 只在旧文里',
        ...payload.diff.onlyInOld.map((line) => `- ${line}`),
        '',
        '## 只在新文里',
        ...payload.diff.onlyInNew.map((line) => `- ${line}`),
        '',
      ].join('\n'),
      'utf8',
    )
    return `${relPath(context, base)}.md`
  } catch {
    return null
  }
}

function dumpRejected(context, { markdown, errors, name }) {
  const file = path.join(context.paths.reject, safeDumpName(name ?? 'entry'))
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `<!-- 被拒收：${errors.join('；')} -->\n\n${markdown ?? ''}`, 'utf8')
    return relPath(context, file)
  } catch {
    return null
  }
}

/** 从 `用户原文：` 行里的 @ts 造 source_events（A-14 / 验收 47）。 */
function collectTimestampedEvents(text, blocks) {
  const events = []
  for (const block of blocks) {
    if (!block) continue
    const body = sliceLines(text, block.startLine, block.endLine)
    for (const line of body.split('\n')) {
      const m = TS_RE.exec(line)
      if (!m) continue
      events.push({ at: m[1].replace(' ', 'T'), kind: 'file', ref: line.replace(TS_RE, '').trim().slice(0, 300) })
    }
  }
  return events
}

/**
 * 原子写：临时文件 → fsync → rename。
 *
 * 2026-12-01 修：失败分支以前只 `finally { closeSync }`，写了一半的 `.tmp-<pid>-<hex>`
 * 会永久留在 设定条目/ 里 —— 下次 reconcile 还得把它当"陌生文件"处理一遍，
 * 用户也会在目录里看到一堆垃圾。现在失败即删。
 */
function atomicWrite(fileAbs, text) {
  const tmp = `${fileAbs}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, text, 'utf8')
    fs.fsyncSync(fd)
  } catch (error) {
    try {
      if (fd !== null) fs.closeSync(fd)
    } catch {
      /* 已经关了 */
    }
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 根本没建出来 */
    }
    throw error
  }
  fs.closeSync(fd)
  fs.renameSync(tmp, fileAbs)
  return fileAbs
}

/**
 * 按文件重算**该文件全部存活行**的行区间（P0-2）。
 * 一篇 txt = 父条目 + N 个子条目；只刷新被写那行是 2.0 回错正文的根因。
 */
function reprojectFile(db, { groupId, fileRel, text, stat }) {
  const outline = outlineOf(text)
  if (!outline.ok) throw wbError(CODES.UNPARSABLE_TXT, `盘上的文件解析失败：${fileRel}`, { hint: '第一行必须是「# 条目名」。' })
  const parsed = parseBody(text, { fileName: path.basename(fileRel) })
  const hash = contentHash(Buffer.from(text, 'utf8'))
  const updatedAt = nowIso()
  const mtimeMs = Math.round(stat.mtimeMs)
  const live = dao.listEntriesByFile(db, { groupId, file: fileRel })

  const parentRow = live.find((r) => r.parent_sid === null) ?? null
  if (parentRow) {
    dao.updateEntry(db, parentRow.sid, {
      start_line: outline.head.startLine,
      end_line: outline.head.endLine,
      brief: (parsed.head?.summary ?? '').slice(0, 400),
      mtime_ms: mtimeMs,
      size: stat.size,
      hash,
      updated_at: updatedAt,
    })
  }

  const keep = new Set()
  const byTitle = new Map((parsed.head?.children ?? []).map((c) => [c.title, c]))
  for (const child of outline.children) {
    const row = live.find((r) => r.parent_sid !== null && r.name === child.title)
    if (!row) continue
    keep.add(row.sid)
    dao.updateEntry(db, row.sid, {
      start_line: child.startLine,
      end_line: child.endLine,
      brief: (byTitle.get(child.title)?.summary ?? '').slice(0, 400),
      mtime_ms: mtimeMs,
      size: stat.size,
      hash,
      updated_at: updatedAt,
    })
  }
  for (const row of live) {
    if (row.parent_sid === null) continue
    if (!keep.has(row.sid)) dao.softDeleteEntry(db, row.sid, updatedAt)
  }
  return { outline, parsed, hash }
}

/* ---------------------- 写路径的五个守卫阶段 ---------------------- */
/*
 * commitEntry 原本是一个 385 行、最深 8 层缩进的函数：目标解析、漂移拦截、锁、rev 三判、
 * 两段式闸门、保真、结构校验、原子写、库事务、台账全塞在一起。每加一条规则就往中间插一段，
 * 而「写序不可换」这件事只写在文件头一行注释里 —— 改的人看不见顺序。
 *
 * 2026-12-01 把**纯守卫**部分拆成五个具名阶段（不改行为，只让顺序显形）：
 *   ① resolveWriteTarget  目标是谁 / 能不能写
 *   ② assertRevAndHash    旧文与 rev / hash 三判（读盘在这里发生）
 *   ③ buildNextText       算出写完之后的样子
 *   ④ applySourceGates    两段式闸门 + 保真（只挂 warnings 或抛错）
 *   ⑤ assertBodyStructure 文件名与正文结构（失败先落 草稿/_拒收）
 * 剩下的部分（锁 → 原子写 → 库事务 → 台账）留在 commitEntry 里，因为它们的**顺序本身**就是契约。
 */

/* ---------------------- 别名（I1，2026-12-03） ---------------------- */

/** 别名入参归一：数组或顿号/逗号分隔的字符串；去重、去空白。 */
function normalizeAliasInput(alias) {
  if (alias === null || alias === undefined) return []
  const list = Array.isArray(alias) ? alias : String(alias).split(/[、,，;；]/)
  const out = []
  for (const item of list) {
    const text = String(item ?? '').trim()
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

/**
 * 别名能不能用。三条：格式合法（复用文件名规则）、不撞别人的**名字**、不撞别人的**别名**。
 * 撞了自己原来的别名不算冲突（增量写是幂等的）。
 */
function assertAliasesUsable(db, { groupId, sid, entryName, aliases }) {
  if (aliases.length === 0) return
  if (aliases.length > 8) {
    throw wbError(CODES.INVALID_CONTENT, `一条条目最多 8 个别名（收到 ${aliases.length} 个）。`, { hint: '挑最常用的一两个，其余写进正文。' })
  }
  for (const alias of aliases) {
    if (alias === entryName) throw wbError(CODES.ALIAS_CONFLICT, `别名「${alias}」与条目名相同，没有意义。`)
    const check = validateName(alias, { label: '别名' })
    if (!check.ok) throw wbError(check.code, check.reason, { hint: check.example, data: { alias } })
    const nameOwner = dao.findLiveTopByName(db, { groupId, name: alias })
    if (nameOwner && nameOwner.sid !== sid) {
      throw wbError(CODES.ALIAS_CONFLICT, `别名「${alias}」已经是条目「${nameOwner.name}」的名字。`, {
        hint: '换个叫法，或先把两条合并。',
        data: { owner: { sid: nameOwner.sid, name: nameOwner.name } },
      })
    }
    const aliasOwner = dao.findAliasOwner(db, { groupId, alias, excludeSid: sid })
    if (aliasOwner) {
      throw wbError(CODES.ALIAS_CONFLICT, `别名「${alias}」已被另一条条目占用。`, {
        hint: '用 wb_read 看那条是什么，再决定合并还是换个叫法。',
        data: { ownerSid: aliasOwner.sid },
      })
    }
  }
}

/** ① 目标解析：子条目不能单独写（它住在父条目的文件里）；create 撞名与 update 找不到都在这里拦。 */
function resolveWriteTarget(db, { groupId, action, target }) {
  const row = locateTarget(db, { groupId, sid: target.sid, category: target.category, subPath: target.subPath, name: target.name })
  if (row?.parent_sid) {
    const parent = dao.getEntryBySid(db, row.parent_sid)
    throw wbError(CODES.INVALID_CONTENT, `「${row.name}」是子条目，不是独立条目。`, {
      hint: `写它的父条目（sid ${parent?.sid}，名字「${parent?.name}」），在正文里用「## ${row.name}」段改它。`,
      data: { parentSid: parent?.sid ?? null },
    })
  }
  if (row && action === 'create') {
    throw wbError(CODES.DUPLICATE_NAME, `「${row.name}」已经存在（${displayId(row)}），不能重复新建。`, {
      hint: `要改它就用 action:"update" 并带 baseRev:${row.current_rev}；要新建同名但不同分类的条目，换 category 或 subPath。`,
      data: { existing: { sid: row.sid, displayId: displayId(row), category: row.category_id, sectionPath: row.section_path, rev: row.current_rev } },
    })
  }
  if (!row && action !== 'create') {
    throw wbError(CODES.NOT_FOUND, `找不到条目：${target.name ?? target.sid ?? '(未给目标)'}`, {
      hint: '先用 wb_search（mode:"index"）确认是否存在；确要新建就用 action:"create"。',
      data: { target },
    })
  }
  return row
}

/**
 * ② 读旧文 + rev / hash 三判。**读盘发生在这里**，后面的阶段都只吃字符串。
 *
 * 三道守卫的顺序不能换：先判「盘上有文件但索引里没有」（绝不静默覆盖），
 * 再判 baseRev 缺省、baseRev 不等、内容 hash 不符。
 */
function assertRevAndHash(context, { row, action, entryName, fileName, fileRel, baseRev, markdown, reason, warnings }) {
  const fileAbs = fileAbsOf(context, fileName)
  const oldBuffer = readIf(fileAbs)
  const oldText = oldBuffer ? oldBuffer.toString('utf8') : ''

  // 盘上有同名文件、但索引里没有：先判断它是好是坏，绝不静默覆盖（验收 3）
  if (!row && oldText.trim()) {
    const strayParse = parseBody(oldText, { fileName })
    if (!strayParse.ok || !strayParse.head) {
      throw wbError(CODES.UNPARSABLE_TXT, `盘上的「${fileRel}」结构不合法，拒绝覆盖。`, {
        hint: '先修好这个文件（第一行必须是「# 条目名」），或换一个条目名/分类新建。',
        data: { file: fileRel, errors: strayParse.errors, snippet: oldText.split('\n').slice(0, 3).join('\n') },
      })
    }
    throw wbError(CODES.NEEDS_DRAFT, `盘上已有「${strayParse.head.title}」，但它还没进索引。`, {
      hint: '先 wb_read 让它对账入库（会分配 sid），之后再用 action:"update" 带 baseRev 改。',
      data: { draftId: dumpRejected(context, { markdown, errors: ['目标文件已被占用'], name: entryName }) },
    })
  }

  if (row) {
    const currentRev = Number(row.current_rev ?? 0)
    if (baseRev === null || baseRev === undefined) {
      throw wbError(CODES.REV_CONFLICT, `「${entryName}」已存在（rev ${currentRev}），但这次写没有带 baseRev。`, {
        hint: `先 wb_read 拿到 rev，再带 baseRev:${currentRev} 重写。`,
        data: { currentRev, sid: row.sid },
      })
    }
    if (Number(baseRev) !== currentRev) {
      const conflictFile = conflictPackage(context, { entryKey: row.entry_key, sid: row.sid, baseRev, currentRev, oldText, newText: markdown, reason })
      throw wbError(CODES.REV_CONFLICT, `「${entryName}」的 rev 已经变了：你手上是 ${baseRev}，现在是 ${currentRev}。`, {
        hint: '重新 wb_read 拿最新正文再改。',
        data: { currentRev, sid: row.sid, conflictFile },
      })
    }
    if (row.hash && oldBuffer && contentHash(oldBuffer) !== row.hash) {
      const conflictFile = conflictPackage(context, { entryKey: row.entry_key, sid: row.sid, baseRev, currentRev, oldText, newText: markdown, reason })
      throw wbError(CODES.REV_CONFLICT, `「${entryName}」的 txt 在库外被改过（内容 hash 与索引不一致）。`, {
        hint: '先 wb_read 看最新正文（读会自动对账），再决定怎么改。',
        data: { currentRev, sid: row.sid, conflictFile },
      })
    }
  } else if (baseRev !== null && baseRev !== undefined) {
    warnings.push(warn('BASE_REV_IGNORED', '新建条目不需要 baseRev，已忽略。'))
  }

  return { oldText }
}

/** ③ 算出「写完之后的样子」：replace 就是整篇，section 是替换某一个字段。 */
function buildNextText({ mode, anchor, oldText, markdown, fileRel }) {
  const markdownChars = String(markdown ?? '').length
  if (markdownChars > MAX_ENTRY_CHARS) {
    throw wbError(CODES.TOO_LARGE, `单次写入 ${markdownChars} 字，超过上限 ${MAX_ENTRY_CHARS}。`, { hint: '拆成多次 wb_write，或用 wb_append 分片追加。' })
  }
  if (mode !== 'section') return normalizeText(markdown)

  if (!anchor) throw wbError(CODES.INVALID_CONTENT, 'mode:"section" 需要 anchor（例如「详情」，或「生理结构/详情」）。')
  const outline = outlineOf(oldText)
  if (!outline.ok) throw wbError(CODES.UNPARSABLE_TXT, `盘上的文件解析失败：${fileRel}`)
  const [childName, fieldName] = String(anchor).includes('/') ? String(anchor).split('/') : [null, String(anchor)]
  const block = childName ? outline.children.find((c) => c.title === childName) : outline.head
  if (!block) throw wbError(CODES.NOT_FOUND, `anchor 指向的子条目不存在：${childName}`, { hint: '先 wb_read{detail:"children"} 看有哪些子条目。' })
  const next = replaceField(oldText, block, fieldName, markdown)
  if (next === null) throw wbError(CODES.INVALID_CONTENT, `anchor 字段不存在：${fieldName}`, { hint: '合法字段：简介 / 详情 / 用户原文 / AI 补充。' })
  return normalizeText(next)
}

/**
 * ④ 两道「内容还在不在」的闸门：两段式（顺序对得上草稿）+ 保真（信息点还在正文里）。
 *
 * 只做两件事：往 warnings 里挂缺口，或直接抛错。**不写盘、不动库** —— 所以它必须在锁里、写盘前。
 */
function applySourceGates(context, { nextText, entryName, warnings }) {
  // 声明了「用户原文：路径#行区间」就必须有草稿覆盖同一段；没有就拒写。
  // 放在这里是因为 nextText 已经是**写完之后的样子**（replace 与 section 都齐）。
  const phase = assertTwoPhase(context, { markdown: nextText, entryName })
  if (phase.missing && phase.missing.length > 0) {
    // warn 档：照写，但把缺口摆在回执里——删减必须可见，不能只活在模型的脑子里。
    const list = phase.missing.slice(0, 4).map((s) => (s.from === null ? s.path : `${s.path}#${s.from}-${s.to}`))
    const more = phase.missing.length > list.length ? ' 等' : ''
    warnings.push(
      warn(
        'TWO_PHASE_GAP',
        `这条条目有 ${phase.missing.length} 段引用还没拆解：${list.join('、')}${more}。这些内容不可能是"整理后的原文"——要么先补草稿，要么在对话里说明删了什么。`,
      ),
    )
  } else if (phase.checked && phase.spans > 0) {
    warnings.push(warn('TWO_PHASE_OK', `溯源已对齐草稿：${phase.spans} 段引用，命中 ${phase.drafts.length} 份拆解稿。`))
  }

  // 闸门只管"顺序对不对"，这里管"内容还在不在"。删减必须可见，不能只活在模型的脑子里。
  const fidelity = checkFidelity(context, { markdown: nextText })
  if (!fidelity.checked || fidelity.missing.length === 0) return

  warnings.push(
    warn(
      'FIDELITY_GAP',
      `来源区间里有 ${fidelity.missing.length} 个信息点没出现在正文：${describeGaps(fidelity)}（覆盖率 ${(fidelity.ratio * 100).toFixed(0)}%）。`,
    ),
  )
  if (omissionNote(nextText)) return

  // 强制档 + 大面积失真 + 不申报 = 拒写。
  // 判据只看"覆盖率"，不判内容对错：这是唯一能用机器守住"不许把用户原文换成另一种口径"的地方。
  if (phase.mode === 'enforce' && fidelity.ratio < 0.6) {
    const lost = Math.round((1 - fidelity.ratio) * 100)
    throw wbError(
      CODES.FIDELITY_LOSS,
      `这条条目把被引用区间的内容删掉了 ${lost}%（覆盖率 ${(fidelity.ratio * 100).toFixed(0)}%）：${describeGaps(fidelity)}。`,
      {
        hint:
          '要么把原文的信息点写回去，要么在条目里加一行「未收录：…」写清删了什么、为什么删。改写本身不是错，隐瞒改写才是。',
        data: {
          ratio: Number(fidelity.ratio.toFixed(3)),
          missing: fidelity.missing.slice(0, 12),
          spans: fidelity.spans,
        },
      },
    )
  }
  warnings.push(warn('NO_OMISSION_NOTE', '改/删了原文却没有「未收录：」申报——读者无法判断这条设定还是不是原文。'))
}

/** ⑤ 结构校验：文件名合法 + 正文第一行与条目名一致；失败先把原文落进 草稿/_拒收 再抛。 */
function assertBodyStructure(context, { nextText, fileName, entryName }) {
  const parsedName = parseFileName(fileName)
  if (!parsedName.ok) {
    const draftId = dumpRejected(context, { markdown: nextText, errors: parsedName.errors, name: entryName })
    throw wbError(CODES.INVALID_NAME, parsedName.errors.join('；'), { hint: '文件名由分类+子路径+条目名拼出；名字里有非法字符就会这样。', data: { draftId } })
  }
  const parsed = parseBody(nextText, { fileName })
  const problems = [...parsed.errors]
  if (!parsed.head) problems.push('正文第一行必须是「# 条目名」。')
  else if (parsed.head.title !== entryName) {
    problems.push(`正文第一行是「# ${parsed.head.title}」，与目标条目名「${entryName}」不一致（必须完全相同）。`)
  }
  if (problems.length > 0) {
    const draftId = dumpRejected(context, { markdown: nextText, errors: problems, name: entryName })
    throw wbError(CODES.INVALID_CONTENT, problems.join('；'), { hint: '修好 markdown 结构后重试；原文已存进草稿/_拒收。', data: { draftId } })
  }
  return parsed
}

/**
 * 提交一次条目写入（create / update / section）。
 * @returns {{sid, displayId, rev, file, lines, warnings, created, indexStale?, draftId?}}
 */
export function commitEntry(context, { action = 'create', target = {}, markdown, mode = 'replace', anchor = null, baseRev = null, reason, actor = {}, alias = null } = {}) {
  if (!String(reason ?? '').trim()) {
    throw wbError(CODES.INVALID_CONTENT, '写操作必须带 reason（为什么改）。', { hint: '例如「补上换羽假的来历」。' })
  }
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '写路径需要库：请以读写模式打开工作区。')
  const groupId = context.groupId
  const warnings = []
  pushReasonWarning(warnings, reason)

  // 写之前先把盘上的漂移收进索引：否则"手写的新文件"会被当成不存在而静默覆盖（18b）。
  // 但"收编"不等于"允许覆盖"——记下这次被外部改过的文件，下面用 `driftItem` 拦（P0-4）。
  const reconciled = db ? reconcile(context, { level: 'write' }) : null

  // ── 目标解析（子条目不能单独写：它住在父条目的文件里）──────────
  const row = resolveWriteTarget(db, { groupId, action, target })

  const categoryId = row ? row.category_id : normalizeCategory(target.category)
  const subPath = row ? (row.section_path ? row.section_path.split('｜') : []) : (target.subPath ?? []).filter(Boolean)
  const entryName = row ? row.name : safeSegment(target.name, { label: '条目名' })
  if (!categoryId) {
    throw wbError(CODES.INVALID_NAME, `分类不合法：${target.category ?? '(未给)'}`, {
      hint: '合法分类 id 或中文名：world/世界观、geography/世界地理、species/种族与生命、organization/组织与势力、artifact/器物与技术、history/历史与事件、other/其他。',
    })
  }

  const fileName = fileNameOf({ categoryId, subPath, name: entryName })
  const fileRel = fileRelOf(context, fileName)
  const fileAbs = fileAbsOf(context, fileName)

  /**
   * 目标文件刚被 reconcile 收编（= txt 在库外被改过）。
   *
   * 为什么必须在这里拦：`indexFile` 会把 `hash/mtime/size` 刷成盘上值，但**不动 `current_rev`**，
   * 于是下面 288 行的 hash 守卫（`contentHash(oldBuffer) !== row.hash`）永远相等、永远放行 ——
   * 一个带旧 baseRev 的写会把别人刚手改的正文整段覆盖，且台账里没有任何记录。
   */
  const driftItem = Array.isArray(reconciled?.changed) ? reconciled.changed.find((item) => item && item.file === fileRel) : null
  if (row && driftItem && driftItem.reason === 'changed') {
    const currentRev = Number(row.current_rev ?? 0)
    const oldText = (readIf(fileAbs) ?? Buffer.from('')).toString('utf8')
    const conflictFile = conflictPackage(context, { entryKey: row.entry_key, sid: row.sid, baseRev, currentRev, oldText, newText: markdown, reason })
    throw wbError(CODES.REV_CONFLICT, `「${entryName}」的 txt 在库外被改过（这次写之前刚被索引收编）。`, {
      hint: `先 wb_read 看最新正文与 rev（现在仍是 ${currentRev}），合并后再带 baseRev:${currentRev} 重写。`,
      data: { currentRev, sid: row.sid, conflictFile, driftedFile: fileRel },
    })
  }

  /**
   * ── ⓪ 工作票（第四维，2026-12-02）───────────────────────────
   *
   * 第三维的写租约是**整个工作区**一把锁：A 写甲文件，B 写乙文件也得干等，
   * 而且 B 只知道"被锁着"。这里先按**具体文件**发一张票：
   *   · 空闲 → 拿到票，继续走写序；
   *   · 被别人占 → 进排队，并告诉它"第 N 位"与持有者是谁（它可以先去写别的文件）；
   *   · 30 分钟内同一设定名被别人改过 → 附上那次的意图摘要（内容相同就只提示重复）。
   */
  const ticketSession = String(actor.sessionId ?? context.sessionId ?? 'default')
  const ticket = claimTicket({ context, fileRel, sessionId: ticketSession, targetName: entryName })
  if (!ticket.granted) {
    throw wbError(CODES.TICKET_HELD, `「${entryName}」正在被另一个 agent 写入（${ticket.holder?.sessionId ?? '未知会话'}，自 ${ticket.holder?.at ?? '刚才'} 起）。`, {
      hint:
        `你已进入排队，第 ${ticket.queuePosition} 位。票是**按文件**发的：先去写别的文件，` +
        '等对方写完（核销）会把下一张票预备给你，到时候重试这一次写即可。',
      data: { ticket: { file: fileRel, queuePosition: ticket.queuePosition, holder: ticket.holder }, recentWrite: ticket.recent ?? null },
    })
  }
  let ticketCommitted = false
  let ticketHash = null
  let ticketExcerpt = ''
  let ticketDiff = ''
  if (ticket.recent) {
    const minutes = Math.max(1, Math.round((Date.now() - (Date.parse(ticket.recent.at ?? '') || Date.now())) / 60000))
    warnings.push(
      warn(
        ticket.recent.sameContent ? 'TICKET_DUPLICATE' : 'TICKET_CONFLICT',
        ticket.recent.sameContent
          ? `「${entryName}」${minutes} 分钟前刚被写过，内容与这次**相同** —— 可能重复，先 wb_read 确认再决定要不要落。`
          : `「${entryName}」${minutes} 分钟前被 ${ticket.recent.sessionId} 改过（reason：${String(ticket.recent.reason ?? '').slice(0, 60)}）。` +
              (ticket.recent.diff ? `它改的是：${ticket.recent.diff}。` : `它写的是：「${String(ticket.recent.excerpt ?? '').replace(/\s+/g, ' ').slice(0, 120)}…」。`) +
              '先 wb_read 读最新正文，合并后再写。',
      ),
    )
  }

  // ── ① 写租约 ───────────────────────────────────────────────
  const lock = acquireLock({ lockFile: path.join(context.paths.logs, '.write.lock') })
  try {
    // ── ② 读旧文 + baseRev / hash 校验 ──────────────────────
    const { oldText } = assertRevAndHash(context, { row, action, entryName, fileName, fileRel, baseRev, markdown, reason, warnings })

    // ── 正文（replace / section）────────────────────────────
    const nextText = buildNextText({ mode, anchor, oldText, markdown, fileRel })

    // ── ②' 两段式闸门 + ②'' 保真校验（失败什么都不写）──────────
    applySourceGates(context, { nextText, entryName, warnings })

    // ── ③ 校验（失败什么都不写）─────────────────────────────
    const parsed = assertBodyStructure(context, { nextText, fileName, entryName })

    // 别名也要在**写盘前**校验：否则冲突时 txt 已落盘、库事务回滚，下次对账会把半截写收编
    const aliasList = normalizeAliasInput(alias)
    if (aliasList.length > 0) {
      assertAliasesUsable(db, { groupId, sid: row?.sid ?? null, entryName, aliases: aliasList })
    }

    // ── ④ 写 txt（真相此刻更新）─────────────────────────────
    ensureGroupDirsFor(context.paths, context.group) // 惰性建组目录（验收 31）
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true })
    faulted('fs-fail', '在 rename 之前注入故障')
    atomicWrite(fileAbs, nextText)
    const stat = fs.statSync(fileAbs)

    // 改名/移分类留下的旧文件：**先写新，最后再删旧**（A-09）
    const staleAbs = row?.file && row.file !== fileRel ? assertInside(context.paths.docs, row.file) : null

    faulted('txt-write', '在库事务之前注入故障')

    // ── ⑤ 库事务 ────────────────────────────────────────────
    const result = withWriteTx(db, () => {
      faulted('db-fail', '写库时注入故障')
      const sectionPath = subPath.join('｜')
      const key = entryKeyOf({ groupId, categoryId, sectionPath, ancestorPath: '', name: entryName })
      let topRow = row
      let revived = false

      if (!topRow) {
        const soft = dao.getEntryByKey(db, key)
        if (soft) {
          // 软删同名复活：**沿用原 sid**（验收 6；UNIQUE 只能走 UPDATE）
          dao.updateEntry(db, soft.sid, { deleted_at: null, file: fileRel, name: entryName, category_id: categoryId, section_path: sectionPath, updated_at: nowIso() })
          topRow = dao.getEntryBySid(db, soft.sid)
          revived = true
          warnings.push(warn('REVIVED', `同名的软删条目已复活（沿用 sid ${soft.sid}）。`))
        } else {
          // reset 之后重建：台账里还留着这个 entry_key 的 sid，优先沿用（验收 45）
          const fromLedger = dao.latestSidByEntryKey(db, key)
          const sid = fromLedger && !dao.getEntryBySid(db, fromLedger) ? fromLedger : newSid(db)
          const categoryCode = ensureCategoryCode(db, groupId, categoryId, { now: () => nowIso() })
          const fileCode = ensureFileCode(db, `sid:${sid}`, { now: () => nowIso() })
          dao.insertEntry(db, {
            sid,
            entry_key: key,
            group_id: groupId,
            category_code: categoryCode,
            file_code: fileCode,
            name: entryName,
            category_id: categoryId,
            section_path: sectionPath,
            parent_sid: null,
            level: 1,
            ord: 0,
            file: fileRel,
            start_line: 1,
            end_line: 1,
            brief: (parsed.head.summary ?? '').slice(0, 400),
            mtime_ms: Math.round(stat.mtimeMs),
            size: stat.size,
            hash: contentHash(Buffer.from(nextText, 'utf8')),
            created_at: nowIso(),
            updated_at: nowIso(),
            current_rev: 0,
          })
          topRow = dao.getEntryBySid(db, sid)
        }
      } else {
        dao.updateEntry(db, topRow.sid, { file: fileRel, updated_at: nowIso() })
        topRow = dao.getEntryBySid(db, topRow.sid)
      }

      // rev：既有的 +1；新建/复活从 1 起
      const currentRev = Number(topRow.current_rev ?? 0)
      const finalRev = row ? currentRev + 1 : Math.max(1, revived ? currentRev + 1 : 1)
      dao.updateEntry(db, topRow.sid, { current_rev: finalRev, updated_at: nowIso() })

      // 按文件重算全部存活行（父 + 子）
      const { outline } = reprojectFile(db, { groupId, fileRel, text: nextText, stat })
      for (const [index, child] of outline.children.entries()) {
        const exists = dao.findChildEntry(db, { groupId, parentSid: topRow.sid, name: child.title, includeDeleted: true })
        if (exists) {
          if (exists.deleted_at) dao.updateEntry(db, exists.sid, { deleted_at: null, updated_at: nowIso() })
          continue
        }
        dao.insertEntry(db, {
          sid: newSid(db),
          entry_key: entryKeyOf({ groupId, categoryId, sectionPath, ancestorPath: entryName, name: child.title }),
          group_id: groupId,
          category_code: topRow.category_code,
          file_code: topRow.file_code,
          name: child.title,
          category_id: categoryId,
          section_path: sectionPath,
          parent_sid: topRow.sid,
          level: 2,
          ord: index,
          file: fileRel,
          start_line: child.startLine,
          end_line: child.endLine,
          brief: (parsed.children?.[index]?.summary ?? '').slice(0, 400),
          mtime_ms: Math.round(stat.mtimeMs),
          size: stat.size,
          hash: contentHash(Buffer.from(nextText, 'utf8')),
          created_at: nowIso(),
          updated_at: nowIso(),
          current_rev: finalRev,
        })
      }

      const revision = appendRevision(db, {
        action: 'write',
        sid: topRow.sid,
        entry_key: topRow.entry_key,
        group_id: groupId,
        field: mode === 'section' ? anchor : null,
        before: oldText ?? null,
        after: nextText,
        reason,
        parent_rev: row ? currentRev : null,
        actor: actor.actor ?? 'agent',
        session_id: actor.sessionId ?? null,
        batch_id: actor.batchId ?? null,
        origin: actor.origin ?? 'refine',
        at: nowIso(),
      })

      // W-15：@ts 事件按 (entry_key, at, ref) 去重 —— 同一段正文写两遍只留一行
      const tsEvents = collectTimestampedEvents(nextText, [outline.head, ...outline.children])
      for (const event of tsEvents) {
        dao.deleteSourceEvents(db, { entryKey: topRow.entry_key, at: event.at, ref: event.ref })
        dao.insertSourceEvent(db, { entry_key: topRow.entry_key, group_id: groupId, at: event.at, kind: event.kind, ref: event.ref, quote: null, confidence: 'exact', created_at: nowIso() })
      }
      // W-15：正文里一个 @ts 都没有时，用文件 mtime 记一条 inferred 事件
      // （每个条目最多一条，随 mtime 更新 —— 时间线因此有了"第二种时间来源"）。
      if (tsEvents.length === 0) {
        dao.deleteSourceEvents(db, { entryKey: topRow.entry_key, confidence: 'inferred' })
        dao.insertSourceEvent(db, {
          entry_key: topRow.entry_key,
          group_id: groupId,
          at: new Date(Math.round(stat.mtimeMs)).toISOString(),
          kind: 'file',
          ref: fileRel ?? null,
          quote: null,
          confidence: 'inferred',
          created_at: nowIso(),
        })
      }

      dao.updateEntry(db, topRow.sid, { current_rev: Number(revision.rev), updated_at: nowIso() })

      // 别名（I1）：**只加不删**（增量），删除走 wb_move 的 alias 动作；每次落库都记一笔台账
      if (aliasList.length > 0) {
        for (const item of aliasList) dao.insertAlias(db, { alias: item, groupId, sid: topRow.sid, createdAt: nowIso() })
        appendRevision(db, {
          action: 'alias',
          sid: topRow.sid,
          entry_key: topRow.entry_key,
          group_id: groupId,
          field: 'alias',
          before: null,
          after: aliasList.join('、'),
          reason,
          actor: actor.actor ?? 'agent',
          session_id: actor.sessionId ?? null,
          at: nowIso(),
        })
      }
      return { sid: topRow.sid, rev: Number(revision.rev), aliases: dao.listAliases(db, { groupId, sid: topRow.sid }) }
    })

    if (staleAbs) {
      try {
        fs.unlinkSync(staleAbs)
      } catch {
        warnings.push(warn('STALE_FILE', `旧文件删不掉（可能被占用）：${relPath(context, staleAbs)}`))
      }
    }

    const topRow = dao.getEntryBySid(db, result.sid)
    // 票的历史只在"真的写成功"时记（失败的回馈不污染 30 分钟冲突窗口）
    ticketCommitted = true
    ticketHash = contentHash(nextText)
    ticketExcerpt = String(nextText).slice(0, 300)
    ticketDiff = changedSummary(oldText, nextText)
    return {
      sid: result.sid,
      displayId: displayId(topRow),
      rev: result.rev,
      file: relPath(context, fileAbs),
      lines: [topRow.start_line, topRow.end_line],
      warnings,
      aliases: result.aliases ?? [],
      created: !row,
    }
  } catch (error) {
    if (error?.fault === 'db-fail') {
      return {
        sid: null,
        displayId: null,
        rev: null,
        file: relPath(context, fileAbs),
        lines: null,
        warnings: [warn('INDEX_STALE', 'txt 已经写好，但索引更新失败：下次读会自动对账修正。'), ...warnings],
        created: false,
        indexStale: true,
      }
    }
    throw error
  } finally {
    lock.release()
    // 核销工作票：放票 + 记一笔历史 + 把队首那张标成"预备"（下次它来写直接发）
    releaseTicket({
      context,
      fileRel,
      sessionId: ticketSession,
      committed: ticketCommitted,
      targetName: entryName,
      contentHash: ticketHash,
      reason,
      excerpt: ticketExcerpt,
      diff: ticketDiff,
    })
  }
}

/** 移动：改名或换分类。sid 不变；只改前缀列与文件名，不重写正文内容。 */
export function moveEntry(context, { sid, baseRev, newName = null, category = null, newCategory = null, subPath = null, newSubPath = null, reason, batchId = null, actor = null } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '移动条目必须带 reason。')
  /**
   * 参数别名归一（2026-12-07，P0）：
   * schema / AGENTS / SKILL / 写作规则一直写 `newCategory`、`newSubPath`，而实现只读 `category` / `subPath`，
   * 于是 `wb_move{newCategory}` 会走成 `NO_CHANGE + ok:true`（文件不动、看起来成功）。
   * 这里接受两个旧名并留 `LEGACY_ARG` 警告，保证"文档示例能用"，同时把调用方推向新名。
   */
  const warnings = []
  if (newCategory !== null && category === null) {
    category = newCategory
    warnings.push(warn('LEGACY_ARG', '参数 newCategory 已更名为 category；本次按 category 处理，请改调用方。'))
  }
  if (newSubPath !== null && subPath === null) {
    subPath = newSubPath
    warnings.push(warn('LEGACY_ARG', '参数 newSubPath 已更名为 subPath；本次按 subPath 处理，请改调用方。'))
  }
  const db = context.db
  const groupId = context.groupId
  const row = dao.getEntryBySidInGroup(db, sid, groupId)
  if (!row) throw wbError(CODES.NOT_FOUND, `找不到 sid ${sid}。`, { hint: '先 wb_search{mode:"index"} 查 sid。' })
  if (row.parent_sid) throw wbError(CODES.INVALID_CONTENT, '这是子条目，不能单独移动；动它的父条目。')
  if (Number(baseRev) !== Number(row.current_rev)) {
    throw wbError(CODES.REV_CONFLICT, `baseRev 与当前 rev 不符：你给 ${baseRev ?? '(未给)'}，现在是 ${row.current_rev}。`, { hint: '先 wb_read 拿最新 rev。', data: { currentRev: row.current_rev } })
  }

  const oldAbs = assertInside(context.paths.docs, row.file)
  const raw = readIf(oldAbs)
  if (!raw) throw wbError(CODES.NOT_FOUND, `条目对应的 txt 不存在：${row.file}`, { hint: '先让 wb_read 触发一次对账。' })
  const oldText = raw.toString('utf8')

  const nextCategory = category ? normalizeCategory(category) : row.category_id
  if (!nextCategory) throw wbError(CODES.INVALID_NAME, `分类不合法：${category}`)
  const nextSubPath = subPath ? (subPath ?? []).filter(Boolean) : row.section_path ? row.section_path.split('｜') : []
  const nextName = newName ? safeSegment(newName, { label: '条目名' }) : row.name
  const nextFileName = fileNameOf({ categoryId: nextCategory, subPath: nextSubPath, name: nextName })
  const nextRel = fileRelOf(context, nextFileName)
  const nextAbs = fileAbsOf(context, nextFileName)
  if (nextRel === row.file && nextCategory === row.category_id) {
    return { sid: row.sid, displayId: displayId(row), rev: row.current_rev, file: row.file, lines: [row.start_line, row.end_line], warnings: [...warnings, warn('NO_CHANGE', '目标与现状一致，什么都没改。')], created: false }
  }

  const retitled = /^#\s+/m.test(oldText) ? oldText.replace(/^#\s+.*$/m, `# ${nextName}`) : `# ${nextName}\n${oldText}`
  /** 收尾阶段的警告（旧文件删不掉等）：与 commitEntry 同一套，别让失败只剩一句注释。 */
  pushReasonWarning(warnings, reason)
  /* 缺口 5（2026-12-02）：改名/换分类也是"写这个文件"，同样要领票（票按文件发） */
  const moveTicket = claimTicket({ context, fileRel: row.file, sessionId: String(actor?.sessionId ?? context.sessionId ?? 'default'), targetName: row.name })
  if (!moveTicket.granted) {
    throw wbError(CODES.TICKET_HELD, `「${row.name}」正在被另一个 agent 写入（${moveTicket.holder?.sessionId ?? '未知会话'}）。`, {
      hint: `你已进入排队，第 ${moveTicket.queuePosition} 位。改名/换分类也要等这张票；先去处理别的文件。`,
      data: { ticket: { file: row.file, queuePosition: moveTicket.queuePosition, holder: moveTicket.holder } },
    })
  }
  let moveCommitted = false
  const lock = acquireLock({ lockFile: path.join(context.paths.logs, '.write.lock') })
  try {
    fs.mkdirSync(path.dirname(nextAbs), { recursive: true })
    atomicWrite(nextAbs, retitled) // 先写新
    const stat = fs.statSync(nextAbs)
    const result = withWriteTx(db, () => {
      const categoryCode = ensureCategoryCode(db, groupId, nextCategory, { now: () => nowIso() })
      const currentRev = Number(row.current_rev ?? 0) + 1
      dao.updateEntry(db, row.sid, {
        name: nextName,
        category_id: nextCategory,
        category_code: categoryCode,
        section_path: nextSubPath.join('｜'),
        file: nextRel,
        start_line: 1,
        end_line: 1,
        mtime_ms: Math.round(stat.mtimeMs),
        size: stat.size,
        hash: contentHash(Buffer.from(retitled, 'utf8')),
        updated_at: nowIso(),
        current_rev: currentRev,
      })
      dao.reassignChildrenFile(db, { parentSid: row.sid, file: nextRel })
      reprojectFile(db, { groupId, fileRel: nextRel, text: retitled, stat })
      const revision = appendRevision(db, {
        action: 'move',
        sid: row.sid,
        entry_key: row.entry_key,
        group_id: groupId,
        field: 'name/category',
        before: `${row.category_id}/${row.name} @ ${row.file}`,
        after: `${nextCategory}/${nextName} @ ${nextRel}`,
        reason,
        actor: actor?.actor ?? 'agent',
        session_id: actor?.sessionId ?? null,
        origin: actor?.origin ?? 'refine',
        batch_id: batchId,
        at: nowIso(),
      })
      return { rev: Number(revision.rev ?? currentRev) }
    })
    // 最后删旧（崩在中间时对账只会看到"新文件多了一篇"，不会判成"删条目"错位）
    try {
      fs.unlinkSync(oldAbs)
    } catch (error) {
      /**
       * 别静默：以前这里是空 catch，注释写"已被 rename 走"。
       * 但占用/权限失败也走这条路 —— 结果用户目录里留下一个同名的旧文件，
       * 而 commitEntry 遇到同一种失败是会 push STALE_FILE 的（两条收尾路径不对称）。
       * 已是正确的成对处理：记一条警告，让调用方去清理。
       */
      if (error?.code !== 'ENOENT') {
        warnings.push(warn('STALE_FILE', `改名后旧文件没删掉（${error?.code ?? '未知原因'}）：${relPath(context, oldAbs)}。新文件已就位，旧文件需要手动清理，否则下次对账会把它当成一篇陌生文档。`))
      }
    }
    moveCommitted = true
    const fresh = dao.getEntryBySid(db, row.sid)
    return { sid: fresh.sid, displayId: displayId(fresh), rev: result.rev, file: nextRel, lines: [fresh.start_line, fresh.end_line], warnings, created: false }
  } finally {
    lock.release()
    // 缺口 5：核销改名这张票（未成功也要放，否则这张票会占满 TTL）
    releaseTicket({
      context,
      fileRel: row.file,
      sessionId: String(actor?.sessionId ?? context.sessionId ?? 'default'),
      committed: moveCommitted,
      targetName: row.name,
      reason,
    })
  }
}

/* ------------------------- W-07：批量搬家（batch_id） ------------------------- */

/**
 * 一次搬多条：共用一个 `batch_id`，台账因此能按批次回溯。
 * 单条失败**不中断**其余（进 `failed[]`）。
 */
export function moveEntries(context, { targets = [], reason, category = null, newCategory = null, subPath = null, newSubPath = null, actor = null } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '批量搬家必须带 reason。')
  if (!Array.isArray(targets) || targets.length === 0) {
    throw wbError(CODES.INVALID_CONTENT, '批量搬家需要 targets（至少一条）。', {
      hint: 'targets: [{ sid, baseRev, newName?, category?, subPath? }]',
    })
  }
  /** 顶层的旧名 / 新名都接受；每个 target 里也有同样一组别名（见 moveEntry 的注释）。 */
  const baseCategory = category ?? newCategory ?? null
  const baseSubPath = subPath ?? newSubPath ?? null
  const warnings = []
  if (newCategory !== null && category === null) warnings.push(warn('LEGACY_ARG', '参数 newCategory 已更名为 category；本次按 category 处理。'))
  if (newSubPath !== null && subPath === null) warnings.push(warn('LEGACY_ARG', '参数 newSubPath 已更名为 subPath；本次按 subPath 处理。'))
  const batchId = `bulk-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
  const moved = []
  const failed = []
  for (const item of targets) {
    try {
      const result = moveEntry(context, {
        sid: item?.sid,
        baseRev: item?.baseRev,
        newName: item?.newName ?? null,
        category: item?.category ?? item?.newCategory ?? baseCategory,
        subPath: item?.subPath ?? item?.newSubPath ?? baseSubPath,
        reason,
        batchId,
        actor,
      })
      moved.push({ sid: result.sid, rev: result.rev, file: result.file })
    } catch (error) {
      failed.push({ sid: item?.sid ?? null, code: error?.code ?? CODES.INTERNAL_ERROR, message: String(error?.message ?? error).slice(0, 300) })
    }
  }
  return { batchId, total: targets.length, moved, failed, warnings }
}

/**
 * 删别名（I1，2026-12-03）：别名"只加不删"指的是**写入**不删；真要收回一个叫法走这里。
 * 与写一样进台账（action:"alias"，before=被删的别名），删完回最新别名清单。
 */
export function removeAliases(context, { sid = null, remove = [], reason, actor = null } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '删别名必须带 reason。', { hint: '例如「这个叫法只在一章里用过，收回」。' })
  const list = normalizeAliasInput(remove)
  if (list.length === 0) throw wbError(CODES.INVALID_CONTENT, 'remove 里没有别名。', { hint: 'remove:["炽天使"]' })
  const db = context.db
  const groupId = context.groupId
  const row = dao.getEntryBySidInGroup(db, sid, groupId)
  if (!row) throw wbError(CODES.NOT_FOUND, `找不到 sid ${sid ?? '(未给)'}。`, { hint: '先 wb_search{mode:"index"} 查 sid。' })
  const removed = []
  withWriteTx(db, () => {
    for (const alias of list) {
      if (dao.deleteAlias(db, { groupId, sid: row.sid, alias })) removed.push(alias)
    }
    if (removed.length > 0) {
      appendRevision(db, {
        action: 'alias',
        sid: row.sid,
        entry_key: row.entry_key,
        group_id: groupId,
        field: 'alias',
        before: removed.join('、'),
        after: null,
        reason,
        actor: actor?.actor ?? 'agent',
        session_id: actor?.sessionId ?? null,
        at: nowIso(),
      })
    }
  })
  return { sid: row.sid, displayId: displayId(row), removed, aliases: dao.listAliases(db, { groupId, sid: row.sid }) }
}

/* --------------------------- W-06：合并条目 --------------------------- */

/** 把多篇 doc 的字段拼成一篇（子条目按标题去重，目标优先）。 */
function buildMergedMarkdown({ title, blocks, children }) {
  const summary = blocks.map((block) => block.head.summary).find((text) => String(text ?? '').trim()) ?? ''
  const lines = [`# ${title}`, `简介：${summary}`, '详情：']
  blocks.forEach((block, index) => {
    const detail = String(block.head.detail ?? '').trim()
    if (!detail) return
    if (index > 0) lines.push(`〔合并自「${block.head.title}」〕`)
    for (const line of detail.split('\n')) lines.push(line)
  })
  const seen = new Set()
  const locators = []
  for (const block of blocks) {
    for (const line of String(block.head.sourceBlock ?? '').split('\n')) {
      const text = line.trim()
      if (!text || seen.has(text)) continue
      seen.add(text)
      locators.push(text)
    }
  }
  lines.push('用户原文：')
  for (const line of locators) lines.push(line)
  const aiLines = []
  for (const block of blocks) {
    for (const line of String(block.head.aiBlock ?? '').split('\n')) {
      if (line.trim()) aiLines.push(line)
    }
  }
  if (aiLines.length > 0) {
    lines.push('AI 补充：')
    for (const line of aiLines) lines.push(line)
  }
  /**
   * 2026-12-03（C4）：合并要保住「未收录」与子条目的「AI 补充」。
   *
   * 以前这里只拼 简介/详情/用户原文 —— 子条目里的 AI 补充与未收录**静默消失**，
   * 和"删改必须可见"的铁律直接冲突。现在按块收齐，去重后写回。
   */
  const omissionLines = []
  for (const block of blocks) {
    const text = String(block.head.omission ?? '').trim()
    if (text) omissionLines.push(text)
  }
  if (omissionLines.length > 0) {
    lines.push(`未收录：${[...new Set(omissionLines)].join('；')}`)
  }
  for (const child of children) {
    lines.push(`## ${child.title}`, `简介：${child.summary ?? ''}`, '详情：')
    for (const line of String(child.detail ?? '').split('\n')) lines.push(line)
    lines.push('用户原文：')
    for (const line of String(child.sourceBlock ?? '').split('\n')) {
      if (line.trim()) lines.push(line.trim())
    }
    const childAi = String(child.aiBlock ?? '').trim()
    if (childAi) {
      lines.push('AI 补充：')
      for (const line of childAi.split('\n')) if (line.trim()) lines.push(line)
    }
    const childOmission = String(child.omission ?? '').trim()
    if (childOmission) lines.push(`未收录：${childOmission}`)
  }
  return lines.join('\n') + '\n'
}

/**
 * W-06：把 `sources` 合并进 `target`（2.0 `merge_entries` 的 2.1 版）。
 *
 * 语义：目标条目留存、正文与来源按字段并起来、子条目按标题去重；
 * 被合并的条目走软删（进 `.已删/`，可恢复）；台账留一条 `action:'merge'`。
 */
export function mergeEntries(context, { target = {}, sources = [], reason, baseRev = null, actor = null } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '合并必须带 reason。', { hint: '例如「两条重复，合并后删掉旧的那条」。' })
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '合并需要库：请以读写模式打开工作区。')

  /**
   * 外层持租约（2026-12-01）。
   *
   * 合并 = 「改目标」+「删来源」两步。原先两步之间**没有任何租约**：commitEntry 自己抢一次又放掉，
   * deleteEntry 根本不抢锁 —— 于是中间崩掉会留下「目标已合并、来源还在」的半成品，
   * 台账里只有一条 merge、没有对应的删除记录，事后没人看得出差了什么。
   *
   * 现在整段包在**一把**租约里。租约进程内可重入（core/lock.mjs 的 HELD），
   * 所以里面的 commitEntry / reconcile 照常抢，不会自己和自己打架。
   */
  // 显式租约作用域：整段合并只持一把锁，里面的 commitEntry / reconcile 会 join（不会自己和自己打架）
  return withWriteLease(path.join(context.paths.logs, '.write.lock'), () =>
    mergeEntriesLocked(context, { target, sources, reason, baseRev, actor }),
  )
}

/** mergeEntries 的持锁部分（外层保证这一整段是同一次租约）。 */
function mergeEntriesLocked(context, { target = {}, sources = [], reason, baseRev = null, actor = null } = {}) {
  const db = context.db
  const groupId = context.groupId
  const targetRow = locateTarget(db, { groupId, sid: target.sid, category: target.category, subPath: target.subPath, name: target.name })
  if (!targetRow) {
    throw wbError(CODES.NOT_FOUND, `找不到合并目标：${target.name ?? target.sid ?? '(未给)'}`, { hint: '先 wb_search{mode:"index"} 查到 sid。' })
  }
  if (targetRow.parent_sid) {
    throw wbError(CODES.INVALID_CONTENT, `「${targetRow.name}」是子条目，不能作为合并目标。`, { hint: '合并只能发生在两个顶层条目之间。' })
  }
  if (!Array.isArray(sources) || sources.length === 0) {
    throw wbError(CODES.INVALID_CONTENT, 'merge 需要 sources（至少一条）。', { hint: 'sources: [{ sid }] 或 [{ name, category }]。' })
  }

  const sourceRows = []
  for (const item of sources) {
    const src = locateTarget(db, { groupId, sid: item?.sid ?? (typeof item === 'string' ? item : null), category: item?.category, subPath: item?.subPath, name: item?.name })
    if (!src) throw wbError(CODES.NOT_FOUND, `找不到要合并的条目：${item?.name ?? item?.sid ?? JSON.stringify(item)}`)
    if (src.parent_sid) throw wbError(CODES.INVALID_CONTENT, `「${src.name}」是子条目，不能单独合并（合它的父条目）。`)
    if (src.sid === targetRow.sid) throw wbError(CODES.INVALID_CONTENT, '不能把条目合并进它自己。')
    if (!sourceRows.some((row) => row.sid === src.sid)) sourceRows.push(src)
  }

  const blocks = []
  for (const row of [targetRow, ...sourceRows]) {
    const abs = assertInside(context.paths.docs, row.file)
    const raw = readIf(abs)
    if (!raw) throw wbError(CODES.NOT_FOUND, `条目「${row.name}」对应的 txt 不存在：${row.file}`, { hint: '先 wb_read 触发一次对账。' })
    const parsed = parseBody(raw.toString('utf8'), { fileName: `${row.file.split('/').pop()}` })
    if (!parsed.ok || !parsed.head) {
      throw wbError(CODES.UNPARSABLE_TXT, `「${row.name}」的正文不合法，不能合并。`, { data: { file: row.file, errors: parsed.errors } })
    }
    blocks.push(parsed)
  }

  const seenChild = new Set()
  const children = []
  for (const block of blocks) {
    for (const child of block.children ?? []) {
      if (seenChild.has(child.title)) continue
      seenChild.add(child.title)
      children.push(child)
    }
  }

  const markdown = buildMergedMarkdown({ title: targetRow.name, blocks, children })
  /**
   * `baseRev` **必须由调用方给**（2026-11-26 自查修正）。
   *
   * 先前写成 `baseRev ?? targetRow.current_rev`：省略 baseRev 时偷偷塞当前 rev，
   * 冲突检测形同虚设 —— 别人刚改过这条，合并照样覆盖，而且台账上看不出异常。
   * 现在与 update 同一条纪律：不给 baseRev 就是 REV_CONFLICT。
   */
  if (baseRev === null || baseRev === undefined) {
    throw wbError(CODES.REV_CONFLICT, `合并目标「${targetRow.name}」已存在（rev ${targetRow.current_rev}），这次没带 baseRev。`, {
      hint: `先 wb_read 拿到 rev，再带 baseRev:${targetRow.current_rev} 合并。`,
      data: { currentRev: targetRow.current_rev, sid: targetRow.sid },
    })
  }
  const written = commitEntry(context, {
    action: 'update',
    target: { sid: targetRow.sid },
    markdown,
    reason,
    baseRev,
    actor: actor ?? { actor: 'agent', origin: 'merge' },
  })

  const mergedSids = []
  for (const row of sourceRows) {
    /**
     * 删之前**现读一次 rev**：`commitEntry` 与上一次 `deleteEntry` 都可能触发对账，
     * 把剩下那条的 current_rev 推高；拿最开始读到的 rev 去删会误报 REV_CONFLICT。
     */
    const fresh = dao.getEntryBySid(db, row.sid)
    if (!fresh || fresh.deleted_at) continue
    deleteEntry(context, {
      sid: fresh.sid,
      baseRev: Number(fresh.current_rev ?? 0),
      force: true,
      reason: `合并进「${targetRow.name}」：${reason}`,
    })
    mergedSids.push(fresh.sid)
  }

  const revision = appendRevision(db, {
    action: 'merge',
    sid: targetRow.sid,
    entry_key: targetRow.entry_key,
    group_id: groupId,
    field: 'sources',
    before: sourceRows.map((row) => row.name).join('、'),
    after: targetRow.name,
    reason,
    actor: actor?.actor ?? 'merge',
    session_id: actor?.sessionId ?? null,
    at: nowIso(),
  })

  return {
    sid: targetRow.sid,
    displayId: displayId(targetRow),
    rev: written.rev,
    merged: sourceRows.length,
    mergedSids,
    revisionRev: Number(revision.rev ?? 0),
  }
}


