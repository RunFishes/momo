import { describe, expect, test } from 'bun:test'
import { keyHint, matchesCombo, type KeyPress } from '../src/shared/keys'
import { macLook, osWords, uiPlatform } from '../src/shared/platform'

const press = (p: Partial<KeyPress>): KeyPress => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...p,
})

describe('快捷键写给人看', () => {
  test('Mac 用符号连写，照给的顺序', () => {
    expect(keyHint('mod+shift+j', true)).toBe('⌘⇧J')
    expect(keyHint('alt+mod+w', true)).toBe('⌥⌘W')
    expect(keyHint('mod+enter', true)).toBe('⌘↵')
    expect(keyHint('mod+backspace', true)).toBe('⌘⌫')
    expect(keyHint('mod+\\', true)).toBe('⌘\\')
    expect(keyHint('mod+-', true)).toBe('⌘-')
    expect(keyHint('alt+↑↓', true)).toBe('⌥↑↓')
    expect(keyHint('enter', true)).toBe('↵')
    expect(keyHint('mod', true)).toBe('⌘')
  })

  test('Windows 写全、用 + 连，修饰键排成 Ctrl、Alt、Shift', () => {
    expect(keyHint('mod+shift+j', false)).toBe('Ctrl+Shift+J')
    expect(keyHint('alt+mod+w', false)).toBe('Ctrl+Alt+W')
    expect(keyHint('shift+mod+h', false)).toBe('Ctrl+Shift+H')
    expect(keyHint('mod+enter', false)).toBe('Ctrl+Enter')
    expect(keyHint('mod+backspace', false)).toBe('Ctrl+Backspace')
    expect(keyHint('mod+\\', false)).toBe('Ctrl+\\')
    expect(keyHint('mod+=', false)).toBe('Ctrl+=')
    expect(keyHint('alt+↑↓', false)).toBe('Alt+↑↓')
    expect(keyHint('enter', false)).toBe('Enter')
    expect(keyHint('mod', false)).toBe('Ctrl')
  })
})

describe('按下的是不是这一组键', () => {
  test('mod 在 Mac 上认 ⌘，别的系统认 Ctrl', () => {
    const cmdJ = press({ key: 'j', code: 'KeyJ', metaKey: true })
    const ctrlJ = press({ key: 'j', code: 'KeyJ', ctrlKey: true })
    expect(matchesCombo(cmdJ, 'mod+j', true)).toBe(true)
    expect(matchesCombo(ctrlJ, 'mod+j', true)).toBe(false)
    expect(matchesCombo(ctrlJ, 'mod+j', false)).toBe(true)
    expect(matchesCombo(cmdJ, 'mod+j', false)).toBe(false)
  })

  test('修饰键要正好：多按一个不算', () => {
    const e = press({ key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true })
    expect(matchesCombo(e, 'mod+j', true)).toBe(false)
    expect(matchesCombo(e, 'mod+shift+j', true)).toBe(true)
  })

  test('Mac 上按着 ⌥ 字符会变，照键位认', () => {
    // ⌥⌘W 打出来是「∑」
    expect(matchesCombo(press({ key: '∑', code: 'KeyW', metaKey: true, altKey: true }), 'mod+alt+w', true)).toBe(true)
    // ⌥] 打出来是「‘」，⌥[ 是「“」
    expect(matchesCombo(press({ key: '‘', code: 'BracketRight', altKey: true }), 'alt+]', true)).toBe(true)
    expect(matchesCombo(press({ key: '“', code: 'BracketLeft', altKey: true }), 'alt+[', true)).toBe(true)
    expect(matchesCombo(press({ key: '‘', code: 'BracketRight', altKey: true }), 'alt+[', true)).toBe(false)
  })

  test('标点和回车', () => {
    expect(matchesCombo(press({ key: '\\', code: 'Backslash', ctrlKey: true }), 'mod+\\', false)).toBe(true)
    expect(matchesCombo(press({ key: '.', code: 'Period', metaKey: true }), 'mod+.', true)).toBe(true)
    expect(matchesCombo(press({ key: 'Enter', code: 'Enter', ctrlKey: true }), 'mod+enter', false)).toBe(true)
    expect(matchesCombo(press({ key: 'Backspace', code: 'Backspace', metaKey: true }), 'mod+backspace', true)).toBe(
      true,
    )
  })
})

describe('界面按哪个系统的样子来', () => {
  test('平时照真实的系统，STUDIO_PLATFORM 能改', () => {
    expect(uiPlatform({}, 'darwin')).toBe('darwin')
    expect(uiPlatform({}, 'win32')).toBe('win32')
    expect(uiPlatform({ STUDIO_PLATFORM: 'win32' }, 'darwin')).toBe('win32')
    expect(uiPlatform({ STUDIO_PLATFORM: '' }, 'darwin')).toBe('darwin')
  })

  test('只有 Mac 把红绿灯放进窗口里', () => {
    expect(macLook('darwin')).toBe(true)
    expect(macLook('win32')).toBe(false)
    expect(macLook('linux')).toBe(false)
  })

  test('系统里的叫法', () => {
    expect(osWords('darwin')).toEqual({ files: '访达', trash: '废纸篓' })
    expect(osWords('win32')).toEqual({ files: '资源管理器', trash: '回收站' })
    expect(osWords('linux')).toEqual({ files: '文件管理器', trash: '回收站' })
  })
})
