import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { BookTree } from '@shared/types'
import { flushAll } from '@/editor/registry'

/** 当前这本书的导航树。任何增删改后调 refresh；出错统一弹 toast */
export function useTree(bookId: string | null) {
  const [tree, setTree] = useState<BookTree | null>(null)

  const refresh = useCallback(async () => {
    if (!bookId) return setTree(null)
    try {
      setTree(await window.studio.tree(bookId))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }, [bookId])

  useEffect(() => {
    setTree(null)
    void refresh()
  }, [refresh])

  /** 包一层：执行操作 → 刷新树 → 出错弹提示；返回操作结果（失败时 undefined） */
  const run = useCallback(
    async <T>(op: () => Promise<T>): Promise<T | undefined> => {
      try {
        await flushAll() // 改名、排序前先把编辑器里没存的存掉
        const r = await op()
        await refresh()
        return r
      } catch (e) {
        toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
        return undefined
      }
    },
    [refresh],
  )

  return { tree, refresh, run }
}
