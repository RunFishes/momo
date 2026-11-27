import { useEffect, useMemo, useState } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  PROTOCOLS,
  PROTOCOL_LABEL,
  type ModelItem,
  type ProbeResult,
  type Protocol,
  type ProviderConfig,
  type ProviderInput,
  type ProviderPreset,
  type ThinkingConfig,
} from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { presetThinking } from '@shared/thinking'
import { TagInput } from './TagInput'
import s from './ProviderDialog.module.less'

interface Props {
  open: boolean
  /** null = 新建 */
  provider: ProviderConfig | null
  onClose(): void
  onSaved(p: ProviderConfig): void
  onDeleted(): void
}

const blank = (): ProviderInput => ({
  id: crypto.randomUUID(),
  name: '',
  kind: 'relay',
  endpoints: {},
  preferred: 'openai',
  models: [],
})

const fromPreset = (p: ProviderPreset): ProviderInput => ({
  id: crypto.randomUUID(),
  presetId: p.id,
  name: p.name,
  kind: p.kind,
  endpoints: { ...p.endpoints },
  preferred: p.preferred,
  models: (p.defaultModels ?? []).map((id) => ({ id, enabled: true })),
  extraBody: p.extraBody ? { ...p.extraBody } : undefined,
})

const toJson = (o?: Record<string, unknown>) => (o && Object.keys(o).length ? JSON.stringify(o, null, 2) : '')

