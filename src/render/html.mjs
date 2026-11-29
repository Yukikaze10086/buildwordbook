// * 自包含 HTML 渲染器。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-render-html

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATEGORIES, migrateCategoryId, CATEGORY_IDS } from '../categories.mjs'

/** 引用原文内联展示的字数上限（完整原文在 IR 文件里） */
const QUOTE_LIMIT = 600

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 固定页面框架的默认位置。 */
export const DEFAULT_TEMPLATE_PATH = path.resolve(HERE, '..', '..', 'templates', 'worldbook.template.html')

const TEMPLATE_CACHE = new Map()

/**
 * 读取固定模板（按路径 + mtime 缓存，测试里可传自定义路径）。
 *
 * 为什么要 mtime：Host 是长驻进程，用户改完 `templates/*.html` 之后
 * "下次渲染即同步"必须真的成立 —— 旧实现只按路径缓存，改模板得重启 DSH 才生效。
 * @param {string} [templatePath]
 */
export function loadTemplate(templatePath = DEFAULT_TEMPLATE_PATH) {
  const file = path.resolve(templatePath)
  const cached = TEMPLATE_CACHE.get(file)
  if (cached) {
    try {
      if (fs.statSync(file).mtimeMs === cached.mtimeMs) return cached.text
    } catch {
      /* 模板被删了：走下面的读取，让它抛真正的错误 */
    }
  }
  const text = fs.readFileSync(file, 'utf8')
  let mtimeMs = 0
  try {
    mtimeMs = fs.statSync(file).mtimeMs
  } catch {
    /* 读得到但 stat 不到（极少见）：mtime 记 0，等于每次重读 */
  }
  TEMPLATE_CACHE.set(file, { text, mtimeMs })
  return text
}


/**
 * 把 `{{KEY}}` 占位符替换成内容。
 * 值里的 `$&` 之类不会被当成替换模式（用函数形式），因此正文含 `$` 也安全。
 */
