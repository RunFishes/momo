import { useCallback, useEffect, useState } from 'react'
import type { Book, ThreadMeta } from '@shared/types'

const LAST_BOOK = 'studio.lastBook'
const lastThreadKey = (bookId: string) => `studio.lastThread.${bookId}`

const load = (k: string) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const save = (k: string, v: string | null) => {
  try {
    if (v) localStorage.setItem(k, v)
    else localStorage.removeItem(k)
  } catch {
    /* 存不了就算了 */
  }
}

/**
 * 书架 + 当前这本书的对话列表。
 * threadId 为 null 表示「新对话，还没发第一句」；发出去以后由 Chat 回报真正的 id。
 * session 只在用户主动切换（换书、点对话、点新对话）时加一，Chat 靠它决定要不要重新加载。
 */
export function useLibrary() {
  const [books, setBooks] = useState<Book[]>([])
  const [bookId, setBookIdState] = useState<string | null>(() => load(LAST_BOOK))
  const [threads, setThreads] = useState<ThreadMeta[]>([])
  const [threadId, setThreadId] = useState<string | null>(null)
  const [session, setSession] = useState(0)

  const refreshBooks = useCallback(async () => {
    const list = await window.studio.listBooks()
    setBooks(list)
    return list
  }, [])

  const refreshThreads = useCallback(
    async (id: string | null = bookId) => {
      setThreads(id ? await window.studio.listThreads(id) : [])
    },
    [bookId],
  )

  useEffect(() => {
    void refreshBooks()
  }, [refreshBooks])

  // 记着的书没了（被删了或第一次打开），挑最近的一本
  useEffect(() => {
    if (!books.length) return
    if (!bookId || !books.some((b) => b.id === bookId)) selectBook(books[0].id)
  }, [books]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 读这本书的对话列表，回到记着的那段，会话重新加载 */
  const openThreads = useCallback(async (id: string) => {
    const list = await window.studio.listThreads(id)
    setThreads(list)
    const last = load(lastThreadKey(id))
    setThreadId(last && list.some((t) => t.id === last) ? last : (list[0]?.id ?? null))
    setSession((s) => s + 1)
  }, [])

  // 换书：回到上次看的那段
  useEffect(() => {
    if (bookId) void openThreads(bookId)
  }, [bookId, openThreads])

  /** 按盘上的重新打开（会话窗口收回来时用：那边可能换过对话、开过新的） */
  const reopen = useCallback(async () => {
    if (bookId) await openThreads(bookId)
  }, [bookId, openThreads])

  const selectBook = useCallback((id: string) => {
    save(LAST_BOOK, id)
    setBookIdState(id)
  }, [])

  const selectThread = useCallback(
    (id: string | null) => {
      if (bookId) save(lastThreadKey(bookId), id)
      setThreadId(id)
      setSession((s) => s + 1)
    },
    [bookId],
  )

  /** Chat 发出新对话的第一句后回报：不重新加载，只记下 id */
  const adoptThread = useCallback(
    (id: string) => {
      if (bookId) save(lastThreadKey(bookId), id)
      setThreadId(id)
    },
    [bookId],
  )

  const createBook = useCallback(
    async (name: string) => {
      const book = await window.studio.createBook(name)
      await refreshBooks()
      selectBook(book.id)
      return book
    },
    [refreshBooks, selectBook],
  )

  const renameThread = useCallback(
    async (id: string, title: string) => {
      if (!bookId) return
      await window.studio.renameThread(bookId, id, title)
      setThreads(await window.studio.listThreads(bookId))
    },
    [bookId],
  )

  /** 一本书删掉以后：书架重读；删的是正开着的那本就换到最近的一本，一本都不剩就空着 */
  const dropBook = useCallback(
    async (id: string) => {
      save(lastThreadKey(id), null)
      const list = await refreshBooks()
      if (id !== bookId) return
      if (list.length) return selectBook(list[0].id)
      save(LAST_BOOK, null)
      setBookIdState(null)
      setThreads([])
      setThreadId(null)
    },
    [bookId, refreshBooks, selectBook],
  )

  const deleteThread = useCallback(
    async (id: string) => {
      if (!bookId) return
      await window.studio.deleteThread(bookId, id)
      const list = await window.studio.listThreads(bookId)
      setThreads(list)
      if (id === threadId) selectThread(list[0]?.id ?? null)
    },
    [bookId, threadId, selectThread],
  )

  const book = books.find((b) => b.id === bookId) ?? null

  return {
    books,
    book,
    threads,
    threadId,
    session,
    selectBook,
    selectThread,
    adoptThread,
    createBook,
    dropBook,
    renameThread,
    deleteThread,
    refreshBooks,
    refreshThreads,
    reopen,
  }
}
