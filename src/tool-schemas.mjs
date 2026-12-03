// 各工具的 parameters（标准 JSON Schema）。数量以本文件的 export 为准，注释里不写死。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-tool-schemas


export const READ = {
  type: 'object',
  properties: {
    detail: { type: 'string', enum: ['brief', 'full', 'children'], description: 'brief=只要简介；full=整条；children=子条目清单' },
    sid: { type: 'string', description: '条目 sid（优先）' },
    name: { type: 'string' },
    category: { type: 'string', description: '分类 id 或中文名：world/geography/species/organization/artifact/history/other' },
    subPath: { type: 'array', items: { type: 'string' } },
    fields: { type: 'array', items: { type: 'string' }, description: '只要这些字段：简介/详情/用户原文/AI 补充' },
    maxChars: { type: 'integer', description: '本次最多回多少字（默认 6000）' },
    range: { type: 'string', description: '行区间，如 "12-40"' },
  },
  required: ['detail'],
}

export const SEARCH = {
  type: 'object',
  properties: {
    q: { type: 'string' },
    category: { type: 'string' },
    mode: { type: 'string', enum: ['content', 'index'] },
    limit: { type: 'integer' },
    snippetChars: { type: 'integer' },
  },
}

export const WRITE = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['create', 'update', 'section', 'append', 'variant'], description: 'create/update/section 写正文；append 分片追加（≤2000 字）；variant 记并行想法。改名/换分类/批量搬/合并请用 wb_move（库操作归维护）。' },
    markdown: { type: 'string', description: '条目文档正文（第一行必须是「# 条目名」）' },
    alias: {
      type: 'array',
      items: { type: 'string' },
      description: '该条目的别名（同一实体的其他叫法，组内唯一，最多 8 个）：只加不删，写入落台账（action=alias）。用别名调 wb_read 不需要再带 category。',
    },
    reason: { type: 'string', description: '为什么改（必填，会进台账）' },
    sources: {
      type: 'array',
      description: 'action=merge：要合并进 target 的条目（[{sid}] 或 [{name,category}]）',
      items: {
        type: 'object',
        properties: { sid: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' }, subPath: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    },
    targets: {
      type: 'array',
      description: 'action=move-batch：要搬的条目（[{sid,baseRev,newName?,category?,subPath?}]）',
      items: {
        type: 'object',
        properties: {
          sid: { type: 'string' },
          baseRev: { type: 'integer' },
          newName: { type: 'string' },
          category: { type: 'string' },
          subPath: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
    target: {
      type: 'object',
      properties: {
        sid: { type: 'string' },
        category: { type: 'string' },
        name: { type: 'string' },
        subPath: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    baseRev: { type: 'integer', description: '既有条目必填：先 wb_read 拿 rev' },
    mode: { type: 'string', enum: ['replace', 'section'], description: 'replace=整篇替换；section=只换 anchor 那个字段' },
    anchor: { type: 'string', description: 'mode=section 时的字段定位（如 详情 / 生理结构/详情）' },
    newName: { type: 'string', description: 'action=move：新条目名' },
    category: { type: 'string', description: 'action=move：新分类' },
    subPath: { type: 'array', items: { type: 'string' } },
    variant: {
      type: 'object',
      properties: { label: { type: 'string' }, rationale: { type: 'string' }, status: { type: 'string', enum: ['draft', 'adopted', 'rejected'] } },
      additionalProperties: false,
    },
    variantId: { type: 'string', description: 'action=variant：推进已有变体的状态（配 variant.status）' },
  },
  required: ['action', 'reason'],
}

export const DELETE = {
  type: 'object',
  properties: {
    reason: { type: 'string' },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' } },
    baseRev: { type: 'integer', description: '改/删既有条目必填，取自 wb_read 的 rev' },
    hard: { type: 'boolean', description: 'true=真删（默认软删，可恢复）' },
    force: { type: 'boolean', description: '有子条目时也要删，就连带软删子树' },
  },
  required: ['reason'],
}

export const APPEND = {
  type: 'object',
  properties: {
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    markdown_text: { type: 'string', description: '这一段追加内容（≤2000 字）' },
    anchor: { type: 'string', description: '追加到哪个子条目末尾（省略=顶层条目末尾）' },
    baseRev: { type: 'integer' },
    reason: { type: 'string' },
  },
  required: ['markdown_text', 'reason'],
}

export const EXPORT = {
  type: 'object',
  properties: {
    format: { type: 'string', enum: ['html', 'json', 'markdown'] },
    outDir: { type: 'string', description: '必填：解析后必须落在 成品/ 之内' },
    exclude: { type: 'array', items: { type: 'string' } },
  },
  required: ['format', 'outDir'],
}

export const MINDMAP = {
  type: 'object',
  properties: {
    format: { type: 'string', enum: ['html', 'mermaid', 'freemind', 'md', 'json'] },
    root: { type: 'string', description: '只画某一支（条目名或分类名）' },
    out: { type: 'string', description: '输出目录（默认 成品/）' },
  },
  required: ['format'],
}

export const GRAPH = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['query', 'link', 'unlink', 'stats', 'export', 'rebuild-mentions'] },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' } },
    depth: { type: 'integer', enum: [1, 2] },
    core: { type: 'string' },
    label: { type: 'string' },
    source: { type: 'object', properties: { sid: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' } }, additionalProperties: false },
    target: { type: 'object', properties: { sid: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' } }, additionalProperties: false },
    relation: {
      type: 'object',
      properties: { core: { type: 'string' }, label: { type: 'string' } },
      additionalProperties: false,
    },
    reason: { type: 'string' },
    includeMention: { type: 'boolean' },
    out: { type: 'string' },
  },
  required: ['action'],
}

export const EVOLUTION = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['history', 'revision'], description: 'history=列出这条条目的修订；revision=读某一版全文（配 rev）' },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    rev: { type: 'integer', description: 'action=revision：第几版' },
    all: { type: 'boolean', description: 'true=整个组的时间线' },
    out: { type: 'string', description: '写成 markdown 的路径（必须落在 成品/ 内）' },
  },
}

export const VALIDATE = {
  type: 'object',
  properties: {
    scope: { type: 'string', enum: ['entry', 'chapter'] },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    text: { type: 'string', description: '给一段候选正文一起校验（**不写盘**，用来"先验再写"）' },
    strictness: { type: 'string', enum: ['normal', 'strict'] },
  },
  required: ['scope'],
}

/** 2026-11-27 新增：按需提炼的极简知识图谱注入（wb_brief）。 */
export const BRIEF = {
  type: 'object',
  properties: {
    scene: { type: 'string', description: '这一章/这一段的场景描述（会拆词后按 名称+简介 打分选节点）' },
    names: { type: 'array', items: { type: 'string' }, description: '直接点名的设定（优先于 scene）' },
    sids: { type: 'array', items: { type: 'string' }, description: '直接给 UID（displayId 或 sid）' },
    budgetTokens: { type: 'integer', description: '注入块预算（默认 800），超了先砍关系、再砍简介、最后砍节点' },
    depth: { type: 'integer', description: '邻居跳数：0=只给点名的；1=再带一跳相关（默认 1）；2=两跳' },
    withRelations: { type: 'boolean', description: '是否附带关系行（默认 true）' },
    limit: { type: 'integer', description: '最多注入多少个节点（默认 24）' },
  },
}

/** 2026-11-26 新增：恢复软删。`delete` 说"可恢复"，但以前没有任何工具能恢复。 */
export const RESTORE = {
  type: 'object',
  properties: {
    reason: { type: 'string' },
    sid: { type: 'string', description: '要恢复的条目 sid（优先）' },
    name: { type: 'string', description: '或按名称找回收站里的条目' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' }, description: '和 name 一起用：限定子路径，避免同名条目认错' },
    trashFile: { type: 'string', description: '回收站里的具体文件（相对 草稿/），一般不填' },
  },
  required: ['reason'],
}

/** 2026-11-26 新增：卷（组）管理。绑定仍只由面板写（D-25），这里只建/改名/归档。 */
export const GROUPS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'create', 'rename', 'archive'] },
    gid: { type: 'string', description: 'rename / archive 必填：要动哪个组' },
    name: { type: 'string', description: 'create 必填（组名）；rename 必填（新名字）' },
    dir: { type: 'string', description: '组目录名（省略=用组名）' },
    reason: { type: 'string', description: 'archive 必填：为什么归档（会进台账）' },
  },
  required: ['action'],
}

/** 2026-11-26 新增：来源清单 + 引用台账（只读）。2026-11-28 加 text：读来源正文（含 docx）。 */
export const SOURCES = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'check', 'text'], description: 'list=列出已确认来源；check=查某个路径；text=读来源正文（docx 也能读，行号以本工具为准）' },
    path: { type: 'string', description: 'action=check / text 时必填（相对工作区）' },
    from: { type: 'integer', description: 'action=text 的起始行（1 起）' },
    to: { type: 'integer', description: 'action=text 的结束行' },
    maxChars: { type: 'integer', description: 'action=text 最多回多少字（默认 12000）' },
    limit: { type: 'integer', description: 'list 最多返回多少条（默认 200）' },
  },
  required: ['action'],
}