export function fillTemplate(template, vars) {
  return String(template).replace(/\{\{([A-Z0-9_]+)\}\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : whole,
  )
}

export function renderWorldbookHtml(worldbook, { refIndex = new Map(), validation = null, templatePath } = {}) {
  const title = worldbook?.title ?? '世界观设定书'
  const sections = Array.isArray(worldbook?.sections) ? worldbook.sections : []
  const entries = sections.flatMap((s) => s.entries ?? [])
  const sources = Array.isArray(worldbook?.sources) ? worldbook.sources : []
  const sourceLabels = buildSourceLabels(worldbook, refIndex)

  // 按分区归拢，只渲染有内容的分区。
  //
  // **未匹配兜底**：旧分类（detail）映射到「其他」；万一某个 section 的 category
  // 既不在 CATEGORIES 里、也不是已知旧分类，它会被收进一个「其他（未分类）」分区
  // 并显示原始 category —— 绝不允许它静静地不进任何分组、整个设定域从页面上消失。
  const catOf = (section) => migrateCategoryId(section?.category ?? 'other')
  const grouped = CATEGORIES.map((cat) => ({
    cat,
    sections: sections.map((s, index) => ({ section: s, index })).filter(({ section }) => catOf(section) === cat.id),
  })).filter((g) => g.sections.length > 0)

  const unmatched = sections
    .map((s, index) => ({ section: s, index }))
    .filter(({ section }) => !CATEGORY_IDS.includes(catOf(section)))
  if (unmatched.length > 0) {
    grouped.push({
      cat: {
        id: 'unmatched',
        name: '其他（未分类）',
        description: '这些设定域的 category 不在现行分类里；已原样保留并显示原始取值，避免内容从页面上消失。',
      },
      sections: unmatched,
    })
  }

  const timeline = buildTimeline(sections, refIndex)
  const navHtml = grouped.map((g) => renderNavCategory(g)).join('')
  const bodyHtml =
    grouped.map((g) => renderCategoryBlock(g, refIndex, sourceLabels)).join('') +
    (timeline.length > 0 ? renderTimelineSection(timeline) : '')

  const catSummary = grouped
    .map((g) => `${g.cat.name} ${g.sections.reduce((n, x) => n + (x.section.entries?.length ?? 0), 0)}`)
    .join(' · ')
  // 内嵌一份结构化数据，便于其他平台从同一个文件里取数
  const embedded = JSON.stringify({
    title,
    generatedAt: worldbook?.generatedAt ?? null,
    sections,
    sources,
  }).replace(/</g, '\\u003c')

  const sideMeta = [
    `生成于 <b>${esc(formatTime(worldbook?.generatedAt))}</b><br>`,
    `来源 <b>${sources.length || '未记录'}</b> · 设定域 <b>${sections.length}</b> · 条目 <b>${entries.length}</b><br>`,
    esc(catSummary),
  ].join('\n        ')

  return fillTemplate(loadTemplate(templatePath), {
    TITLE: esc(title),
    SIDE_META: sideMeta,
    NAV: `${navHtml || '<div class="navEmpty">还没有条目。</div>'}\n      ${
      timeline.length && timeline.length > 0
        ? '<a class="navAppendix" href="#sec-timeline">附录 · 设定成型时间线</a>'
        : ''
    }`,
    BANNER: renderValidationBanner(validation),
    BODY: bodyHtml || '<div class="empty">世界书没有任何条目。</div>',
    FOOTER: renderFooter(worldbook, sources),
    DATA_JSON: embedded,
  })
}

/* ---------------------------------- 分区与目录 ---------------------------------- */

function renderNavCategory(group) {
  const total = group.sections.reduce((n, x) => n + (x.section.entries?.length ?? 0), 0)
  const secs = group.sections
    .map(({ section, index }) => {
      const links = (section.entries ?? [])
        .map((e) => {
          const kids = (e.children ?? [])
            .map(
              (c) =>
                `<li class="navChild"><a class="navEntryLink" href="#${esc(anchorId(childKey(e, c)))}">${esc(
                  c.title ?? '',
                )}</a></li>`,
            )
            .join('')
          return `<li><a class="navEntryLink" href="#${esc(anchorId(entryKey(e)))}">${esc(
            e.title ?? entryKey(e),
          )}</a>${kids ? `<ul class="navEntryList navChildList">${kids}</ul>` : ''}</li>`
        })
        .join('')
      return `<div class="navSec">
  <a class="navSecLink" href="#sec-${index}">${esc(section.name ?? `第 ${index + 1} 节`)}</a>
  <ul class="navEntryList">${links}</ul>
</div>`
    })
    .join('')
  return `<section class="navCat" data-cat="${esc(group.cat.id)}">
  <div class="navCatHead"><span>${esc(group.cat.name)}</span><span>${total}</span></div>
  ${secs}
</section>`
}

function renderCategoryBlock(group, refIndex, sourceLabels) {
  const inner = group.sections
    .map(({ section, index }) => {
      const entries = (section.entries ?? []).map((e) => renderEntry(e, refIndex, sourceLabels)).join('')
      return `<section class="section" id="sec-${index}"><h3>${esc(
        section.name ?? `第 ${index + 1} 节`,
      )}</h3>${entries}</section>`
    })
    .join('')
  return `<div class="catWrap">
  <h2 class="catHead">${esc(group.cat.name)}</h2>
  <p class="catDesc">${esc(group.cat.description)}</p>
  ${inner}
</div>`
}

/* ---------------------------------- 条目 ---------------------------------- */

function renderEntry(entry, refIndex, sourceLabels) {
  const key = entryKey(entry)
  return `<article class="entry" id="${esc(anchorId(key))}">
  <header class="entryHead">
    <h4 class="entryTitle">${esc(entry.title ?? key)}</h4>
    <code class="entryKey">${esc(entry.key ?? '')}</code>
    ${renderFusionChip(entry)}
  </header>
  ${renderSummary(entry)}
  ${renderDetail(entry, refIndex)}
  ${renderSourcesBlock(entry, refIndex, sourceLabels)}${renderOmission(entry)}
  ${renderAiSupplement(entry, refIndex)}
  ${renderFusionVersions(entry)}
  ${renderMentions(entry)}
  ${renderChildren(entry, refIndex, sourceLabels)}
  ${renderDecision(entry, refIndex)}
  ${renderLayer('cand', '候选 · AI 忠实整理', entry.candidates, refIndex)}
  ${renderLayer('supp', '补充 · AI 扩写', entry.supplements, refIndex)}
  ${renderLayer('note', '注释 · AI 推理', entry.notes, refIndex)}
  ${renderRevisions(entry.revisions, refIndex)}
  ${renderConflicts(entry.conflicts, refIndex)}
</article>`
}

/** 条目名称的稳定兜底：没有 key 时用 title 生成锚点 */
function entryKey(entry) {
  return entry?.key ?? entry?.title ?? ''
}

/** 子条目的稳定标识：优先用它自己的 key，否则用「父｜子」。 */
function childKey(entry, child) {
  return child?.key ?? `${entryKey(entry)}\uFF5C${child?.title ?? ''}`
}

/* ---------------------- 子条目（条目文档的两级结构） ---------------------- */

/**
 * 子条目 `<summary>` 的文案：**列出真名**，不再用「子条目（N）」这种通用标签。
 *
 * 通用标签的问题是可读性为零：折叠起来以后，读者不知道里面是什么，
 * 只能一个个点开找。列出名字之后，折叠状态本身就是一张目录。
 * 名字太多时按总字数截断，剩下的并成「等 N 项」（N 是**全部**子条目数，不是剩下几个）。
 */
function childSummaryLabel(list) {
  const names = list.map((c) => String(c?.title ?? c?.key ?? '').trim()).filter(Boolean)
  if (names.length === 0) return `子条目（${list.length}）`
  const MAX_CHARS = 40
  const parts = []
  let used = 0
  for (const n of names) {
    if (parts.length > 0 && used + n.length > MAX_CHARS) break
    parts.push(n)
    used += n.length + 1 // 「、」也算一个字
  }
  const rest = names.length - parts.length
  return `子条目：${parts.join('、')}${rest > 0 ? ` 等 ${names.length} 项` : ''}`
}

/**
 * 子条目渲染成缩进小节（条目文档方案 §6）。
 * 结构与父条目**同构**：同样有简介 / 详情 / 来源 / AI 补充，只是收在父条目里。
 */
function renderChildren(entry, refIndex, sourceLabels) {
  const list = Array.isArray(entry?.children) ? entry.children : []
  if (list.length === 0) return ''
  const inner = list
    .map((c) => {
      const key = childKey(entry, c)
      return `<section class="childEntry" id="${esc(anchorId(key))}">
  <h5 class="childTitle">${esc(c.title ?? key)}</h5>
  ${renderSummary(c)}
  ${renderDetail(c, refIndex)}
  ${renderSourcesBlock(c, refIndex, sourceLabels)}${renderOmission(c)}
  ${renderAiSupplement(c, refIndex)}
  ${renderLayer('cand', '候选 · AI 忠实整理', c.candidates, refIndex)}
  ${renderLayer('supp', '补充 · AI 扩写', c.supplements, refIndex)}
  ${renderLayer('note', '注释 · AI 推理', c.notes, refIndex)}
</section>`
    })
    .join('\n  ')
  // 默认**收起**：子条目的名字已经写在 summary 里，展开与否由读者决定。
  // （这里原来硬编码 `open`，实测成品 35 个 <details> 全部展开，把正文夹在中间。）
  return `<details class="children"><summary>${esc(childSummaryLabel(list))}</summary><div class="inner">${inner}</div></details>`
}

/* ------------------------ 同名融合（脚本只摆材料） ------------------------ */

function renderFusionChip(entry) {
  const f = entry?.fusion
  if (!f || !f.versions) return ''
  return `<span class="chip note" title="脚本机械合并：语义融合由 agent 在阶段②完成">同名 ${f.versions} 篇</span>`
}

function renderFusionVersions(entry) {
  const f = entry?.fusion
  if (!f || !Array.isArray(f.others) || f.others.length === 0) return ''
  const rows = f.others
    .map(
      (o) => `<div class="item"><span class="srcLayer">${esc(o.file)}</span>${
        o.summary ? `<div class="srcQuote">${esc(o.summary)}</div>` : ''
      }${o.detail ? `<blockquote>${esc(shorten(o.detail, QUOTE_LIMIT))}</blockquote>` : ''}</div>`,
    )
    .join('')
  return `<details class="rev"><summary>其他版本（${f.others.length}）· 主体取自 ${esc(
    f.primaryFile ?? '',
  )}</summary><div class="inner">${rows}</div></details>`
}

/** 全库提词：这个条目名在别的条目文档正文里被提到的地方（零 token，字面级） */
function renderMentions(entry) {
  const list = Array.isArray(entry?.mentions) ? entry.mentions : []
  if (list.length === 0) return ''
  const rows = list
    .map(
      (m) =>
        `<div class="item"><span class="srcLayer">${esc(m.file)}</span><blockquote>${esc(
          shorten(m.snippet ?? '', QUOTE_LIMIT),
        )}</blockquote></div>`,
    )
    .join('')
  return `<details class="rev"><summary>其他条目中提到（${list.length}）</summary><div class="inner">${rows}</div></details>`
}

/** 条目简介 */
function renderSummary(entry) {
  const text = String(entry?.summary ?? '').trim()
  if (!text) return ''
  return `<p class="entrySummary">${esc(text)}</p>`
}

/**
 * 条目详情。
 *
 * 四段式的 `detail` 是主体；四层式的 `canonical`（基准）也在这里渲染——
 * 两者语义不同，标签不同，但视觉权重一致，避免读者混淆。
 */
function renderDetail(entry, refIndex) {
  const out = []
  const detail = String(entry?.detail ?? '').trim()
  if (detail) out.push(`<div class="entryDetail"><span class="badge base">详情</span>${esc(detail)}</div>`)
  if (entry?.canonical) {
    out.push(
      `<div class="canon"><span class="badge base">基准 · 来自你的设定</span>${esc(
        entry.canonical,
      )}${renderRefList(entry.canonicalRefs, refIndex)}</div>`,
    )
  }
  return out.join('\n  ')
}

/**
 * 「未收录」：这条设定相对原文删/改了哪些部分。
 *
 * 为什么放进成品：删减如果没有出现在读者能看到的地方，就等于没申报。
 * 这一块默认**展开**（不同于 AI 补充）——它是警示，不是佐料。
 */
function renderOmission(entry) {
  const text = String(entry?.omission ?? '').trim()
  if (!text) return ''
  // 前导换行：没有申报时连空白行都不多留一行（r1 逐字节等价性要求）
  return `\n  <details class="omission" open><summary>未收录 · 与原文的差异</summary><div class="inner">${esc(text)}</div></details>`
}

/** AI 补充块：四段式的 aiSupplement，以及四层式里散落的 AI 内容统一入口 */
function renderAiSupplement(entry, refIndex) {
  const list = Array.isArray(entry?.aiSupplement) ? entry.aiSupplement : []
  if (list.length === 0) return ''
  const inner = list
    .map((it) => {
      const kind = it?.kind ? `<span class="srcLayer">${esc(aiKindLabel(it.kind))}</span>` : ''
      const note = it?.note ? `<span class="refs">${esc(it.note)}</span>` : ''
      const src = it?.source ? `<span class="srcLayer">${esc(it.source)}</span>` : ''
      return `<div class="item">${esc(it?.text ?? '')}${kind}${src}${note}${renderRefList(
        [it?.ref].filter(Boolean),
        refIndex,
      )}</div>`
    })
    .join('')
  // 默认**收起**（原来是硬编码 `open`）：AI 补充是佐料，不该把正文挤下去。
  return `<details class="supp"><summary>AI 补充（${list.length}）</summary><div class="inner">${inner}</div></details>`
}

function aiKindLabel(kind) {
  switch (kind) {
    case 'candidate':
      return 'AI 忠实整理'
    case 'note':
      return 'AI 推理'
    default:
      return 'AI 扩写'
  }
}

/**
 * 资料来源。
 *
 * 两套模型共用这一块：
 *   · 四段式 —— 条目直接给 `sources`（来源）与 `quotes`（引用），来源与引用分行摊开；
 *   · 四层式 —— 从各字段的 ref 汇总去 refIndex 里取来源与原文。
 * 判据始终是「是哪一段材料支撑了这条设定」。
 */
function renderSourcesBlock(entry, refIndex, sourceLabels) {
  const simple = renderSimpleSources(entry)
  if (simple) return simple
  return renderIndexedSources(entry, refIndex, sourceLabels)
}

/** 四段式：来源 + 引用 */
function renderSimpleSources(entry) {
  const sources = Array.isArray(entry?.sources) ? entry.sources : []
  const quotes = Array.isArray(entry?.quotes) ? entry.quotes : []
  if (sources.length === 0 && quotes.length === 0) return ''

  const bySource = new Map()
  const keyOf = (s) => String(s ?? '').trim() || '（未标注来源）'
  for (const s of sources) {
    const label = keyOf(s?.title ?? s?.name ?? s?.path ?? s?.url ?? s?.id)
    if (!bySource.has(label)) bySource.set(label, { source: s, quotes: [] })
  }
  for (const q of quotes) {
    const label = keyOf(q?.source ?? q?.ref)
    if (!bySource.has(label)) bySource.set(label, { source: null, quotes: [] })
    bySource.get(label).quotes.push(q)
  }

  const rows = [...bySource.entries()]
    .map(([label, { source, quotes: list }]) => {
      const kind = source?.kind ?? (source ? 'user' : 'unknown')
      const chip =
        kind === 'ai'
          ? '<span class="chip supp">AI 侧来源</span>'
          : kind === 'unknown'
            ? '<span class="chip note">来源待考</span>'
            : '<span class="chip base">用户侧来源</span>'
      const loc = source?.url
        ? `<code class="ref">${esc(source.url)}</code>`
        : source?.path
          ? `<code class="ref">${esc(source.path)}</code>`
          : ''
      const note = source?.note ? `<span class="srcUse">${esc(source.note)}</span>` : ''
      const quoteItems = list
        .map(
          (q) =>
            `<li>${q?.ref ? `<code class="ref">${esc(q.ref)}</code>` : ''}${
              q?.time ? `<span class="srcTime">${esc(q.time)}</span>` : ''
            }<blockquote>${esc(shorten(q?.text ?? '', QUOTE_LIMIT))}</blockquote>${
              q?.note ? `<div class="srcQuote">${esc(q.note)}</div>` : ''
            }</li>`,
        )
        .join('')
      return `<div class="srcRow">
  <div class="srcHead"><span class="srcName">${esc(label)}</span>${chip}${loc}${note}<span class="srcUse">引用 ${
        list.length
      } 条</span></div>
  ${list.length ? `<ul class="srcRefs">${quoteItems}</ul>` : ''}
</div>`
    })
    .join('')

  const quoteTotal = quotes.length
  // 默认**收起**（原来是硬编码 `open`）：来源块的数量与条目数同量级，
  // 展开时会把整页正文切成碎片——需要查证的人自己点开。
  return `<details class="srcBlock"><summary>来源与引用 · ${bySource.size} 个来源 / ${quoteTotal} 条引用</summary><div class="inner">${rows}</div></details>`
}

/** 四层式：按来源汇总 refIndex 里的引用 */
function renderIndexedSources(entry, refIndex, sourceLabels) {
  const uses = collectEntryRefs(entry)
  if (uses.length === 0) return ''
  const chosen = entry?.baselineDecision?.chosenRef ?? null
  const bySource = new Map()
  for (const u of uses) {
    const ref = refIndex.get(u.ref)
    const sourceId = ref?.sourceId ?? '（未知来源）'
    if (!bySource.has(sourceId)) bySource.set(sourceId, [])
    bySource.get(sourceId).push(u)
  }
  const rows = [...bySource.entries()]
    .map(([sourceId, list]) => {
      const counts = {}
      for (const u of list) counts[u.use] = (counts[u.use] ?? 0) + 1
      const summary = Object.entries(counts)
        .map(([k, v]) => `${k} ×${v}`)
        .join('、')
      const isChosen = chosen !== null && list.some((u) => u.ref === chosen)
      const items = list
        .map((u) => {
          const ref = refIndex.get(u.ref)
          const quote = ref ? shorten(ref.text, 320) : '（引用索引中找不到该来源）'
          return `<li><code class="ref">${esc(u.ref)}</code><span class="srcLayer">${esc(u.use)}</span>${
            ref ? `<span class="srcTime">${esc(timeLabel(ref))}</span>` : ''
          }<blockquote>${esc(quote)}</blockquote></li>`
        })
        .join('')
      const label = sourceLabels.get(sourceId) ?? sourceId
      return `<div class="srcRow">
  <div class="srcHead"><span class="srcName">${esc(label)}</span>${
        isChosen ? '<span class="chip base">基准来源</span>' : ''
      }<span class="srcUse">${esc(summary)}</span></div>
  <ul class="srcRefs">${items}</ul>
</div>`
    })
    .join('')
  return `<details class="srcBlock"><summary>资料来源 · ${bySource.size} 个来源 / ${uses.length} 条引用</summary><div class="inner">${rows}</div></details>`
}

/** 基准取舍：哪些来源竞争这条设定、谁胜出、依据是什么 */
function renderDecision(entry, refIndex) {
  const d = entry.baselineDecision
  if (!d || typeof d !== 'object') return ''
  const modeLabel = d.mode === 'select' ? '择一为基准' : d.mode === 'merge' ? '多来源合并为基准' : String(d.mode)
  const rows = []
  if (d.chosenRef) {
    const r = refIndex.get(d.chosenRef)
    rows.push(
      `<div class="decRow">选中 <code class="ref">${esc(d.chosenRef)}</code>${
        r ? `<span class="srcTime">${esc(timeLabel(r))}</span>` : ''
      }</div>`,
    )
  }
  if (d.semanticPrecision) rows.push(`<div class="decRow"><b>语义更精准</b>：${esc(d.semanticPrecision)}</div>`)
  if (d.recency) rows.push(`<div class="decRow"><b>时间更新</b>：${esc(d.recency)}</div>`)
  if (d.note) rows.push(`<div class="decRow"><b>合并依据</b>：${esc(d.note)}</div>`)
  const overrides = d.overrides ?? []
  if (overrides.length) {
    rows.push(
      `<div class="decRow"><b>被取代</b>：${overrides.map((o) => `<code class="ref">${esc(o)}</code>`).join('')}</div>`,
    )
  }
  return `<div class="decision"><span class="badge base">取舍 · ${esc(modeLabel)}</span>${rows.join('')}</div>`
}

/** 时间标签：标明时间来自消息还是文件修改时间，避免读者误以为两者可直接比较 */
function timeLabel(ref) {
  if (!ref?.time) return '（无时间信息）'
  const t = formatTime(safeIso(ref.time))
  return ref.timeSource === 'file-mtime' ? `${t}（文件修改时间）` : `${t}（消息时间）`
}

function collectEntryRefs(entry) {
  const out = []
  for (const r of entry.canonicalRefs ?? []) out.push({ ref: r, use: '基准' })
  for (const [field, label] of [
    ['candidates', '候选'],
    ['supplements', '补充'],
    ['notes', '注释'],
  ]) {
    for (const it of entry[field] ?? []) if (it?.ref) out.push({ ref: it.ref, use: label })
  }
  for (const r of entry.revisions ?? []) if (r?.ref) out.push({ ref: r.ref, use: '修订' })
  for (const c of entry.conflicts ?? []) for (const r of c?.between ?? []) out.push({ ref: r, use: '冲突' })
  return out
}

function renderLayer(cls, label, items, refIndex) {
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) return ''
  const inner = list
    .map(
      (it) =>
        `<div class="item">${esc(it.text)}${it.note ? `<span class="refs">${esc(it.note)}</span>` : ''}${renderRefList(
          [it.ref].filter(Boolean),
          refIndex,
        )}</div>`,
    )
    .join('')
  return `<details class="${cls}"><summary>${esc(label)}（${list.length}）</summary><div class="inner">${inner}</div></details>`
}

