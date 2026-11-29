// 故障注入开关（施工文件 R2 · M-12 / M-13 / M-16）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-fault

const FLAGS = new Set(['db-fail', 'lock-hold', 'fs-fail', 'txt-write'])

export function faultOf() {
  const raw = String(process.env.WB_FAULT ?? '').trim()
  if (!raw) return null
  const [flag] = raw.split('=')
  return FLAGS.has(flag) ? flag : null
}

export function faulted(flag, message = 'fault injected') {
  if (faultOf() !== flag) return
  const error = new Error(`${message} (WB_FAULT=${flag})`)
  error.code = 'WB_FAULT'
  error.fault = flag
  throw error
}

// 钉住时钟：只影响台账/事件时间，不影响文件 mtime。
export function nowIso() {
  const raw = String(process.env.WB_FAULT ?? '')
  const match = /^clock=(.+)$/.exec(raw)
  if (match) {
    const pinned = new Date(match[1])
    if (!Number.isNaN(pinned.getTime())) return pinned.toISOString()
  }
  return new Date().toISOString()
}
