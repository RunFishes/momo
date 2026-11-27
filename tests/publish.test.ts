import { expect, test } from 'bun:test'
import {
  DEFAULT_PLATFORMS,
  bannedWords,
  chapterTitle,
  checkChapter,
  checkNumbers,
  formatForPlatform,
} from '../src/shared/publish'

const fanqie = DEFAULT_PLATFORMS[0]

test('番茄格式：标题单独、正文段首两个全角空格、段间空行', () => {
  expect(chapterTitle(fanqie, 12, '符水')).toBe('第12章 符水')
  expect(formatForPlatform('\n他来了。\n\n\n  她没动。\n', fanqie)).toBe('　　他来了。\n\n　　她没动。')
})

test('检查：QQ 号、半角逗号、禁用词能被找出来，位置对得上', () => {
  const body = '加我qq：12345678领福利,真的。他嘴角勾起一抹弧度。'
  const { issues } = checkChapter(body, fanqie, ['嘴角勾起'])
  const rules = issues.map((i) => i.rule)
  expect(rules).toContain('QQ / 微信 / 群号')
  expect(rules).toContain('中文里的半角标点')
  expect(rules).toContain('禁用词「嘴角勾起」')
  const qq = issues.find((i) => i.rule.startsWith('QQ'))!
  expect(body.slice(qq.from, qq.to)).toBe(qq.text)
})

test('字数上下限：没填就不查', () => {
  expect(checkChapter('短', fanqie, []).issues).toEqual([])
  expect(checkChapter('短', { ...fanqie, minChars: 2000 }, []).issues[0].rule).toContain('低于')
})

test('章号断号、重复', () => {
  expect(checkNumbers([1, 2, 4, 4])).toEqual(['第 2 章和第 4 章之间断号', '第 4 章重复'])
})

test('从作者要求读禁用词', () => {
  const req = '# 作者要求\n\n## 禁用词\n（叙述里不要出现的词）\n- 嘴角勾起\n一抹、不禁\n\n## 底牌\n秘密'
  expect(bannedWords(req)).toEqual(['嘴角勾起', '一抹', '不禁'])
})