function renderRevisions(revisions, refIndex) {
  const list = Array.isArray(revisions) ? revisions : []
  if (list.length === 0) return ''
  const inner = list
    .map(
      (r) =>
        `<div class="item">${esc(r.text)}${
          r.supersededBy ? `<span class="refs">已被取代：${esc(shorten(r.supersededBy, 120))}</span>` : ''
        }${renderRefList([r.ref].filter(Boolean), refIndex)}</div>`,
    )
    .join('')
  return `<details class="rev"><summary>修订历史 · 被后续输入取代（${list.length}）</summary><div class="inner">${inner}</div></details>`
}

function renderConflicts(conflicts, refIndex) {
  const list = Array.isArray(conflicts) ? conflicts : []
  if (list.length === 0) return ''
  return `<div class="conflict"><span class="label">未决冲突（${list.length}）</span>${list
    .map((c) => `<div class="item">${esc(c.text)}${renderRefList(c.between, refIndex)}</div>`)
    .join('')}</div>`
}

/** 引用列表：显示 ref + 层标签，并可展开回看原文片段 */
function renderRefList(refs, refIndex) {
  const list = (Array.isArray(refs) ? refs : []).filter(Boolean)
  if (list.length === 0) return ''
  const items = list
    .map((r) => {
      const ref = refIndex?.get(r)
      const label = ref ? layerLabel(ref.layer) : '未知来源'
      const quote = ref ? shorten(ref.text, QUOTE_LIMIT) : '（引用索引中找不到该来源）'
      return `<li><code class="ref">${esc(r)}</code><span class="refs">${esc(label)}</span><blockquote>${esc(
        quote,
      )}</blockquote></li>`
    })
    .join('')
  // `</div>` 收在 `.inner` 上：漏了它整块「出处原文」的 DOM 会一直开到后面的条目里去（P1-26）
  return `<details class="refbox"><summary>出处原文（${list.length}）</summary><div class="inner"><ul>${items}</ul></div></details>`
}

