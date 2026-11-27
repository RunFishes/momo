import { useCallback, useEffect, useState } from 'react'
import type { ModelRef, ProviderConfig, ProviderPreset } from '@shared/types'
import { useUiEvent } from './useUiEvent'

const REF_KEY = 'studio.modelRef'

function loadRef(): ModelRef | null {
  try {
    return JSON.parse(localStorage.getItem(REF_KEY) ?? 'null') as ModelRef | null
  } catch {
    return null
  }
}

/** 服务商列表 + 当前选中的模型（记在本地，下次打开还在）+ 预设（输入框底下「思考」按它推这家能选哪几档） */
export function useProviders() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [presets, setPresets] = useState<ProviderPreset[]>([])
  const [loaded, setLoaded] = useState(false)
  const [ref, setRefState] = useState<ModelRef | null>(loadRef)

  const refresh = useCallback(async () => {
    const list = await window.studio.listProviders()
    setProviders(list)
    setLoaded(true)
    return list
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])
  useEffect(() => {
    void window.studio.presets().then(setPresets)
  }, [])

  // 会话拉成独立窗口时两边各有一份：另一个窗口改了服务商，这边重读；换了模型，这边跟着换
  useUiEvent((e) => {
    if (e.type === 'providers') void refresh()
  })
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === REF_KEY) setRefState(loadRef())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setRef = useCallback((r: ModelRef | null) => {
    setRefState(r)
    try {
      localStorage.setItem(REF_KEY, JSON.stringify(r))
    } catch {
      /* 存不了就算了 */
    }
  }, [])

  // 选中的模型被删掉了，或者还没选：挑第一个能用的
  useEffect(() => {
    if (!loaded) return // 列表还没读回来，别把记着的选择当成失效清掉
    const valid =
      ref && providers.some((p) => p.id === ref.providerId && p.models.some((m) => m.enabled && m.id === ref.model))
    if (valid) return
    const p = providers.find((x) => x.models.some((m) => m.enabled))
    const m = p?.models.find((x) => x.enabled)
    setRef(p && m ? { providerId: p.id, model: m.id } : null)
  }, [loaded, providers, ref, setRef])

  return { providers, presets, refresh, ref, setRef }
}
