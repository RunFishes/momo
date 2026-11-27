// 生成 docs/架构说明.html。
//
// 模板（docs/arch/template.html）是手写的说明和图；里面的占位符由这里从仓库里现取，保证文档里的代码就是仓库里的代码：
//   <!--code:路径#名字-->       那个函数 / 常量的源码（连上面的注释），高亮；长的折起来
//   <!--code:路径#名字 open-->  同上，默认展开
//   <!--methods-->              方法资料库的卡片目录
//   <!--tests-->                每个测试文件里有几条测试
//   <!--gitlog-->               最近的提交
//   <!--stamp-->                生成时间和最近一次提交
//
// 用法：bun docs/arch/build.ts （package.json 里是 npm run docs:arch）

import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadMethods } from '../../src/main/methods'

const root = join(import.meta.dir, '..', '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 取一个顶层函数 / 常量 / 类：从声明那行到顶格的收尾行，连带紧挨着的注释 */
export function extract(file: string, name: string): { code: string; line: number } {
  const lines = read(file).split('\n')
  const decl = new RegExp(
    `^(export )?(default )?(async )?(function\\*? ${name}\\b|const ${name}\\b|class ${name}\\b|interface ${name}\\b|type ${name}\\b)`,
  )
  const start = lines.findIndex((l) => decl.test(l))
  if (start < 0) throw new Error(`${file} 里找不到 ${name}`)
  let end = start
  // 第一行以括号、反引号或逗号结尾：取到顶格的收尾行；以 = / => 结尾：取后面缩进的几行；别的就是单行
  const toClose = () => {
    while (end + 1 < lines.length && !/^[}\])`]/.test(lines[end])) end++
  }
  if (/[{[(`,]\s*$/.test(lines[start])) {
    toClose()
    // 参数折成了好几行（Prettier 排的）：停在「): Promise<X> {」「}: Setup) {」上，下面才是函数体，接着取到顶格的收尾行
    while (end > start && end + 1 < lines.length && /[{[(]\s*$/.test(lines[end])) {
      end++
      toClose()
    }
  } else if (/=>?\s*$/.test(lines[start])) while (end + 1 < lines.length && /^\s+\S/.test(lines[end + 1])) end++
  let top = start
  while (top > 0 && /^\s*(\/\/|\/\*\*|\*)/.test(lines[top - 1])) top--
  return { code: lines.slice(top, end + 1).join('\n'), line: top + 1 }
}

const KEYWORDS =
  'const|let|var|function|return|if|else|for|of|in|await|async|export|import|from|new|type|interface|throw|try|catch|finally|while|break|continue|true|false|null|undefined|typeof|as|default|class|extends|void|switch|case'
const TOKEN = new RegExp(
  [
    String.raw`(\/\/[^\n]*|\/\*[\s\S]*?\*\/)`, // 注释
    String.raw`('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|` + '`(?:\\\\.|[^`\\\\])*`)', // 字符串
    String.raw`\b(${KEYWORDS})\b`, // 关键字
    String.raw`\b(\d+(?:\.\d+)?)\b`, // 数字
  ].join('|'),
  'g',
)

/** 很小的 TS 高亮：注释、字符串、关键字、数字 */
export function highlight(code: string): string {
  let out = ''
  let pos = 0
  for (const m of code.matchAll(TOKEN)) {
    out += esc(code.slice(pos, m.index))
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : 'n'
    out += `<span class="${cls}">${esc(m[0])}</span>`
    pos = m.index! + m[0].length
  }
  return out + esc(code.slice(pos))
}

function codeBlock(file: string, name: string, open: boolean): string {
  const { code, line } = extract(file, name)
  const n = code.split('\n').length
  const head = `<span class="file">${esc(file)}</span><b>${esc(name)}</b><span class="where">第 ${line} 行 · ${n} 行</span>`
  const body = `<pre><code>${highlight(code)}</code></pre>`
  if (open || n <= 30) return `<figure class="code"><figcaption>${head}</figcaption>${body}</figure>`
  return `<details class="code"><summary>${head}<span class="more">展开源码</span></summary>${body}</details>`
}

function methodsTable(): string {
  const rows = loadMethods()
    .map(
      (c) =>
        `<tr><td><code>${esc(c.id)}</code></td><td>${esc(c.name)}</td><td>${esc(c.usedIn.join('、'))}</td><td>${esc(c.when)}</td></tr>`,
    )
    .join('\n')
  return `<table class="grid"><thead><tr><th>id</th><th>方法卡</th><th>用在</th><th>什么时候用</th></tr></thead><tbody>\n${rows}\n</tbody></table>`
}

function testsTable(): string {
  const files = readdirSync(join(root, 'tests'))
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
  let total = 0
  const rows = files.map((f) => {
    const text = read(`tests/${f}`)
    const names = [...text.matchAll(/^\s*test\('([^']+)'/gm)].map((m) => m[1])
    total += names.length
    return `<tr><td><code>tests/${f}</code></td><td>${names.length}</td><td>${names.map(esc).join('<br>')}</td></tr>`
  })
  return `<p class="note">共 ${total} 条单测（<code>npm test</code>，bun）。</p><table class="grid"><thead><tr><th>文件</th><th>条数</th><th>测什么</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`
}

function git(args: string[]): string {
  const r = Bun.spawnSync(['git', ...args], { cwd: root })
  return r.stdout.toString().trim()
}

function gitLog(): string {
  const lines = git(['log', '--pretty=format:%h%x09%ad%x09%s', '--date=format:%m-%d %H:%M', '-30']).split('\n')
  const rows = lines.map((l) => {
    const [h, d, ...s] = l.split('\t')
    return `<tr><td><code>${esc(h)}</code></td><td>${esc(d)}</td><td>${esc(s.join('\t'))}</td></tr>`
  })
  return `<table class="grid"><thead><tr><th>提交</th><th>时间</th><th>说明</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`
}

const now = new Date()
const pad = (n: number) => String(n).padStart(2, '0')
const stamp = `生成于 ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} · 最近提交 ${esc(git(['log', '-1', '--pretty=format:%h %s']))}`

const html = read('docs/arch/template.html')
  .replace(/<!--code:([^#\s]+)#(\w+)( open)?-->/g, (_, file: string, name: string, open?: string) =>
    codeBlock(file, name, !!open),
  )
  .replace('<!--methods-->', methodsTable)
  .replace('<!--tests-->', testsTable)
  .replace('<!--gitlog-->', gitLog)
  .replace('<!--stamp-->', stamp)

writeFileSync(join(root, 'docs', '架构说明.html'), html)
console.log(`docs/架构说明.html 写好了（${(html.length / 1024).toFixed(0)} KB）`)