/* ---------------------------------- 时间线 ---------------------------------- */

export function buildTimeline(sections, refIndex) {
  const rows = []
  for (const section of sections) {
    for (const entry of section.entries ?? []) {
      const hasRevision = (entry.revisions ?? []).length > 0
      for (const refId of entry.canonicalRefs ?? []) {
        const ref = refIndex.get(refId)
        if (!ref) continue
        rows.push({
          refId,
          sourceId: ref.sourceId,
          order: ref.order,
          time: ref.message?.time ?? null,
          quote: shorten(ref.text, 240),
          entryKey: entryKey(entry),
          entryTitle: entry.title ?? entryKey(entry),
          section: section.name ?? '',
          hasRevision,
        })
      }
    }
  }
  rows.sort((a, b) => (a.sourceId === b.sourceId ? a.order - b.order : a.sourceId < b.sourceId ? -1 : 1))
  return rows
}

export function renderTimelineSection(rows) {
  const groups = new Map()
  for (const row of rows) {
    if (!groups.has(row.sourceId)) groups.set(row.sourceId, [])
    groups.get(row.sourceId).push(row)
  }
  const blocks = [...groups.entries()]
    .map(([sourceId, list]) => {
      const items = list
        .map(
          (row) => `<div class="tl-item">
  <div class="tl-when">#${row.order + 1}${row.time ? ` · ${esc(formatTime(safeIso(row.time)))}` : ''}${
            row.hasRevision ? '<span class="tl-flag">该条目含修订</span>' : ''
          }</div>
  <blockquote>${esc(row.quote)}</blockquote>
  <div class="tl-to">归入 → <a href="#${esc(anchorId(row.entryKey))}">${esc(row.entryTitle)}</a>${
            row.section ? `　${esc(row.section)}` : ''
          }</div>
</div>`,
        )
        .join('')
      return `<details><summary>${esc(String(sourceId))}（${list.length} 条基准）</summary><div class="inner">${items}</div></details>`
    })
    .join('')
  return `<div class="catWrap appendix"><section class="section appendix" id="sec-timeline"><h2 class="catHead">附录 · 设定成型时间线</h2><p class="catDesc">按语料顺序列出每条<strong>基准</strong>的出处，便于回看设定如何逐步成型。跨来源的相对先后无从断言，故按来源分组、不做跨来源排序。</p>${blocks}</section></div>`
}

