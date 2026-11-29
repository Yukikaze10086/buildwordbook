// 面板里到处要用的两个小格式化函数（2026-11-30 合并）。
//
// 为什么单独成文件：`fmtBytes` 在 pipeline 与 panel-settings 各写了一份、`escapeCell`
// 也各一份，且两份行为已经出现细微差异（一处带 `Number.isFinite` 守卫、一处没有）。
// 这类"复制出去再各自长草"的 helper 是纯体积，不产生任何产品价值，收成一处。

/** 字节数 → 人能读的大小；非数字统一给 `—`（表格里不留 `NaN B`）。 */
export function fmtBytes(n) {
  if (!Number.isFinite(Number(n))) return '—'
  const value = Number(n)
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(2)} MB`
}

/** Markdown 表格单元格转义：竖线会把列切断。 */
export function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|')
}
