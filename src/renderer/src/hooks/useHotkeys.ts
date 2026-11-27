import { useEffect } from 'react'
import { matchesCombo } from '@shared/keys'
import { isMac } from '@/lib/platform'

type Combo = string // 如 'mod+\\'、'mod+j'、'mod+.'、'mod+shift+h'

/** 全局快捷键。输入法组字时不触发。 */
export function useHotkeys(map: Record<Combo, (e: KeyboardEvent) => void>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      for (const [combo, fn] of Object.entries(map)) {
        if (matchesCombo(e, combo, isMac)) {
          e.preventDefault()
          fn(e)
          return
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [map])
}
