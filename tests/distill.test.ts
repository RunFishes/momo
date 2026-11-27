import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { importRef } from '../src/main/refs/store'
import {
  distillInput,
  distillPart,
  distillSize,
  dropCopied,
  parseNames,
  resolveAnchors,
} from '../src/main/refs/distill'
import { ScriptedModel, say } from './scripted-model'

const root = mkdtempSync(join(tmpdir(), 'distill-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// 四十章的书，每章四十段，段落里带章号，好认是从哪章抽的
const chapter = (n: number) =>
  Array.from({ length: 40 }, (_, i) => `第${n}章的第${i + 1}段，沈砚又去了一趟修车铺。`).join('\n')
const file = join(root, '修车铺.txt')
writeFileSync(
  file,
  [
    '《修车铺》 作者：示范',
    '内容简介：',
    '县城修车铺的学徒沈砚，能从摸过的机器里看到它最后十分钟发生的事。',
    ...Array.from({ length: 40 }, (_, i) => `第${i + 1}章 第${i + 1}个标题\n${chapter(i + 1)}`),
  ].join('\n'),
)
const ref = importRef(root, file)

test('文风的抽样：第一章 + 全书均匀七处，段落编号，带指纹；要写「和 AI 默认写法的差别」', () => {
  const input = distillInput(ref, '文风')
  for (const n of [1, 6, 11, 16, 21, 26, 31, 36]) expect(input.user).toContain(`<第${n}章「第${n}章 第${n}个标题」>`)
  expect(input.user).not.toContain('<第2章')
  expect(input.system).toContain('## 和 AI 默认写法的差别')
  expect(input.system).toContain('别写数字目标')
  expect(input.user).toContain('[1] 第1章的第1段')
  expect(input.user).toContain('<程序数的指纹')
  expect(input.paragraphs[0]).toBe('第1章的第1段，沈砚又去了一趟修车铺。')
  expect(input.system).toContain('## 锚点')
  expect(input.system).toContain('别抄原句')
})

test('结构的抽样：简介、目录、前三章、各章结尾', () => {
  const input = distillInput(ref, '结构')
  expect(input.user).toContain('<简介和正文前>')
  expect(input.user).toContain('40. 第40章 第40个标题')
  for (const n of [1, 2, 3]) expect(input.user).toContain(`<第${n}章「`)
  expect(input.user).toContain('<章末（全书均匀抽')
  expect(input.paragraphs).toEqual([])
  // 原书具体的情节不进档案：不再有「别照搬的」那一节
  expect(input.system).not.toContain('## 别照搬的')
})

test('设定的抽样：前三章 + 全书四处；要列专有名词', () => {
  const input = distillInput(ref, '设定')
  expect(input.user).toContain('<目录（看设定是怎么一层层展开的）>')
  expect(input.system).toContain('## 专有名词')
  expect(distillSize(ref, '设定')).toBeGreaterThan(3000)
  // 每份都远小于全书
  for (const p of ['文风', '结构', '设定'] as const) expect(distillSize(ref, p)).toBeLessThan(ref.chars)
})

test('锚点：段号换成原文；段号不对的丢掉；一处最多四段', () => {
  const paras = ['第一段。', '第二段。', '第三段。', '第四段。', '第五段。', '第六段。']
  const profile = [
    '# 档案',
    '## 招牌手法',
    '- 短句',
    '## 锚点',
    '- [2] 演示：短句起头',
    '- [3-9] 演示：太长',
    '- [99] 演示：不存在',
    '- [1-6]：一大串',
  ].join('\n')
  const out = resolveAnchors(profile, paras)
  expect(out).toContain('## 招牌手法\n- 短句')
  expect(out).toContain('> 第二段。\n\n演示：短句起头')
  expect(out).not.toContain('[99]')
  expect(out).not.toContain('不存在')
  // [3-9]：从第 3 段起最多取四段
  expect(out).toContain('> 第三段。\n> 第四段。\n> 第五段。\n> 第六段。\n\n演示：太长')
  // [1-6]：只取前四段；说明前面多的冒号去掉
  expect(out).toContain('> 第一段。\n> 第二段。\n> 第三段。\n> 第四段。\n\n演示：一大串')
  expect(out).toContain('写手拿不到这一节')
  // 没有一处对得上就整节去掉
  expect(resolveAnchors('# 档案\n## 锚点\n- [99] 不存在', paras)).toBe('# 档案')
})

test('专有名词：按类分行、顿号隔开，去掉类名和标点', () => {
  const profile = [
    '## 能借的思路',
    '- 一条',
    '## 专有名词',
    '人名：沈砚、老魏、林禾',
    '地名：「县城」、修车铺',
    '功法：回溯；举升机',
    '等',
  ].join('\n')
  expect(parseNames(profile)).toEqual(['沈砚', '老魏', '林禾', '县城', '修车铺', '回溯', '举升机'])
  expect(parseNames('## 别的\n- 没有')).toEqual([])
})

test('写一份档案：系统提示 + 抽样发给模型，锚点贴原文', async () => {
  const body = ['# 《修车铺》文风档案', '## 一句话', '- 短句为主'.repeat(30), '## 锚点', '- [1] 演示：开门见山'].join(
    '\n',
  )
  const llm = new ScriptedModel([say(body)])
  const chars: number[] = []
  const r = await distillPart(llm, ref, '文风', { onChars: (n) => chars.push(n) })
  expect(llm.calls[0][0]).toBeInstanceOf(SystemMessage)
  expect(llm.calls[0][1]).toBeInstanceOf(HumanMessage)
  expect(r.text).toContain('> 第1章的第1段，沈砚又去了一趟修车铺。')
  expect(r.names).toBeUndefined()
})

test('设定档案：专有名词收进名单、从档案正文里去掉', async () => {
  const body = [
    '# 《修车铺》设定档案',
    '## 一句话',
    '- 能看见机器最后十分钟的事，用一次忘一件事'.repeat(10),
    '## 专有名词',
    '人名：沈砚、老魏',
    '地名：修车铺',
  ].join('\n')
  const r = await distillPart(new ScriptedModel([say(body)]), ref, '设定')
  expect(r.names).toEqual(['沈砚', '老魏', '修车铺'])
  expect(r.text).not.toContain('## 专有名词')
  expect(r.text).not.toContain('人名：')
})

test('档案照抄了原句的行删掉（锚点那一节是程序贴的原文，不删）', async () => {
  const copied = '第3章的第7段，沈砚又去了一趟修车铺。'
  const body = [
    '# 《修车铺》文风档案',
    '## 一句话',
    '- 短句起头'.repeat(40),
    `- 比如：${copied}`,
    '## 锚点',
    '- [1] 演示：开门见山',
  ].join('\n')
  const r = await distillPart(new ScriptedModel([say(body)]), ref, '文风')
  expect(r.removed).toBe(1)
  expect(r.text).not.toContain(copied)
  expect(r.text).toContain('> 第1章的第1段，沈砚又去了一趟修车铺。')
  expect(dropCopied('# 档案\n- 自己写的一条说明，和原文不沾边。', '原文里什么都没有').removed).toBe(0)
})

test('模型几乎没写东西：报错，不存', async () => {
  await expect(distillPart(new ScriptedModel([say('好的')]), ref, '结构')).rejects.toThrow('没写成档案')
})
