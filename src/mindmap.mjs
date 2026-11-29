// * 思维导图 —— 读条目文档的抬头（分类 + 条目名）生成**竖版**自包含 HTML。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-mindmap

import { CATEGORIES, SEPARATOR } from './shortdoc.mjs'

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function anchorId(prefix, text) {
  return `${prefix}-${String(text ?? '').replace(/[^\w\u4e00-\u9fa5-]/g, '-')}`
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1f2328;--dim:#6b7280;--line:#d8dee4;--card:#f6f8fa;--accent:#1a7f37}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--dim:#8b949e;--line:#30363d;--card:#161b22;--accent:#3fb950}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
header{position:sticky;top:0;z-index:5;padding:12px 18px;background:var(--bg);border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:center;flex-wrap:wrap}
h1{margin:0;font-size:16px}
.meta{color:var(--dim);font-size:12px}
input[type=search]{margin-left:auto;min-width:200px;padding:5px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
main{padding:16px 18px 60px}
.cat{margin:0 0 18px}
.catHead{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;color:var(--accent)}
.catHead .n{color:var(--dim);font-weight:400;font-size:12px}
.sec{margin:6px 0 6px 14px;border-left:2px solid var(--line);padding-left:12px}
.secName{font-weight:600}
.entry{margin:2px 0 2px 14px}
.entry>summary{cursor:pointer}
.child{margin:2px 0 2px 22px;color:var(--dim)}
.childName{color:var(--fg)}
mark{background:var(--accent);color:var(--bg);border-radius:2px}
.hide{display:none}
.empty{color:var(--dim);padding:24px 0}
`

/**
 * 渲染竖版导图。
 * @param {object} worldbook 已派生的世界书（含 sections/entries/children）
 * @param {{title?: string}} opts
 */
export function renderMindmapHtml(worldbook, { title } = {}) {
  // HTML / MD / JSON 三个导出都走同一个 mindmapTree()，结构不会漂移
  const tree = mindmapTree(worldbook, title)
  const heading = tree.title
  const totalEntries = tree.counts.entries
  const totalChildren = tree.counts.children

  const body = tree.categories
    .map((cat) => {
      const n = cat.sections.reduce((a, s) => a + s.entries.length, 0)
      const secs = cat.sections
        .map(
          (s) => `<div class="sec">
  <div class="secName">${esc(s.name ?? '')}</div>
  ${s.entries
    .map((e) => {
      const title2 = e.title ?? e.key ?? ''
      const kids = e.children
        .map((c) => `<div class="child">└ <span class="childName">${esc(c.title ?? '')}</span></div>`)
        .join('')
      if (!kids) return `<div class="entry">· ${esc(title2)}</div>`
      return `<details class="entry" data-q="${esc(title2)}"><summary>▸ ${esc(title2)}</summary>${kids}</details>`
    })
    .join('\n  ')}
</div>`,
        )
        .join('')
      // id 必须和顶部导航的 href="#…" 用同一个 anchorId，否则目录里的链接点了没反应（P1-25）
      return `<section class="cat" id="${esc(anchorId('cat', cat.id))}" data-cat="${esc(cat.id)}">
  <div class="catHead"><span>${esc(cat.name)}</span><span class="n">${n} 条</span></div>
  ${secs}
</section>`
    })
    .join('\n')

  const nav = tree.categories.map((cat) => `<a href="#${esc(anchorId('cat', cat.id))}">${esc(cat.name)}</a>`).join(' · ')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(heading)} · 思维导图</title>
<style>${CSS}</style>
</head>
<body>
<header>
  <h1>${esc(heading)} · 思维导图</h1>
  <span class="meta">大类 ${tree.counts.categories} · 条目 ${totalEntries}${totalChildren ? ` · 子条目 ${totalChildren}` : ''} · 由条目文档抬头生成（零 token）</span>
  <input type="search" id="q" placeholder="搜索条目名…" autocomplete="off">
</header>
<main>
<p class="meta">${nav}</p>
${body || '<div class="empty">还没有条目文档。点「融合预览 / 生成导图」前，先让 agent 把设定写成 大肥鱼工作室/工作区/设定条目/ 下的条目文档。</div>'}
</main>
<script>
(function(){
  var q = document.getElementById('q');
  if(!q) return;
  var cats = [].slice.call(document.querySelectorAll('.cat'));
  q.addEventListener('input', function(){
    var term = q.value.trim().toLowerCase();
    cats.forEach(function(cat){
      var shown = 0;
      [].slice.call(cat.querySelectorAll('.entry')).forEach(function(el){
        var name = (el.getAttribute('data-q') || el.textContent || '').toLowerCase();
        var hit = term === '' || name.indexOf(term) !== -1;
        el.classList.toggle('hide', !hit);
        if(hit) shown++;
        if(hit && el.tagName === 'DETAILS') el.open = term !== '';
      });
      [].slice.call(cat.querySelectorAll('.sec')).forEach(function(sec){
        var any = [].slice.call(sec.querySelectorAll('.entry')).some(function(el){ return !el.classList.contains('hide') });
        sec.classList.toggle('hide', !any);
      });
      cat.classList.toggle('hide', shown === 0);
    });
  });
})();
</script>
</body>
</html>
`
}

/**
 * 把 worldbook 压成**两级树**：大类 → 子分类 → 条目 → 子条目。
 *
 * HTML / MD / JSON 三个导出共用这一份结构，避免三处各写一遍遍历逻辑
 * （那样迟早会漂移成三种不同的导图）。
 */
function mindmapTree(worldbook, title) {
  const sections = Array.isArray(worldbook?.sections) ? worldbook.sections : []
  const byCat = new Map()
  for (const s of sections) {
    const cat = String(s.category ?? 'other')
    if (!byCat.has(cat)) byCat.set(cat, [])
    byCat.get(cat).push(s)
  }

  const ordered = CATEGORIES.filter((c) => byCat.has(c.id)).map((c) => ({ cat: c, sections: byCat.get(c.id) }))
  for (const [id, list] of byCat) {
    if (!ordered.some((o) => o.cat.id === id)) {
      ordered.push({ cat: { id, name: id, description: '' }, sections: list })
    }
  }

  const categories = ordered.map(({ cat, sections: list }) => ({
    id: cat.id,
    name: cat.name,
    sections: list.map((s) => ({
      name: s.name ?? '',
      entries: (s.entries ?? []).map((e) => ({
        title: e.title ?? e.key ?? '',
        key: e.key ?? null,
        children: (e.children ?? []).map((c) => ({ title: c.title ?? '', key: c.key ?? null })),
      })),
    })),
  }))

  const sectionCount = sections.length
  const entryCount = categories.reduce((n, c) => n + c.sections.reduce((m, s) => m + s.entries.length, 0), 0)
  const childCount = categories.reduce(
    (n, c) => n + c.sections.reduce((m, s) => m + s.entries.reduce((k, e) => k + e.children.length, 0), 0),
    0,
  )

  return {
    title: title || worldbook?.title || '世界书思维导图',
    categories,
    counts: { categories: categories.length, sections: sectionCount, entries: entryCount, children: childCount },
  }
}

/**
 * 导图的 Markdown 导出（层级缩进列表，纯文本可直接粘进任何笔记）。
 * @param {object} worldbook
 * @param {{title?: string}} opts
 */
export function renderMindmapMarkdown(worldbook, { title } = {}) {
  const tree = mindmapTree(worldbook, title)
  const L = [
    `# ${tree.title} · 思维导图`,
    '',
    `> 由条目文档抬头生成（零 token）· 大类 ${tree.counts.categories} · 子分类 ${tree.counts.sections} · 条目 ${tree.counts.entries} · 子条目 ${tree.counts.children}`,
    '',
  ]
  for (const cat of tree.categories) {
    L.push(`- **${cat.name}**`)
    for (const sec of cat.sections) {
      L.push(`  - ${sec.name}`)
      for (const e of sec.entries) {
        L.push(`    - ${e.title}`)
        for (const c of e.children) L.push(`      - ${c.title}`)
      }
    }
  }
  L.push('')
  return L.join('\n')
}

/**
 * 导图的 JSON 导出（两级树，给别的脚本/工具吃）。
 * @param {object} worldbook
 * @param {{title?: string}} opts
 */
export function renderMindmapJson(worldbook, { title } = {}) {
  const tree = mindmapTree(worldbook, title)
  return JSON.stringify(
    {
      version: 1,
      generatedAt: new Date().toISOString(),
      title: tree.title,
      counts: tree.counts,
      categories: tree.categories,
    },
    null,
    2,
  )
}

/** 导图里条目锚点（与 worldbook.html 无关，仅供页内跳转）。 */
export { anchorId as mindmapAnchorId, SEPARATOR as MINDMAP_SEPARATOR }
