// 开着的编辑器登记在这里。树里改名、排序、删除之前先 flushAll()，
// 免得编辑器之后再把内容存回旧路径（那样会在旧位置复活一个文件）。

type Flush = () => Promise<void>
const editors = new Map<string, Flush>()

export function registerEditor(key: string, flush: Flush) {
  editors.set(key, flush)
  return () => {
    if (editors.get(key) === flush) editors.delete(key)
  }
}

export async function flushAll() {
  await Promise.all([...editors.values()].map((f) => f().catch(() => undefined)))
}

/** 文件在编辑器外被改了（AI 提议被接受、还原历史版本…），通知开着它的编辑器重读 */
export function notifyDocChanged(bookId: string, path: string) {
  window.dispatchEvent(new CustomEvent('studio:doc-changed', { detail: { bookId, path } }))
}

// 跳到某个文件的某一处（投稿检查点一条就跳过去）。文件还没打开时先记着，编辑器加载完再跳。
const pendingGoto = new Map<string, { from: number; to: number }>()

export function requestGoto(bookId: string, path: string, from: number, to: number) {
  pendingGoto.set(`${bookId}:${path}`, { from, to })
  window.dispatchEvent(new CustomEvent('studio:goto', { detail: { bookId, path } }))
}

export function takeGoto(bookId: string, path: string) {
  const key = `${bookId}:${path}`
  const g = pendingGoto.get(key)
  pendingGoto.delete(key)
  return g
}
