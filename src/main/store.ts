// 服务商配置的读写。
// providers.json：不含 key 的配置，明文。
// secrets.bin：key，用 safeStorage 加密（macOS 走钥匙串），只在主进程里解密，从不发给界面。

import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ProviderConfig, ProviderInput } from '@shared/types'
import { normalizeEndpoints } from './llm/normalize'

type StoredProvider = Omit<ProviderConfig, 'hasKey' | 'keyMasked'>
type Secrets = Record<string, string>

const dir = () => {
  const d = app.getPath('userData')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}
const providersPath = () => join(dir(), 'providers.json')
const secretsPath = () => join(dir(), 'secrets.bin')

function writeAtomic(path: string, data: string | Buffer) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, data, { mode: 0o600 })
  renameSync(tmp, path)
}

function readProviders(): StoredProvider[] {
  if (!existsSync(providersPath())) return []
  return JSON.parse(readFileSync(providersPath(), 'utf8')) as StoredProvider[]
}

function readSecrets(): Secrets {
  if (!existsSync(secretsPath())) return {}
  const buf = readFileSync(secretsPath())
  const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8')
  return JSON.parse(text) as Secrets
}

function writeSecrets(s: Secrets) {
  const text = JSON.stringify(s)
  // 系统不给加密时退回明文，但文件权限仍是 0600
  writeAtomic(secretsPath(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text))
}

const mask = (key: string) => (key.length <= 8 ? '••••' : `${key.slice(0, 4)}••••${key.slice(-4)}`)

function toPublic(p: StoredProvider, secrets: Secrets): ProviderConfig {
  const key = secrets[p.id]
  return { ...p, hasKey: !!key, keyMasked: key ? mask(key) : undefined }
}

export function listProviders(): ProviderConfig[] {
  const secrets = readSecrets()
  return readProviders().map((p) => toPublic(p, secrets))
}

export function getProvider(id: string): { config: StoredProvider; apiKey: string } {
  const config = readProviders().find((p) => p.id === id)
  if (!config) throw new Error(`找不到服务商：${id}`)
  return { config, apiKey: readSecrets()[id] ?? '' }
}

/** 界面传来的表单 → 可用的配置 + key（key 没填就用已存的） */
export function resolveInput(input: ProviderInput): { config: StoredProvider; apiKey: string } {
  const { apiKey, ...rest } = input
  const config: StoredProvider = { ...rest, endpoints: normalizeEndpoints(rest.endpoints) }
  return { config, apiKey: apiKey?.trim() || readSecrets()[input.id] || '' }
}

export function saveProvider(input: ProviderInput): ProviderConfig {
  const { config, apiKey } = resolveInput(input)
  const all = readProviders()
  const i = all.findIndex((p) => p.id === config.id)
  if (i >= 0) all[i] = config
  else all.push(config)
  writeAtomic(providersPath(), JSON.stringify(all, null, 2))

  const secrets = readSecrets()
  if (apiKey) secrets[config.id] = apiKey
  writeSecrets(secrets)
  return toPublic(config, secrets)
}

export function deleteProvider(id: string) {
  writeAtomic(
    providersPath(),
    JSON.stringify(
      readProviders().filter((p) => p.id !== id),
      null,
      2,
    ),
  )
  const secrets = readSecrets()
  delete secrets[id]
  writeSecrets(secrets)
}