export function ProviderDialog({ open, provider, onClose, onSaved, onDeleted }: Props) {
  const [presets, setPresets] = useState<ProviderPreset[]>([])
  const [form, setForm] = useState<ProviderInput>(blank)
  const [busy, setBusy] = useState<'save' | 'models' | 'test' | null>(null)
  const [probe, setProbe] = useState<ProbeResult[] | null>(null)
  const [manual, setManual] = useState('')
  // 额外参数先按文字编辑，保存、拉列表、测试时再解析
  const [extraText, setExtraText] = useState('')
  const presetMap = useMemo(() => new Map(presets.map((p) => [p.id, p])), [presets])

  useEffect(() => {
    void window.studio.presets().then(setPresets)
  }, [])

  useEffect(() => {
    if (!open) return
    setProbe(null)
    setManual('')
    if (provider) {
      const { hasKey: _h, keyMasked: _k, ...rest } = provider
      setForm({ ...rest, apiKey: '' })
      setExtraText(toJson(rest.extraBody))
    } else {
      setForm(blank())
      setExtraText('')
    }
  }, [open, provider])

  const isNew = !provider
  const preset = form.presetId ? presetMap.get(form.presetId) : undefined
  // 思考深浅：作者没改过就显示按预设推的（不存，预设以后修正了跟着变）；一改就存成作者自己的
  const inheritedThinking = presetThinking(form, presets)
  const shownThinking: ThinkingConfig = form.thinking ?? inheritedThinking ?? { field: '', levels: [] }
  const setThinking = (t: Partial<ThinkingConfig>) =>
    setForm((f) => ({
      ...f,
      thinking: { field: shownThinking.field || 'reasoning_effort', levels: shownThinking.levels, ...t },
    }))
  const patch = (p: Partial<ProviderInput>) => setForm((f) => ({ ...f, ...p }))
  const setEndpoint = (proto: Protocol, url: string) =>
    setForm((f) => ({ ...f, endpoints: { ...f.endpoints, [proto]: url } }))
  const setModels = (fn: (m: ModelItem[]) => ModelItem[]) => setForm((f) => ({ ...f, models: fn(f.models) }))
  const enabledModel = form.models.find((m) => m.enabled)?.id

  /** 表单 + 解析好的额外参数；JSON 写错了抛出去 */
  const current = (): ProviderInput => {
    const text = extraText.trim()
    if (!text) return { ...form, extraBody: undefined }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('额外请求参数不是合法的 JSON')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('额外请求参数要写成 { … } 对象')
    return { ...form, extraBody: parsed as Record<string, unknown> }
  }

  const validate = (): string | null => {
    if (!form.name.trim()) return '起个名字'
    if (!Object.values(form.endpoints).some((u) => u?.trim())) return '至少填一个接口地址'
    if (!form.endpoints[form.preferred]?.trim()) return `默认协议「${PROTOCOL_LABEL[form.preferred]}」还没填地址`
    if (isNew && !form.apiKey && form.kind !== 'local') return '填一下 API Key'
    return null
  }

  const save = async () => {
    const err = validate()
    if (err) return toast.error(err)
    setBusy('save')
    try {
      const saved = await window.studio.saveProvider(current())
      toast.success('已保存')
      onSaved(saved)
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const loadModels = async () => {
    setBusy('models')
    try {
      const { models } = await window.studio.fetchModels(current())
      setModels((old) => {
        const had = new Map(old.map((m) => [m.id, m]))
        const merged = models.map((id) => had.get(id) ?? { id, enabled: false })
        // 手动加过、列表里没有的也留着
        return [...old.filter((m) => !models.includes(m.id)), ...merged]
      })
      toast.success(`拉到 ${models.length} 个模型，勾上要用的`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const test = async () => {
    if (!Object.values(form.endpoints).some((u) => u?.trim())) return toast.error('至少填一个接口地址')
    if (!enabledModel) return toast.error('先勾一个模型再测')
    setBusy('test')
    setProbe(null)
    try {
      setProbe(await window.studio.testProvider(current(), enabledModel))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const addManual = () => {
    const id = manual.trim()
    if (!id) return
    setModels((m) => (m.some((x) => x.id === id) ? m : [...m, { id, enabled: true }]))
    setManual('')
  }

  const remove = async () => {
    if (!provider) return
    await window.studio.deleteProvider(provider.id)
    toast.success(`已删除「${provider.name}」`)
    onDeleted()
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>{isNew ? '添加服务商' : `编辑「${provider?.name}」`}</DialogTitle>
          <DialogDescription>
            官方 API、中转站、本地模型都行。Key 加密存在本机，界面里只看得到打码后的样子。
          </DialogDescription>
        </DialogHeader>

        <div className={s.main}>
          <div className={s.body}>
            {isNew && (
              <div className={s.field}>
                <Label>从预设开始</Label>
                <div className={s.presets}>
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      className={cn(s.preset, form.presetId === p.id && s.active)}
                      onClick={() => {
                        const f = fromPreset(p)
                        setForm(f)
                        setExtraText(toJson(f.extraBody))
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {preset?.note && <div className={s.note}>{preset.note}</div>}

            <div className={s.field}>
              <Label htmlFor="pv-name">名字</Label>
              <Input
                id="pv-name"
                value={form.name}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="比如：我的中转站"
              />
            </div>

            <div className={s.field}>
              <Label htmlFor="pv-key">API Key</Label>
              <Input
                id="pv-key"
                type="password"
                value={form.apiKey ?? ''}
                onChange={(e) => patch({ apiKey: e.target.value })}
                placeholder={provider?.hasKey ? `已保存 ${provider.keyMasked}，不改就留空` : 'sk-…'}
              />
            </div>

            <div className={s.field}>
              <Label>接口地址</Label>
              <span className={s.hint}>
                这家支持哪种协议就填哪一行，不支持的留空。填根地址就行，/v1 这类后缀会自动补齐或去掉。
              </span>
              {PROTOCOLS.map((proto) => (
                <div key={proto} className={s.row}>
                  <span className={s.protoLabel}>{PROTOCOL_LABEL[proto]}</span>
                  <Input
                    value={form.endpoints[proto] ?? ''}
                    onChange={(e) => setEndpoint(proto, e.target.value)}
                    placeholder={
                      proto === 'anthropic'
                        ? 'https://api.example.com'
                        : proto === 'openai'
                          ? 'https://api.example.com/v1'
                          : 'https://generativelanguage.googleapis.com'
                    }
                  />
                </div>
              ))}
              <div className={s.row}>
                <span className={s.protoLabel}>默认协议</span>
                <Select value={form.preferred} onValueChange={(v) => patch({ preferred: v as Protocol })}>
                  <SelectTrigger size="sm" className="w-full max-w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROTOCOLS.map((p) => (
                      <SelectItem key={p} value={p}>
                        {PROTOCOL_LABEL[p]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className={s.field}>
              <div className={s.inline}>
                <Label className={s.grow}>模型（勾上的才出现在对话里）</Label>
                <Button size="sm" variant="outline" onClick={() => void loadModels()} disabled={!!busy}>
                  {busy === 'models' && <Loader2 className="animate-spin" />}拉取模型列表
                </Button>
              </div>
              {form.models.length > 0 && (
                <div className={s.models}>
                  {form.models.map((m) => (
                    <label key={m.id} className={s.model}>
                      <Checkbox
                        checked={m.enabled}
                        onCheckedChange={(c) =>
                          setModels((list) => list.map((x) => (x.id === m.id ? { ...x, enabled: c === true } : x)))
                        }
                      />
                      <span>{m.id}</span>
                    </label>
                  ))}
                </div>
              )}
              <div className={s.inline}>
                <Input
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && addManual()}
                  placeholder="列表拉不到？手动填模型名，回车添加"
                />
                <Button size="icon" variant="outline" onClick={addManual} title="添加">
                  <Plus />
                </Button>
              </div>
            </div>

            <label className={s.model}>
              <Checkbox
                checked={form.toolCalling !== false}
                onCheckedChange={(c) => patch({ toolCalling: c === true })}
              />
              <span>支持工具调用（读全书、提修改）。中转站或模型不支持时关掉，只把当前打开的内容贴给它</span>
            </label>

            <div className={s.field}>
              <Label htmlFor="pv-think">思考深浅（可不填）</Label>
              <div className={s.row}>
                <Input
                  id="pv-think"
                  className={s.mono}
                  value={shownThinking.field}
                  placeholder="reasoning_effort"
                  title="请求体里写哪个字段；带点的是嵌套字段，如 OpenRouter 的 reasoning.effort"
                  onChange={(e) => setThinking({ field: e.target.value })}
                />
                <TagInput
                  value={shownThinking.levels}
                  onChange={(levels) => setThinking({ levels })}
                  placeholder="能选的值，如 low、medium、high"
                />
              </div>
              <span className={s.hint}>
                左边填字段名，右边填能选的值（顺序不要紧，按深浅排）。填了以后，输入框底下会出现「思考」，每轮能选一档，主助手、写手、记账员都按它。各家各模型认的值不一样，填了这家不认的，调用会报错，报错里一般写着它认哪几档。右边空着就是不调。
                {!form.thinking && inheritedThinking && '现在这些是按预设先填的。'}
                {form.thinking && inheritedThinking && (
                  <button type="button" className={s.link} onClick={() => patch({ thinking: undefined })}>
                    用回预设
                  </button>
                )}
              </span>
            </div>

            <div className={s.field}>
              <Label htmlFor="pv-extra">额外请求参数（JSON，可不填）</Label>
              <Textarea
                id="pv-extra"
                className={s.mono}
                value={extraText}
                onChange={(e) => setExtraText(e.target.value)}
                placeholder={'{ "reasoning_effort": "low" }'}
                rows={3}
              />
              <span className={s.hint}>每次请求原样带上，用来传中转站或模型特有的参数。</span>
            </div>
          </div>

          {/* 测试结果：放在表单外面、按钮上面，不用往下滚就看得见 */}
          {probe && (
            <div className={s.probe}>
              {probe.map((r) => (
                <div key={r.protocol} className={r.ok ? s.ok : s.bad}>
                  {r.ok ? '✓' : '✗'} {PROTOCOL_LABEL[r.protocol]} {r.ok ? '连接成功' : '连接失败'} · {r.ms}ms
                  {r.error ? `\n  ${r.error}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <div className={s.footer}>
            {!isNew && (
              <Button variant="ghost" className="text-destructive" onClick={() => void remove()}>
                <Trash2 /> 删除
              </Button>
            )}
            <span className={s.grow} />
            <Button
              variant="outline"
              onClick={() => void test()}
              disabled={!!busy}
              title="用第一个勾上的模型，对每个填了地址的协议发一句 ping"
            >
              {busy === 'test' && <Loader2 className="animate-spin" />}测试连接
            </Button>
            <Button onClick={() => void save()} disabled={!!busy}>
              {busy === 'save' && <Loader2 className="animate-spin" />}保存
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
