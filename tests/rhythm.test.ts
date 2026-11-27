import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SystemMessage } from '@langchain/core/messages'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import {
  smoothAccepts,
  smoothDraft,
  smoothRejects,
  smoothReport,
  writeChapter,
  type DelegateEnv,
} from '../src/main/agent/delegate'
import { choppiness, choppySpots, isNegatedBeat } from '../src/main/agent/rhythm'
import { writerSystem } from '../src/main/agent/roles'
import { describeLog } from '../src/shared/runlog'
import { ScriptedModel, say } from './scripted-model'

// 碎句：写手爱把叙述切成一串小短句、段尾落一句「她没碰。」。提示词里说了也拦不住，
// 所以交稿前程序数一遍，数出来的那几段让写手并；并出来注水的、动了台词的、还是碎的不换

const CHOPPY = [
  '苏念从顾氏大楼出来的时候街上已经没什么人了，她在路边站了一会儿才想起来该往哪走。',
  '下楼，出医院大门。车还停在原处。',
  '“这些是我要守的？”她问。',
  '“你要守的。”顾承渊说。',
  '“那你的呢？”',
  '她看着那张卡。卡面反着一点光。她没碰。',
].join('\n\n')

test('数碎句：连着三句小短句算一处；引号里的话和「她问。」不算；对话把一串断开', () => {
  const r = choppiness(CHOPPY)
  expect(r.runs.map((x) => x.sentences)).toEqual([['她看着那张卡。', '卡面反着一点光。', '她没碰。']])
  expect(r.runs[0]).toMatchObject({ from: 5, to: 5 })
  // 「下楼，出医院大门。车还停在原处。」只有两句，后面是对话，不算一处
  expect(r.beats).toEqual([{ para: 5, sentence: '她没碰。' }])
  // 第一段的长句、对话后面的「她问。」「顾承渊说。」都不是短句
  expect(r.short).toBe(5)
  expect(r.sentences).toBe(6)
})

test('段尾的否定小短句认得出来；接个逗号挂在别人句子后面的也算；同一个人顺下来的、词里带不没的不算', () => {
  for (const s of [
    '她没碰。',
    '他没动。',
    '顾承渊没回头。',
    '没人说话。',
    '他就在那，不动。',
    '她也没有删。',
    // 句号换成逗号，落点还是那句「没做什么」
    '卡面反着一点光，她没碰。',
    '他看了看顾承渊，又看了看旁边的光头，光头没敢动。',
  ])
    expect(isNegatedBeat(s)).toBe(true)
  for (const s of [
    '他来不及了。',
    '两个人差不多高。',
    '高齐不一样。',
    '她不知道。',
    '她把卡收进了包里。',
    '车没追上来，她才敢回头看一眼。',
    // 同一个人顺着做下来的，是正常的句子
    '苏念站在门口，手里攥着个布包，没坐。',
    '她想说谢谢，嘴唇动了一下，没有出声。',
    '那个号码还在，她没打过，也没删。',
    // 说东西的
    '钥匙很新，上面没有挂件。',
  ])
    expect(isNegatedBeat(s)).toBe(false)
})

test('要并的地方：碎句串都算；否定收尾两处以内不管，超过了每处都算；挨着的合成一处', () => {
  // 没有碎句串，否定收尾只有两处：不用并
  const two = [
    '她把卡推回桌子中间，手指在桌沿上停了一下。她没碰。',
    '“走吧。”',
    '车开出去很远，他也没有回头看那栋楼。顾承渊没动。',
  ]
  expect(choppySpots(two.join('\n\n'))).toEqual([])
  // 第三处一来，三处都算
  const three = [...two, '“到了。”', '电梯门开了又关上，楼道里的灯一直亮着。苏念没说话。']
  expect(choppySpots(three.join('\n\n')).map((s) => [s.from, s.to])).toEqual([
    [0, 0],
    [2, 2],
    [4, 4],
  ])
  // 只有一句的段没东西可并，往前带一段；和前面那处挨着就合成一处
  const alone = ['合同签了。一年。她不再问为什么。', '她没坐。']
  expect(choppySpots(alone.join('\n\n'))).toEqual([{ from: 0, to: 1, why: '连着 4 句小短句' }])
  expect(choppySpots('他在门口站了很久，雨把肩膀全打湿了，才抬手敲了三下门。')).toEqual([])
})

