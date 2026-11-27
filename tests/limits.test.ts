import { expect, test } from 'bun:test'
import {
  DEFAULT_LIMITS,
  checkLimits,
  checkProposalLimits,
  limitsPrompt,
  resolveBookLimits,
  resolveLimits,
} from '../src/shared/limits'

const front = '---\nchapter: 1\n---\n'

test('章纲：总字数和单行字数都卡', () => {
  const ok = `${front}## 这章推到哪\n- 祝余进工地\n## 停在哪\n- 肉自己长平了口子`
  expect(checkLimits('大纲/章纲/0001.md', ok, DEFAULT_LIMITS)).toEqual([])
  const longLine = `${front}- ${'很'.repeat(60)}`
  expect(checkLimits('大纲/章纲/0001.md', longLine, DEFAULT_LIMITS)[0]).toContain('行超过 50 字')
  const tooLong = `${front}${'- 一件事一件事一件事\n'.repeat(60)}`
  expect(checkLimits('大纲/章纲/0001.md', tooLong, DEFAULT_LIMITS)[0]).toContain('超过上限 500')
})

test('总纲：只卡字数，不查内容', () => {
  expect(checkLimits('大纲/总纲.md', '总'.repeat(3100), DEFAULT_LIMITS)[0]).toContain('总纲 3100 字')
  // 「不能」是情节还是禁令，程序分不清，所以内容一律不查
  expect(checkLimits('大纲/总纲.md', '主角天生不能修炼，不许进宗门。', DEFAULT_LIMITS)).toEqual([])
})

test('提示词：总纲不写禁令，红线归作者要求', () => {
  const p = limitsPrompt(DEFAULT_LIMITS)
  expect(p).toContain('总纲（大纲/总纲.md）：不超过 3000 字')
  expect(p).toContain('不要往总纲里写「不能写什么、不许碰什么」这类禁令')
})

test('提示词：章纲五栏，钩子换成可空的「读者这时最想知道什么」；大纲会随书调整', () => {
  const p = limitsPrompt(DEFAULT_LIMITS)
  expect(p).toContain('「这章推到哪」「发生什么」「停在哪」「读者这时最想知道什么（可空）」「伏笔」')
  expect(p).not.toContain('「钩子」')
  expect(p).toContain('人物、物品写全名')
  expect(p).toContain('卷末高潮（落在主线上）')
  expect(p).toContain('总纲会随书调整')
  // 字数上限没动
  expect(p).toContain('不超过 1500 字')
  expect(p).toContain('不超过 500 字')
  expect(p).toContain('一行不超过 50 字')
})

test('卷纲和正文', () => {
  expect(checkLimits('大纲/卷纲/第01卷.md', '卷'.repeat(1600), DEFAULT_LIMITS)[0]).toContain('卷纲 1600 字')
  expect(checkLimits('正文/第01卷/0001-a.md', `${front}${'字'.repeat(3600)}`, DEFAULT_LIMITS)[0]).toContain(
    '超过单章上限 3500',
  )
})

test('书里的设置盖默认值，单章字数跟 chapterWords 走', () => {
  const l = resolveLimits({ chapterOutline: { maxChars: 800 } })
  expect(l.chapterOutline).toEqual({ maxChars: 800, maxLineChars: 50 })
  expect(checkLimits('大纲/章纲/0001.md', `${front}${'- 一件事一件事一件事\n'.repeat(60)}`, l)).toEqual([])
  expect(resolveBookLimits({ chapterWords: { max: 5000 } }).chapter).toEqual({ minChars: 2500, maxChars: 5000 })
})

test('AI 提议：作者原本写超的、AI 没让它更长，不拦；新建超了或越改越长才拦', () => {
  const long = `${front}${'- 一件事一件事一件事\n'.repeat(60)}`
  const shorter = long.replace('一件事一件事一件事\n', '一件事\n')
  expect(checkProposalLimits('大纲/章纲/0001.md', long, shorter, DEFAULT_LIMITS)).toEqual([])
  expect(checkProposalLimits('大纲/章纲/0001.md', null, long, DEFAULT_LIMITS)[0]).toContain('超过上限 500')
  expect(checkProposalLimits('大纲/章纲/0001.md', shorter, long, DEFAULT_LIMITS)[0]).toContain('超过上限 500')
})
