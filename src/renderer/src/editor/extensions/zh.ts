import { EditorState } from '@codemirror/state'

/** CodeMirror 自带界面文字的中文 */
export const zhPhrases = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则',
  'by word': '整词',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前',
  'replaced $ matches': '替换了 $ 处',
  'replaced match on line $': '替换了第 $ 行',
  'on line': '在第几行',
  'Go to line': '跳到行',
  go: '跳',
})