test('并出来的换不换：台词动了、注水了、删多了、还是碎的、只换了标点的、加宾语凑长的都不换', () => {
  const before = '她看着那张卡。卡面反着一点光。她没碰。'
  expect(smoothAccepts(before, '她没碰那张卡，只看着卡面上反的那一点光。')).toBe(true)
  expect(smoothAccepts(before, '她看着那张卡，卡面反着一点光。')).toBe(true)
  // 注水：并句子不是加描写
  expect(
    smoothAccepts(
      before,
      '她看着那张卡，卡面在顶灯底下反着一点冷白的光，像一小块结了冰的湖面，她的手指蜷了蜷，到底没有伸过去碰它一下。',
    ),
  ).toBe(false)
  expect(smoothAccepts(before, '她没碰卡。')).toBe(false)
  // 换了一句别的短句顶上，还是三连
  expect(smoothAccepts(before, '她看着那张卡。卡面有点反光。她没伸手。')).toBe(false)
  // 只把句号换成逗号
  expect(smoothAccepts(before, '她看着那张卡，卡面反着一点光，她没碰。')).toBe(false)
  expect(smoothAccepts('合同签了。一年。她不再问为什么。', '合同签了，一年，她不再问为什么。')).toBe(false)
  expect(smoothAccepts('合同签了。一年。她不再问为什么。', '合同签了一年，她不再问为什么。')).toBe(true)
  expect(
    smoothAccepts(
      '“这些是我要守的？”她问。她没碰。他没动。门关了。',
      '“这些都归我守？”她问，没碰卡，他也没动，门关了。',
    ),
  ).toBe(false)
  expect(smoothAccepts(before, '')).toBe(false)
  // 把小短句挪到台词后面、接到别人的句子后面、加个宾语凑长，都不算改
  expect(smoothAccepts('“我只还债，不用你的钱。”\n\n顾承渊没动。', '“我只还债，不用你的钱。”顾承渊没动。')).toBe(false)
  expect(smoothAccepts('车门在她身后关上。\n\n车没追上来。', '车门在她身后关上，车没追上来。')).toBe(false)
  expect(smoothAccepts('“给你的。”\n\n顾承渊没接。', '“给你的。”\n\n顾承渊没接那份文件。')).toBe(false)
  // 同一个人顺下来的可以接；删了也可以
  expect(smoothAccepts('苏念站在门口，手里攥着个布包。\n\n她没坐。', '苏念站在门口，手里攥着个布包，没坐。')).toBe(true)
  expect(smoothAccepts('“你今晚还有地方去吗？”他问。\n\n苏念没说话。', '“你今晚还有地方去吗？”他问。')).toBe(true)
})

test('并碎句：只换程序数出来的那几段，别的一个字不动；没过的那一处留原样', async () => {
  const text = `${CHOPPY}\n\n“签吧。”\n\n合同签了。一年。她不再问为什么。`
  const llm = new ScriptedModel([
    say(
      [
        '【1】（连着 3 句小短句）',
        '她看着那张卡，卡面反着一点光，手一直没伸过去。',
        '【2】',
        '合同签了，一年，她在落款处写下名字的时候窗外正好有一辆洒水车开过去，水雾在路灯底下散成一片，她看了很久才把笔帽扣上。',
      ].join('\n'),
    ),
  ])
  const r = await smoothDraft({ llm }, new SystemMessage('你是网络小说《测试书》的写手。'), text)
  expect(r).toMatchObject({ spots: 2, merged: 1 })
  const ask = String(llm.calls[0][1].content)
  expect(ask).toContain('【1】（连着 3 句小短句）\n她看着那张卡。卡面反着一点光。她没碰。')
  expect(ask).toContain('【2】（连着 3 句小短句）\n合同签了。一年。她不再问为什么。')
  expect(ask).toContain('不加新的细节、比喻、心理和解释')
  expect(ask).toContain('只把句号换成逗号不算改')
  expect(ask).toContain('全章最多留 2 处')
  // 没点名的段不发给写手
  expect(ask).not.toContain('车还停在原处')
  const paras = r.text.split('\n\n')
  expect(paras.slice(0, 5)).toEqual(CHOPPY.split('\n\n').slice(0, 5))
  expect(paras[5]).toBe('她看着那张卡，卡面反着一点光，手一直没伸过去。')
  // 第 2 处注水了：留原样
  expect(paras[7]).toBe('合同签了。一年。她不再问为什么。')
  expect(paras.length).toBe(8)
})

