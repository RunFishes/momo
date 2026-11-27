import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// 打安装包时只带 package.json 的 dependencies。主进程这一侧（main、preload、shared）的代码运行时要从
// node_modules 里找包，所以它们用到的包必须在 dependencies 里；界面用的包已经编进 out/renderer，放 devDependencies。
// 放错的后果：开发时一切正常，装出来的程序一启动就报找不到模块。

const root = join(import.meta.dir, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx|cjs|mjs|js)$/.test(name) ? [full] : []
  })
}

/** 代码里从 node_modules 引的包名（不算 node: 自带的、electron、项目里的别名和相对路径） */
function packagesUsed(dirs: string[]): Set<string> {
  const used = new Set<string>()
  for (const file of dirs.flatMap((d) => files(join(root, d)))) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)) {
      const spec = m[1]
      if (/^(\.|node:|electron$|@shared(\/|$)|@\/)/.test(spec)) continue
      used.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
    }
  }
  return used
}

test('主进程这一侧用到的包都在 dependencies 里（装出来的程序才找得到）', () => {
  const used = packagesUsed(['src/main', 'src/preload', 'src/shared'])
  expect(used.size).toBeGreaterThan(3)
  const missing = [...used].filter((name) => !(name in pkg.dependencies))
  expect(missing).toEqual([])
})

test('dependencies 里没有只给界面用的包（不然安装包白白变大）', () => {
  const used = packagesUsed(['src/main', 'src/preload', 'src/shared'])
  const extra = Object.keys(pkg.dependencies).filter((name) => !used.has(name))
  expect(extra).toEqual([])
})

test('界面用到的包都装了（dependencies 或 devDependencies）', () => {
  const all = { ...pkg.dependencies, ...pkg.devDependencies }
  const missing = [...packagesUsed(['src/renderer'])].filter((name) => !(name in all))
  expect(missing).toEqual([])
})
