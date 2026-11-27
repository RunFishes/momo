import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanErrorMessage, errText } from '../src/main/llm/errors'

// LangChain / LangGraph 缀在报错后面的那段「Troubleshooting URL: …」不该让作者看到

test('去掉 LangChain 缀的那段，服务商回的那句留着', () => {
  const raw =
    '401 Incorrect API key provided\n\nTroubleshooting URL: https://docs.langchain.com/oss/javascript/langchain/errors/MODEL_AUTHENTICATION/\n'
  expect(cleanErrorMessage(raw)).toBe('401 Incorrect API key provided')
})

test('老地址、LangGraph 的也认', () => {
  expect(
    cleanErrorMessage(
      '404 no such model\n\nTroubleshooting URL: https://js.langchain.com/docs/troubleshooting/errors/MODEL_NOT_FOUND/',
    ),
  ).toBe('404 no such model')
  expect(
    cleanErrorMessage(
      'Recursion limit of 25 reached.\n\nTroubleshooting URL: https://langchain-ai.github.io/langgraphjs/troubleshooting/errors/GRAPH_RECURSION_LIMIT/',
    ),
  ).toBe('Recursion limit of 25 reached.')
})

test('没有那段的原样不动；后面还有话的不丢', () => {
  expect(cleanErrorMessage('fetch failed')).toBe('fetch failed')
  expect(cleanErrorMessage('第一句\n\nTroubleshooting URL: https://example.test/x/\n第二句')).toBe('第一句\n第二句')
})

test('errText：Error 取 message，别的转成字', () => {
  expect(errText(new Error('429 too many\n\nTroubleshooting URL: https://docs.langchain.com/x/'))).toBe('429 too many')
  expect(errText('就是一句话')).toBe('就是一句话')
})

// 主进程里把 catch 到的东西变成字，都走 errText：直接读 .message 的话那段又会漏出来。
// （只有先判过 instanceof EditError 的才直接读：那是我们自己写的中文报错）
test('主进程里没有绕过 errText 直接读报错的', () => {
  const root = join(import.meta.dir, '..', 'src', 'main')
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
  const bad: string[] = []
  for (const f of files) {
    if (f.endsWith(join('llm', 'errors.ts'))) continue
    readFileSync(join(root, f), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/\((e|err|error) as Error\)\.message|instanceof Error \? \w+\.message/.test(line)) bad.push(`${f}:${i + 1}`)
      })
  }
  expect(bad).toEqual([])
})
