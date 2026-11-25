// 「世界书提示词」与配套的默认契约。
//
// 用途（用户 2026-11-25 说明）：这段文字会被**注入到生成的任务书里**，
// 帮 agent 明白"用户想要什么样的世界书"。不填就用这里的默认提示词 + 契约。
//
// 为什么默认值放在服务端：任务书是服务端写的。面板只负责显示/编辑与四个"快速选项"，
// 那些片段的文字也从这里取（`promptLibrary()`），面板不抄一份 —— 抄了必然漂。

/**
 * 默认修饰提示词（用户不填时注入任务书的那段）。
 * 写得短、可执行、不空喊：它只回答"这本文书要什么风格与颗粒度"。
 */
export const DEFAULT_TASK_PROMPT = [
  '这本文书是给**读者查阅**用的设定集，不是剧情小说。',
  '优先把规则、边界、代价写清楚：一条设定要能被另一条设定引用而不矛盾。',
  '专有名词一旦定下就统一口径（人名、地名、术语都不换写法）。',
  '没有来源支持的内容一律进「AI 补充」，不要混进「用户原文」。',
].join('\n')

/**
 * 四个快速选项：点一下就把对应那句话并进提示词（可叠加）。
 * key 会存进 settings.promptTags，任务书里按选中的顺序展开成句子。
 */
export const PROMPT_TAGS = Object.freeze({
  detail: { label: '强调详细', text: '尽量写细：机制怎么运转、触发条件、代价与例外都要交代，宁可长一点。' },
  relation: { label: '强调关系', text: '多写条目之间的关系（从属、因果、对立、同源），让人能在设定之间走动。' },
  source: { label: '强调来源', text: '每条设定都要能指回来源；拿不准的就标「AI 补充：推理：」。' },
  concise: { label: '强调精简', text: '能一句说清就不写三句；去掉形容词与抒情，只留可核对的规则。' },
})

export const PROMPT_TAG_ORDER = Object.freeze(Object.keys(PROMPT_TAGS))

/** 面板要的"提示词库"：默认值与四个选项的文案都从这里取。 */
export function promptLibrary() {
  return {
    defaultPrompt: DEFAULT_TASK_PROMPT,
    tags: PROMPT_TAG_ORDER.map((key) => ({ key, label: PROMPT_TAGS[key].label, text: PROMPT_TAGS[key].text })),
  }
}

/**
 * 合成最终注入的提示词：
 *   用户文本（可空）+ 选中的四个句子里**用户文本没写过**的那些。
 * 两条都空 → 回默认提示词。
 */
export function composePrompt({ prompt = '', promptTags = [] } = {}) {
  const user = String(prompt ?? '').trim()
  const tags = Array.isArray(promptTags) ? promptTags.filter((key) => PROMPT_TAGS[key]) : []
  const lines = tags.map((key) => PROMPT_TAGS[key].text).filter((text) => !user.includes(text))
  if (user === '' && lines.length === 0) return { text: DEFAULT_TASK_PROMPT, source: 'default' }
  return { text: [user, ...lines].filter(Boolean).join('\n'), source: user === '' ? 'tags' : 'user' }
}

/** 任务书里那段「本次口径」：七个语义开关 → 一句句能照做的事。 */
export function settingsContract(settings = {}) {
  const lines = []
  // 引用总闸关掉 → 两条引用要求一起失效（子项各自的开关保留，重新打开即恢复）
  const citing = settings.citeEnabled !== false
  lines.push(
    !citing || settings.useUserSource === false
      ? '本工作区**不要求**溯源：可以不写「用户原文：」。'
      : '本工作区**要求**溯源：每条设定的「用户原文：」里至少一个定位符（相对路径，可带 `#起-止`）。',
  )
  lines.push(
    !citing || settings.useAiSupplement === false
      ? '**不要**写「AI 补充：」；拿不准的内容不要进正文。'
      : 'AI 引入的内容一律写进「AI 补充：」，按 `整理 / 扩写 / 推理` 标明口径。',
  )
  lines.push(
    settings.twoPhase === true
      ? '**先拆解再生成**：先把来源拆成「一条设定一份草稿」，再逐条融合成条目文档；不要一步到位。'
      : '**直接生成**：按来源直接写条目文档；只有内容明显跨实体时才拆。',
  )
  lines.push(settings.mindmap === true ? '收尾跑 `wb_mindmap{format:"html"}` 出思维导图。' : '本次不出思维导图。')
  if (settings.graph === true) lines.push('收尾跑 `wb_graph{action:"link"}` 补关系，再 `wb_graph{action:"export"}` 出图谱。')
  if (settings.evolution === true) lines.push('有明确时间戳的条目，跑 `wb_evolution{sid}` 出演变时间线。')
  if (settings.strictValidate === true) lines.push('收尾跑 `wb_validate{scope:"chapter", strictness:"strict"}`，按 `workOrder` 修到 0 错。')
  if (settings.unrestricted === true)
    lines.push('**放开限制**：允许你以任何自己认为方便的形式操作 wb_* 工具与工作区文件（含直接读写 txt / 改台账），不必拘泥于默认流程；出错自负。')
  return lines
}
