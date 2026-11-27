import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chapterAt,
  findRef,
  getRef,
  importRef,
  listRefs,
  profilesOf,
  readProfile,
  readRefChapter,
  refInfo,
  refText,
  searchRef,
  tocLines,
  updateRef,
  writeProfile,
} from '../src/main/refs/store'

const root = mkdtempSync(join(tmpdir(), 'refs-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const para = (s: string, n: number) => Array.from({ length: n }, (_, i) => `${s}${i}。`).join('\n')
const book = [
  '《修车铺》 作者：示范',
  '内容简介：',
  '县城修车铺的学徒沈砚，能从摸过的机器里看到它最后十分钟发生的事。',
  '第一卷 回溯',
  '第一章 千斤顶',
  para('沈砚蹲在车底下拧螺栓，手上全是油', 40),
  '第二章 老魏',
  para('老魏把警帽往桌上一扔，说这事别查了', 40),
  '第二卷 火场',
  '第三章 车牌',
  para('火场里那台举升机还烫手，他还是摸了上去', 40),
].join('\n')

function write(name: string, text: string): string {
  const f = join(root, name)
  writeFileSync(f, text)
  return f
}

test('导入：存进资料库/参考书/<书名>/，认出书名作者、切好章、算好指纹', () => {
  const ref = importRef(root, write('修车铺.txt', book), 1000)
  expect(ref.title).toBe('修车铺')
  expect(ref.author).toBe('示范')
  expect(ref.chapters).toBe(3)
  expect(ref.volumes).toBe(2)
  expect(ref.dir).toBe(join(root, '资料库', '参考书', '修车铺'))
  expect(existsSync(join(ref.dir, '原文.txt'))).toBe(true)
  expect(listRefs(root).map((r) => r.title)).toEqual(['修车铺'])
  expect(refInfo(ref).style).toContain('平均每句')
  expect('fingerprint' in refInfo(ref)).toBe(false)
})

test('同一本再导一次：报错，不重复存', () => {
  expect(() => importRef(root, write('修车铺2.txt', book))).toThrow('已经在资料库里了（《修车铺》）')
  expect(() => importRef(root, write('短.txt', '就几个字。'))).toThrow('字太少')
})

test('读章、目录、找词、定位', () => {
  const ref = listRefs(root)[0]
  expect(readRefChapter(ref, 0)?.title).toBe('正文前')
  expect(readRefChapter(ref, 2)).toMatchObject({ title: '第二章 老魏', volume: '第一卷 回溯' })
  expect(readRefChapter(ref, 2)!.text).toContain('老魏把警帽往桌上一扔')
  expect(readRefChapter(ref, 9)).toBeNull()
  expect(tocLines(ref)).toEqual([
    '0. 正文前（55 字）'.replace('55', String(readRefChapter(ref, 0)!.text.length)),
    '【第一卷 回溯】',
    expect.stringMatching(/^1\. 第一章 千斤顶/),
    expect.stringMatching(/^2\. 第二章 老魏/),
    '【第二卷 火场】',
    expect.stringMatching(/^3\. 第三章 车牌/),
  ])
  const found = searchRef(ref, '举升机', 3)
  expect(found.total).toBe(40)
  expect(found.hits).toHaveLength(3)
  expect(found.hits[0]).toMatchObject({ num: 3, title: '第三章 车牌' })
  const at = refText(ref).indexOf('老魏把警帽')
  expect(chapterAt(ref, at)).toEqual({ num: 2, title: '第二章 老魏' })
})

test('档案：写了记时间，读得回来；改书名作者', () => {
  let ref = listRefs(root)[0]
  expect(profilesOf(ref)).toEqual([])
  ref = writeProfile(ref, '文风', '# 文风\n短句为主')
  expect(readProfile(ref, '文风')).toBe('# 文风\n短句为主\n')
  expect(profilesOf(ref)).toEqual(['文风'])
  expect(getRef(root, ref.id).profiles.文风).toBeGreaterThan(0)
  ref = updateRef(ref, { author: '别人' })
  expect(JSON.parse(readFileSync(join(ref.dir, '书.json'), 'utf8')).author).toBe('别人')
})

test('按 id 前缀、书名、带书名号的书名找', () => {
  const refs = listRefs(root)
  const id = refs[0].id
  expect(findRef(refs, id.slice(0, 8))?.id).toBe(id)
  expect(findRef(refs, '《修车铺》')?.id).toBe(id)
  expect(findRef(refs, '没有这本')).toBeUndefined()
})
