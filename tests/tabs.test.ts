import { expect, test } from 'bun:test'
import {
  closeAll,
  closeOthers,
  closeRight,
  closeTab,
  EMPTY_TABS,
  moveTabs,
  openTab,
  type TabsState,
} from '../src/renderer/src/lib/tabs'

const s: TabsState = { tabs: ['a', 'b', 'c', 'd'], active: 'b', split: 'x' }

test('关一个：关的是正在看的，切到右边那个；最后一个关了切到左边', () => {
  expect(closeTab(s, 'b')).toEqual({ tabs: ['a', 'c', 'd'], active: 'c', split: 'x' })
  expect(closeTab({ ...s, active: 'd' }, 'd').active).toBe('c')
  expect(closeTab(s, 'a').active).toBe('b')
  // 只在右半屏开着的：关掉右半屏
  expect(closeTab(s, 'x')).toEqual({ ...s, split: null })
})

test('关其他：只留它并切到它，右半屏不动', () => {
  expect(closeOthers(s, 'c')).toEqual({ tabs: ['c'], active: 'c', split: 'x' })
  // 不在标签里的不动
  expect(closeOthers(s, 'zz')).toBe(s)
})

test('关右侧：正在看的还在就不切，被关了切到它', () => {
  expect(closeRight(s, 'b')).toEqual({ tabs: ['a', 'b'], active: 'b', split: 'x' })
  expect(closeRight({ ...s, active: 'd' }, 'b')).toEqual({ tabs: ['a', 'b'], active: 'b', split: 'x' })
  expect(closeRight(s, 'd')).toEqual(s)
})

test('全部关闭：右半屏也关', () => {
  expect(closeAll()).toEqual(EMPTY_TABS)
})

test('打开、改名', () => {
  expect(openTab(s, 'e')).toEqual({ tabs: ['a', 'b', 'c', 'd', 'e'], active: 'e', split: 'x' })
  expect(openTab(s, 'a').tabs).toEqual(s.tabs)
  expect(openTab(s, 'x', true).split).toBeNull()
  expect(moveTabs(s, [{ from: 'b', to: 'B' }])).toEqual({ tabs: ['a', 'B', 'c', 'd'], active: 'B', split: 'x' })
})