test('写手回的对不上编号、或者什么都没回：稿子原样', async () => {
  const llm = new ScriptedModel([say('好的，我改一下：她看着那张卡，没碰。')])
  const r = await smoothDraft({ llm }, new SystemMessage('写手'), CHOPPY)
  expect(r).toMatchObject({ spots: 1, merged: 0, text: CHOPPY })
  // 不碎的稿子不调模型
  const quiet = new ScriptedModel([])
  const ok = await smoothDraft(
    { llm: quiet },
    new SystemMessage('写手'),
    '他在门口站了很久，雨把肩膀全打湿了，才抬手敲了三下门。',
  )
  expect(ok).toMatchObject({ spots: 0, merged: 0 })
  expect(quiet.calls.length).toBe(0)
})

test('没换成的每一处都说得出为什么：没回、原样交回、只换逗号、写长了、段尾还是那句', async () => {
  const before = '她看着那张卡。卡面反着一点光。她没碰。'
  expect(smoothRejects(before, before)).toBe('写手原样交回来，没改')
  expect(smoothRejects(before, '她看着那张卡，卡面反着一点光，她没碰。')).toBe('只是把句号换成逗号，还是一句一顿')
  expect(smoothRejects(before, '她看着那张卡面上反着的一点光。她没碰。')).toBe('段尾还是拿「她没碰。」收')
  expect(smoothRejects(before, '她看着那张卡面上反着的一点光，没碰。')).toBeUndefined()
  expect(smoothRejects('他把烟掐了。烟灰缸是满的。他没说话。', '他把烟掐了。')).toMatch(
    /^改完删掉太多（\d+ 字只剩 \d+ 字）$/,
  )

  const text = `${CHOPPY}\n\n“签吧。”\n\n合同签了。一年。她不再问为什么。\n\n“走。”\n\n门开了。灯没亮。屋里很冷。`
  const llm = new ScriptedModel([
    say(
      [
        '【1】',
        '她看着那张卡。卡面反着一点光。她没碰。',
        '【2】',
        '合同签了，一年，她在落款处写下名字的时候窗外正好有一辆洒水车开过去，水雾在路灯底下散成一片，她看了很久才把笔帽扣上。',
      ].join('\n'),
    ),
  ])
  const r = await smoothDraft({ llm }, new SystemMessage('写手'), text)
  expect(r).toMatchObject({ spots: 3, merged: 0, skipped: 0, text })
  expect(r.left.map((x) => x.reason)).toEqual([
    '写手原样交回来，没改',
    expect.stringMatching(/^改完长了太多（\d+ 字写成 \d+ 字）$/),
    '写手没回这一处',
  ])
  // 原样交回、没回的不带「写手改成了什么」
  expect(r.left[0].tried).toBeUndefined()
  expect(r.left[1].tried).toStartWith('合同签了，一年，她在落款处')
  expect(r.left[2]).toMatchObject({ text: '门开了。灯没亮。屋里很冷。', why: '连着 3 句小短句' })
  const note = smoothReport(4, r)
  expect(note).toStartWith(
    '第 4 章写手交的稿子里有 3 处句子太碎，发回去让它并，换了 0 处，有 3 处没改成（稿子里留的是原样）：',
  )
  expect(note).toContain('- 「她看着那张卡。卡面反着一点光。她没碰。」写手原样交回来，没改')
  expect(note).toMatch(/- 「合同签了。一年。她不再问为什么。」写手改成「合同签了，一年，.*」，没换：改完长了太多/)
  expect(note).toContain('- 「门开了。灯没亮。屋里很冷。」写手没回这一处')
  // 都换了就不贴
  expect(smoothReport(4, { spots: 2, merged: 2, left: [], skipped: 0 })).toBe('')
  expect(smoothReport(4, { spots: 12, merged: 12, left: [], skipped: 3 })).toBe(
    '第 4 章写手交的稿子里有 15 处句子太碎，发回去让它并，换了 12 处。\n另有 3 处这回没发给写手（一回最多发 12 处）。',
  )
})

let book: Book
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'rhythm-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。\n')
  writeFileSync(
    join(book.dir, c.createOutline(book, 1)),
    '---\nchapter: 1\ntitle: 雨夜\n---\n## 这章推到哪\n- 苏念拿到那张卡\n',
  )
})
const envOf = (llm: ScriptedModel, lines: Record<string, unknown>[] = []): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  onCard: () => undefined,
  log: {
    write: (type: string, data: Record<string, unknown>) => void lines.push({ ev: type, ...data }),
    detail: () => {},
  } as never,
})

