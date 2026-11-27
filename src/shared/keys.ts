// 快捷键：怎么认（按下的是不是这一组），怎么写给人看。
//
// 一组键写成 'mod+shift+j'：mod 在 Mac 上是 ⌘，别的系统是 Ctrl；另外认 shift、alt。
// 写给人看：Mac 用符号连写（⌘⇧J），别的系统写全、用 + 连（Ctrl+Shift+J）。

/** 按下的键，只取用得到的几项（KeyboardEvent 就长这样） */
export interface KeyPress {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

// 标点键按键位认：Mac 上按着 ⌥ 打 ] 出来的是「‘」，按字符对不上
const CODES: Record<string, string> = {
  '[': 'bracketleft',
  ']': 'bracketright',
  '\\': 'backslash',
  '.': 'period',
  ',': 'comma',
  '/': 'slash',
  '-': 'minus',
  '=': 'equal',
}

/** 按下的是不是这一组键。修饰键要正好：多按一个少按一个都不算 */
export function matchesCombo(e: KeyPress, combo: string, mac: boolean): boolean {
  const parts = combo.toLowerCase().split('+')
  const key = parts.pop()!
  const want = { mod: parts.includes('mod'), shift: parts.includes('shift'), alt: parts.includes('alt') }
  const mod = mac ? e.metaKey : e.ctrlKey
  if (mod !== want.mod || e.shiftKey !== want.shift || e.altKey !== want.alt) return false
  return e.key.toLowerCase() === key || e.code.toLowerCase() === (CODES[key] ?? `key${key}`)
}

const MAC_NAMES: Record<string, string> = { mod: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧', enter: '↵', backspace: '⌫' }
const PC_NAMES: Record<string, string> = {
  mod: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
  backspace: 'Backspace',
}
// Windows 的习惯顺序：Ctrl+Alt+Shift+键
const PC_ORDER = ['mod', 'ctrl', 'alt', 'shift']

/**
 * 一组键写给人看。'mod+shift+j' → Mac「⌘⇧J」、别的系统「Ctrl+Shift+J」；
 * 单独一个 'mod' → 「⌘」/「Ctrl」；认不出的键原样写（'alt+↑↓' → 「⌥↑↓」/「Alt+↑↓」）。
 * Mac 上修饰键照给的顺序写，别的系统排成 Ctrl、Alt、Shift。
 */
export function keyHint(combo: string, mac: boolean): string {
  const names = mac ? MAC_NAMES : PC_NAMES
  const name = (part: string) => names[part.toLowerCase()] ?? (/^[a-z]$/i.test(part) ? part.toUpperCase() : part)
  const parts = combo.split('+')
  const key = parts.pop()!
  if (mac) return [...parts, key].map(name).join('')
  const rank = (part: string) => PC_ORDER.indexOf(part.toLowerCase())
  return [...parts.sort((a, b) => rank(a) - rank(b)), key].map(name).join('+')
}
