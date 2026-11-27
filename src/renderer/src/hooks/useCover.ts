import { useEffect, useState } from 'react'
import type { Book } from '@shared/types'

// 封面 data URL 按「书 id + 更新时间」缓存，书架上多本书切来切去不重复读盘
const cache = new Map<string, string | null>()

export function useCover(book: Pick<Book, 'id' | 'cover' | 'coverAt'> | null): string | null {
  const key = book?.cover ? `${book.id}:${book.coverAt ?? 0}` : null
  const [url, setUrl] = useState<string | null>(() => (key ? (cache.get(key) ?? null) : null))
  useEffect(() => {
    if (!book || !key) return setUrl(null)
    if (cache.has(key)) return setUrl(cache.get(key)!)
    let alive = true
    void window.studio.readCover(book.id).then((u) => {
      cache.set(key, u)
      if (alive) setUrl(u)
    })
    return () => {
      alive = false
    }
  }, [book, key])
  return url
}
