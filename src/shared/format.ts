// 一键排版：网文正文的常见格式问题。只出结果，由调用方做成提议给作者审，不直接改正文。

const HAN = '[\\u3400-\\u9fff]'
const nearHan = (s: string) => new RegExp(s.replace(/HAN/g, HAN), 'g')

export interface FormatRule {
  name: string
  apply(text: string): string
}

export const FORMAT_RULES: FormatRule[] = [
  {
    name: '中文里的半角标点换成全角',
    apply: (t) =>
      t
        .replace(nearHan('(HAN),'), '$1，')
        .replace(nearHan(',(HAN)'), '，$1')
        .replace(nearHan('(HAN)\\.(?!\\.)'), '$1。')
        .replace(nearHan('(HAN)\\?'), '$1？')
        .replace(nearHan('(HAN)!'), '$1！')
        // 紧跟在全角问号叹号后面的半角 ! ?（「真的?!!!」）也换掉
        .replace(/(?<=[？！])[!?]+/g, (m) => m.replace(/!/g, '！').replace(/\?/g, '？'))
        .replace(nearHan('(HAN):'), '$1：')
        .replace(nearHan('(HAN);'), '$1；')
        .replace(nearHan('\\((HAN[^()\\n]*)\\)'), '（$1）'),
  },
  {
    name: '省略号、破折号',
    apply: (t) =>
      t
        .replace(/\.{3,}|。{3,}|…(?!…)/g, '……')
        .replace(/……(……)+/g, '……')
        .replace(/(?<!—)—(?!—)|--+/g, '——'),
  },
  {
    name: '英文双引号换成中文引号（成对）',
    apply: (t) => {
      let open = true
      return t.replace(/"/g, () => {
        const q = open ? '“' : '”'
        open = !open
        return q
      })
    },
  },
  {
    name: '去掉段首段尾空格（缩进由编辑器和导出负责）',
    apply: (t) => t.replace(/^[ \t　]+|[ \t　]+$/gm, ''),
  },
  {
    name: '段落之间统一空一行',
    apply: (t) => t.replace(/\n{3,}/g, '\n\n').replace(/([^\n])\n(?=[^\n])/g, '$1\n\n'),
  },
  {
    name: '重复标点（，，。。！！！）收成一个',
    apply: (t) => t.replace(/([，。、；：])\1+/g, '$1').replace(/([！？])\1{2,}/g, '$1$1'),
  },
]

export function formatBody(text: string): string {
  return FORMAT_RULES.reduce((t, r) => r.apply(t), text)
}