/* ───────── 2026-11-27 矩阵 v2 新增的 schema ───────── */

export const LIST = {
  type: 'object',
  properties: {
    group: { type: 'string', description: '组 gid（省略=当前组）' },
    category: { type: 'string', description: '只看某个分类（category_code）' },
    includeDeleted: { type: 'boolean', description: '连回收站里的一起列（默认否）' },
    limit: { type: 'integer', description: '每个分类最多列多少条（默认 500）' },
  },
}

export const STATUS = { type: 'object', properties: {} }

export const DRAFT_WRITE = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '草稿名（会变成 草稿/拆解/<组>/<名字>.md）' },
    text: { type: 'string', description: '草稿正文（≤512KB）。正文里要写清「来源路径#行区间」，否则写条目时会被判成没拆过' },
    mode: { type: 'string', enum: ['create', 'append', 'replace'], description: '默认 create：已存在就报错' },
    reason: { type: 'string', description: '为什么写这份草稿（可选）' },
  },
  required: ['name', 'text'],
}

export const DRAFT_READ = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '省略=列清单；给了就读这一份' },
    entity: { type: 'string', description: '按实体取碎片：把名字/路径含该关键词的草稿全部拼回来（聚合阶段用这个，不要重读语料）' },
    range: { type: 'string', description: '行区间，如 "1-80"' },
    maxChars: { type: 'integer', description: '最多回多少字（默认 6000）' },
  },
}