/* ---------------------------------- 收尾与工具 ---------------------------------- */

function renderValidationBanner(validation) {
  if (!validation) return ''
  if (validation.ok) {
    // 计数口径：stats.entries 含子条目（条目总数），侧栏的「条目」是顶层条目数。
    // 两个数不同就都说出来，否则读者会以为页面漏条目了。
    const total = validation.stats.entries ?? 0
    const kids = validation.stats.children ?? 0
    const count = kids > 0 ? `共 ${total - kids} 条条目 · ${kids} 个子条目` : `共 ${total} 条条目`
    return `<div class="banner"><div class="box ok">溯源校验通过：所有基准均引用用户侧来源，所有 AI 内容均引用 AI 侧来源。${count}。</div></div>`
  }
  return `<div class="banner"><div class="box bad">溯源校验未通过（${validation.errors.length} 项）：${esc(
    validation.errors.slice(0, 4).join('；'),
  )}</div></div>`
}

export function renderFooter(worldbook, sources) {
  const policyList = Object.entries(worldbook?.policy ?? {})
    .map(([k, v]) => `<li><b>${esc(k)}</b>：${esc(v)}</li>`)
    .join('')
  const sourceList = sources
    .map(
      (s) =>
        `<li>${esc(s.title ?? s.id ?? '')}${s.url ? ` — <code class="ref">${esc(s.url)}</code>` : ''}${
          s.path ? ` — <code class="ref">${esc(s.path)}</code>` : ''
        }</li>`,
    )
    .join('')
  return `<details><summary>本文件的权威性规则</summary><div class="inner"><ul>${policyList}</ul></details>
<details><summary>语料来源（${sources.length}）</summary><div class="inner"><ul>${sourceList}</ul></div></details>`
}

