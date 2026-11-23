// 极简测试记录器：不引第三方断言库，套件只依赖 t 的这组方法。
// 失败不抛异常（除硬错误），全部累加后由 runner 汇总——这样一次运行能看全部问题。
import { isDeepStrictEqual } from 'node:util'

function preview(value, max = 300) {
  let text
  if (typeof value === 'string') text = value
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  text = String(text ?? '')
  return text.length > max ? `${text.slice(0, max)}…(${text.length - max} more chars)` : text
}

export function createRecorder(suiteName = '') {
  const state = { name: suiteName, passed: 0, failed: 0, skipped: 0, notes: [], failures: [] }

  const fail = (label, message) => {
    state.failed += 1
    state.failures.push({ label, message })
  }
  const pass = () => {
    state.passed += 1
  }

  const t = {
    name: suiteName,
    get passed() {
      return state.passed
    },
    get failed() {
      return state.failed
    },
    get skipped() {
      return state.skipped
    },
    get failures() {
      return state.failures
    },
    ok(value, label = '') {
      if (value) pass()
      else fail(label, 'expected truthy, got ' + preview(value))
    },
    notOk(value, label = '') {
      if (!value) pass()
      else fail(label, 'expected falsy, got ' + preview(value))
    },
    eq(actual, expected, label = '') {
      if (isDeepStrictEqual(actual, expected)) pass()
      else fail(label, `expected ${preview(expected)} but got ${preview(actual)}`)
    },
    neq(actual, unexpected, label = '') {
      if (!isDeepStrictEqual(actual, unexpected)) pass()
      else fail(label, `expected value different from ${preview(unexpected)}`)
    },
    match(text, re, label = '') {
      if (re.test(String(text))) pass()
      else fail(label, `${preview(text)} did not match ${re}`)
    },
    includes(haystack, needle, label = '') {
      const ok = typeof haystack === 'string' ? haystack.includes(needle) : Array.isArray(haystack) && haystack.includes(needle)
      if (ok) pass()
      else fail(label, `${preview(haystack)} did not include ${preview(needle)}`)
    },
    throws(fn, matcher, label = '') {
      let thrown = null
      try {
        fn()
      } catch (error) {
        thrown = error
      }
      if (!thrown) {
        fail(label, 'expected a throw, nothing was thrown')
        return
      }
      const ok = matcher === undefined ? true : matcher instanceof RegExp ? matcher.test(thrown.message ?? String(thrown)) : (thrown.code ?? thrown.message) === matcher
      if (ok) pass()
      else fail(label, `threw ${thrown?.code ?? ''} ${thrown?.message ?? thrown}, expected ${matcher}`)
    },
    async rejects(promise, matcher, label = '') {
      let thrown = null
      try {
        await promise
      } catch (error) {
        thrown = error
      }
      if (!thrown) {
        fail(label, 'expected a rejection, promise resolved')
        return
      }
      const ok = matcher === undefined ? true : matcher instanceof RegExp ? matcher.test(thrown.message ?? String(thrown)) : (thrown.code ?? thrown.message) === matcher
      if (ok) pass()
      else fail(label, `rejected with ${thrown?.code ?? ''} ${thrown?.message ?? thrown}, expected ${matcher}`)
    },
    skip(label, reason = '') {
      state.skipped += 1
      state.notes.push(`skip: ${label}${reason ? ' — ' + reason : ''}`)
    },
    note(message) {
      state.notes.push(String(message))
    },
  }

  return { t, state }
}