export const MOVE = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['move', 'move-batch', 'merge'], description: 'move=改名/换分类；move-batch=批量；merge=合并两条' },
    sid: { type: 'string', description: '要改的条目 sid（move 只认 sid）' },
    name: { type: 'string' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' } },
    target: { type: 'object', description: '{sid|name|category}，与 sid 二选一' },
    newName: { type: 'string', description: '改名后的名字' },
    newCategory: { type: 'string', description: '换到哪个分类' },
    newSubPath: { type: 'array', items: { type: 'string' } },
    baseRev: { type: 'integer', description: '改/删既有条目必填，取自 wb_read 的 rev' },
    targets: { type: 'array', description: 'move-batch 的批量目标', items: { type: 'object' } },
    sources: { type: 'array', description: 'merge 的源条目', items: { type: 'object' } },
    reason: { type: 'string' },
  },
  required: ['reason'],
}

export const GRAPH_LINK = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['link', 'unlink', 'rebuild-mentions'], description: '建边 / 删边 / 重算提及（查邻居与统计用 wb_export_graph）' },
    source: { type: 'object', description: '{sid|name|category}；link 必填' },
    target: { type: 'object', description: '{sid|name|category}；link 必填' },
    relation: { type: 'object', description: '{core, label}；link 必填（core 是关系种类，label 可省）' },
    sid: { type: 'string', description: 'query 用' },
    depth: { type: 'integer', description: 'query 深度 1/2' },
    reason: { type: 'string', description: 'link 必填：为什么建这条边（会进台账）' },
  },
  required: ['action'],
}

/** 生成类：统一带 action，便于「导出/查看」共用一个工具。 */
export const GRAPH_EXPORT = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['export', 'query', 'stats'] },
    sid: { type: 'string', description: 'action=query：从哪个条目出发' },
    name: { type: 'string', description: 'action=query：也可以用条目名' },
    depth: { type: 'integer', description: 'action=query：跳数 1 或 2（默认 1）' },
    core: { type: 'string', description: 'action=query：只看某一种关系' },
    includeMention: { type: 'boolean', description: 'action=query：是否带上提及边（默认不带）' },
    limit: { type: 'integer', description: 'action=query：返回边数上限（默认 50）' },
    out: { type: 'string', description: '导出路径（必须落在 成品/ 内）' },
  },
}

/** 演变/血统（原 wb_evolution）。 */
export const LINEAGE = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['history', 'revision', 'timeline', 'all'], description: 'history=修订列表；revision=某一版全文；timeline=这条条目的阶段时间线（给目标时默认）；all=整个组的时间线' },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    fileName: { type: 'string', description: '面板传来的文件名（=sid）' },
    rev: { type: 'integer', description: 'action=revision：第几版' },
    limit: { type: 'integer' },
    all: { type: 'boolean', description: 'true=整个组的时间线（不给目标时也是它）' },
    out: { type: 'string', description: '给了就导出演变 Markdown 到该路径（必须落在 成品/ 内）' },
  },
}