function buildSourceLabels(worldbook, refIndex) {
  const labels = new Map()
  for (const s of worldbook?.sources ?? []) {
    if (s.id) labels.set(s.id, s.title || s.url || s.path || s.id)
  }
  for (const ref of refIndex.values()) {
    if (!labels.has(ref.sourceId)) labels.set(ref.sourceId, ref.sourceId)
  }
  return labels
}

function layerLabel(layer) {
  switch (layer) {
    case 'baseline':
      return '基准层'
    case 'baseline-candidate':
      return '基准候选层'
    case 'supplement':
      return 'AI 正文层'
    case 'note':
      return 'AI 推理层'
    default:
      return String(layer ?? '未知')
  }
}

export function anchorId(key) {
  return `k-${String(key ?? '').replace(/[^\w\u4e00-\u9fa5-]/g, '-')}`
}

function shorten(text, max) {
  const t = String(text ?? '')
  return t.length <= max ? t : `${t.slice(0, max)}…（完整原文见 IR 文件）`
}

/**
 * 坏时间戳的兜底：`new Date('不是时间').toISOString()` 会抛 RangeError，
 * 一抛就整页渲染失败（一个坏字段毁掉整本设定书）。转不出来就回 null，
 * 由 `formatTime(null)` 统一显示「未知时间」。
 */
function safeIso(value) {
  if (value === null || value === undefined || value === '') return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function formatTime(iso) {
  if (!iso) return '未知时间'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

