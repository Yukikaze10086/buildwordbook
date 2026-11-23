// 故障注入开关（施工文件 R2 · M-12 / M-13 / M-16）。
//
// 只在测试里用：环境变量 WB_FAULT 打开一个故障点，生产路径默认全部关闭。
// 这一层刻意做得又小又显式——不要让它长成“到处都有的 if”。
//
//   WB_FAULT=db-fail        写库那一步抛错（验证：txt 已更新、回 ok:true+INDEX_STALE、.tmp 不残留）
//   WB_FAULT=lock-hold      抢到写租约后不释放（验证：二次写回 LOCKED，带 pid/at/TTL）
//   WB_FAULT=fs-fail        rename 之前抛错（验证：原文不动、库不动、无半截文件）
//   WB_FAULT=txt-write      txt 写完、库事务之前抛错（验证：崩溃矩阵 ④⑤ 之间）
//   WB_FAULT=clock=<iso>    把“现在”钉在某个时刻（验证：时间戳来源、台账 at）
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

export function isFaultEnabled() {
  return faultOf() !== null
}
