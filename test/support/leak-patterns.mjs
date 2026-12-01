// 打包泄漏守卫的**唯一定义**（2026-12-01）。
//
// 为什么单独成一个文件：这条判定以前内联在 r3-packaging 里，写错了没人发现 ——
// 它在 Windows 上曾经要求**两个**反斜杠（正则字面量里写成四个，等于只匹配两个），
// 于是「盘符 + Users + 用户名」这种形态永不命中，而 r3 一直是绿的。
// 现在 r3 从这里取，并补了一条「守卫自身必须命中」的元测试（见 r3-packaging）。
//
// 判定分两路，互补：
//   ① 静态：Windows 用户目录、macOS 家目录、Linux 家目录三种形态（不依赖本机，换台机器也能跑）；
//   ② 动态：把**本次运行的仓库根**（及其上两级）当字面量比对，并同时比对它的转义形态 ——
//      源码里写成 \\D:\\\\deepseek… 这种，文本层面永远抓不到，只能靠真值比对。
//      「把真值当判据」同时避免了把用户名/盘符写死进测试自身。

/** 家目录形态的绝对路径（单反斜杠，即文本/文档里的真实写法）。三选一：Windows / macOS / Linux。 */
export const HOME_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\\s"'`]+)|\/Users\/[^/\s"']+|\/home\/[^/\s"']+/

/** Windows 家目录路径被当成**字面量**写进源码时的转义形态（每个分隔符是两个反斜杠）。 */
export const ESCAPED_HOME_PATH_RE = /[A-Za-z]:\\\\Users\\\\/

/**
 * 一段文本里有没有本机路径泄漏。
 *
 * @param {string} text 待检文本
 * @param {{roots?: string[]}} [options] 本次运行的真实根目录（原文与转义形态都会比对）
 * @returns {{kind: string, value: string}[]} 命中项；空数组 = 干净
 */
export function leaksIn(text, { roots = [] } = {}) {
  const found = []
  const body = String(text ?? '')

  const home = HOME_PATH_RE.exec(body)
  if (home) found.push({ kind: 'home-path', value: home[0].slice(0, 80) })

  const escapedHome = ESCAPED_HOME_PATH_RE.exec(body)
  if (escapedHome) found.push({ kind: 'escaped-home-path', value: escapedHome[0].slice(0, 80) })

  for (const root of roots) {
    if (!root) continue
    const plain = String(root)
    const escaped = plain.replace(/\\/g, '\\\\')
    if (body.includes(plain)) found.push({ kind: 'repo-root', value: plain })
    else if (escaped !== plain && body.includes(escaped)) found.push({ kind: 'escaped-repo-root', value: escaped })
  }

  return found
}
