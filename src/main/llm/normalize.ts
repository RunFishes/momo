// 把用户随手填的地址规范成各家 SDK 要的样子。
// 规矩（参考 magpie normalize / cc-switch build_url）：
//   anthropic：填根地址，SDK 自己拼 /v1/messages → 去掉尾巴上的 /v1、/v1/messages
//   openai：   要以版本段结尾（/v1、/v3、/api/v1…），没有就补 /v1；去掉 /chat/completions
//   gemini：   填根地址，SDK 自己拼 /v1beta → 去掉尾巴上的 /v1beta、/v1

import type { Protocol } from '@shared/types'

function base(url: string): string {
  let u = url.trim()
  if (!u) return ''
  // 没写协议：本机和内网地址（Ollama、自建网关）默认 http，其余默认 https
  if (!/^https?:\/\//i.test(u)) {
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?)/i.test(u)
    u = `${local ? 'http' : 'https'}://${u}`
  }
  return u.replace(/\/+$/, '')
}

export function normalizeEndpoint(protocol: Protocol, url: string): string {
  let u = base(url)
  if (!u) return ''
  switch (protocol) {
    case 'anthropic':
      return u.replace(/\/v1\/messages$/i, '').replace(/\/v1$/i, '')
    case 'openai':
      u = u.replace(/\/chat\/completions$/i, '')
      return /\/v\d+[a-z]*$/i.test(u) ? u : `${u}/v1`
    case 'gemini':
      return u.replace(/\/v1(beta)?(\/models)?$/i, '')
  }
}

export function normalizeEndpoints(endpoints: Partial<Record<Protocol, string>>): Partial<Record<Protocol, string>> {
  const out: Partial<Record<Protocol, string>> = {}
  for (const [p, url] of Object.entries(endpoints) as [Protocol, string][]) {
    const n = normalizeEndpoint(p, url ?? '')
    if (n) out[p] = n
  }
  return out
}
