import { useEffect, useState } from 'react'

/** 当前窗口缩放比例；菜单、快捷键、状态栏改了都会同步过来 */
export function useZoom(): number {
  const [zoom, setZoom] = useState(1)
  useEffect(() => {
    void window.studio.getZoom().then(setZoom)
    return window.studio.onZoom(setZoom)
  }, [])
  return zoom
}