test('写手交稿：碎的先并再交，提议里是并过的稿子，理由和回执里说一声；不碎的不多调一回模型', async () => {
  const llm = new ScriptedModel([say(CHOPPY), say('【1】\n她看着那张卡，卡面反着一点光，手一直没伸过去。')])
  const lines: Record<string, unknown>[] = []
  const r = await writeChapter(envOf(llm, lines), 1)
  expect(llm.calls.length).toBe(2)
  // 并句子的那一回用的还是写手的系统提示
  expect(String(llm.calls[1][0].content)).toStartWith('你是网络小说《测试书》的写手')
  expect(r.draft?.text).toContain('她看着那张卡，卡面反着一点光，手一直没伸过去。')
  expect(r.draft?.text).not.toContain('她没碰。')
  expect(r.receipt).toContain('稿子里有 1 处句子太碎，已经让写手并过了。')
  const smooth = lines.find((l) => l.ev === 'writer.smooth')!
  expect(smooth).toMatchObject({ chapter: 1, spots: 1, merged: 1 })
  expect(describeLog({ at: 1, ms: 1, req: 'r', ...smooth } as never).text).toContain('1 处句子太碎，并了 1 处')

  const calm = new ScriptedModel([say('苏念在巷口站了很久，雨把肩膀全打湿了，才把那张卡从信封里抽出来。')])
  const r2 = await writeChapter(envOf(calm), 1)
  expect(calm.calls.length).toBe(1)
  expect(r2.receipt).not.toContain('太碎')
})

test('写手交稿：有没换成的，会话里贴给作者看哪一处、为什么；理由、回执、日志里也有', async () => {
  const draft = `${CHOPPY}\n\n“签吧。”\n\n合同签了。一年。她不再问为什么。`
  const llm = new ScriptedModel([
    say(draft),
    say('【1】\n她看着那张卡，卡面反着一点光，手一直没伸过去。\n【2】\n合同签了，一年，她不再问为什么。'),
  ])
  const lines: Record<string, unknown>[] = []
  const posted: string[] = []
  const r = await writeChapter({ ...envOf(llm, lines), onReport: (md) => void posted.push(md) }, 1)
  expect(posted).toEqual([
    [
      '第 1 章写手交的稿子里有 2 处句子太碎，发回去让它并，换了 1 处，有 1 处没改成（稿子里留的是原样）：',
      '- 「合同签了。一年。她不再问为什么。」写手改成「合同签了，一年，她不再问为什么。」，没换：只是把句号换成逗号，还是一句一顿',
    ].join('\n'),
  ])
  expect(r.draft?.text).toContain('合同签了。一年。她不再问为什么。')
  expect(r.receipt).toContain('稿子里有 1 处句子太碎，已经让写手并过了。')
  expect(r.receipt).toContain('还有 1 处太碎的没改成，稿子里留的是原样；哪几处、为什么已经贴给作者看了，不用再复述。')
  const smooth = lines.find((l) => l.ev === 'writer.smooth')!
  expect(smooth).toMatchObject({
    spots: 2,
    merged: 1,
    skipped: 0,
    left: [{ reason: '只是把句号换成逗号，还是一句一顿' }],
  })
  expect(describeLog({ at: 1, ms: 1, req: 'r', ...smooth } as never).text).toContain(
    '没换：「合同签了。一年。她不再问为什么。」→「合同签了，一年，她不再问为什么。」只是把句号换成逗号，还是一句一顿',
  )

  // 都换成了：会话里不贴东西
  const ok = new ScriptedModel([say(CHOPPY), say('【1】\n她看着那张卡，卡面反着一点光，手一直没伸过去。')])
  const quiet: string[] = []
  await writeChapter({ ...envOf(ok), onReport: (md) => void quiet.push(md) }, 1)
  expect(quiet).toEqual([])
})

test('写手的系统提示里带句子长短的规矩，碎和满两头都说；作者要求空着的书也带', () => {
  const sys = writerSystem(book)
  expect(sys).toContain('别一个动作一个句号')
  expect(sys).toContain('别拿「她没碰。」「他没动。」「没人说话。」这种「没做什么」的小短句收段')
  expect(sys).toContain('也别反过来写满')
  writeFileSync(join(book.dir, '作者要求.md'), '# 作者要求\n')
  expect(writerSystem(book)).toContain('句子的长短')
  // 新书默认的作者要求不再写「短句为主」
  expect(c.DEFAULT_REQUIREMENTS).not.toContain('短句为主')
  expect(c.DEFAULT_REQUIREMENTS).toContain('也不反过来堆描写')
})
