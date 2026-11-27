import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { Bridge, RefProgress, StreamEvent, UiEvent } from '@shared/types'
import { uiPlatform } from '@shared/platform'

const bridge: Bridge = {
  platform: uiPlatform(),
  presets: () => ipcRenderer.invoke('presets'),
  listProviders: () => ipcRenderer.invoke('providers:list'),
  saveProvider: (input) => ipcRenderer.invoke('providers:save', input),
  deleteProvider: (id) => ipcRenderer.invoke('providers:delete', id),
  fetchModels: (input) => ipcRenderer.invoke('providers:models', input),
  testProvider: (input, model) => ipcRenderer.invoke('providers:test', input, model),
  tree: (id) => ipcRenderer.invoke('content:tree', id),
  readDoc: (id, path) => ipcRenderer.invoke('content:read', id, path),
  writeDoc: (id, path, text) => ipcRenderer.invoke('content:write', id, path, text),
  writeBody: (id, path, body) => ipcRenderer.invoke('content:writeBody', id, path, body),
  stats: (id) => ipcRenderer.invoke('content:stats', id),
  runLog: (id, requestId, at) => ipcRenderer.invoke('log:turn', id, requestId, at),
  openLogFolder: (id) => ipcRenderer.invoke('log:openFolder', id),
  openDetailLog: (id, requestId) => ipcRenderer.invoke('log:openDetail', id, requestId),
  getDetailedLog: () => ipcRenderer.invoke('log:detailed:get'),
  setDetailedLog: (on) => ipcRenderer.invoke('log:detailed:set', on),
  setNativeTheme: (source) => ipcRenderer.invoke('theme:native', source),
  listRefs: () => ipcRenderer.invoke('refs:list'),
  importRefs: () => ipcRenderer.invoke('refs:import'),
  refChapters: (id) => ipcRenderer.invoke('refs:chapters', id),
  refChapter: (id, n) => ipcRenderer.invoke('refs:chapter', id, n),
  refProfile: (id, part) => ipcRenderer.invoke('refs:profile', id, part),
  saveRefProfile: (id, part, text) => ipcRenderer.invoke('refs:saveProfile', id, part, text),
  updateRef: (id, patch) => ipcRenderer.invoke('refs:update', id, patch),
  deleteRef: (id) => ipcRenderer.invoke('refs:delete', id),
  revealRef: (id) => ipcRenderer.invoke('refs:reveal', id),
  estimateDistill: (id) => ipcRenderer.invoke('refs:estimate', id),
  distillRef: (id, model, parts) => ipcRenderer.invoke('refs:distill', id, model, parts),
  abortDistill: (id) => ipcRenderer.invoke('refs:abort', id),
  runningDistills: () => ipcRenderer.invoke('refs:running'),
  onRefProgress: (cb) => {
    const listener = (_e: IpcRendererEvent, p: RefProgress) => cb(p)
    ipcRenderer.on('refs:progress', listener)
    return () => ipcRenderer.removeListener('refs:progress', listener)
  },
  patchFront: (id, path, patch) => ipcRenderer.invoke('content:patchFront', id, path, patch),
  listSnapshots: (id, path) => ipcRenderer.invoke('snap:list', id, path),
  readSnapshot: (id, path, snap) => ipcRenderer.invoke('snap:read', id, path, snap),
  milestone: (id, path, label) => ipcRenderer.invoke('snap:milestone', id, path, label),
  restoreSnapshot: (id, path, snap) => ipcRenderer.invoke('snap:restore', id, path, snap),
  listProposals: (id, opts) => ipcRenderer.invoke('proposal:list', id, opts),
  reviewProposal: (id, pid) => ipcRenderer.invoke('proposal:review', id, pid),
  applyProposal: (id, pid, text, hash, outcome) => ipcRenderer.invoke('proposal:apply', id, pid, text, hash, outcome),
  revertProposal: (id, pid) => ipcRenderer.invoke('proposal:revert', id, pid),
  discardProposal: (id, pid, reason) => ipcRenderer.invoke('proposal:discard', id, pid, reason),
  searchBook: (id, q, scope) => ipcRenderer.invoke('content:search', id, q, scope),
  proposeReplace: (id, find, replace, paths) => ipcRenderer.invoke('proposal:replace', id, find, replace, paths),
  proposeFormat: (id, path) => ipcRenderer.invoke('proposal:format', id, path),
  createVolume: (id, title) => ipcRenderer.invoke('content:createVolume', id, title),
  createChapter: (id, dir, title) => ipcRenderer.invoke('content:createChapter', id, dir, title),
  createOutline: (id, num) => ipcRenderer.invoke('content:createOutline', id, num),
  createVolumeOutline: (id, dir) => ipcRenderer.invoke('content:createVolumeOutline', id, dir),
  createEntry: (id, kind, name, preset) => ipcRenderer.invoke('content:createEntry', id, kind, name, preset),
  renameDoc: (id, path, title) => ipcRenderer.invoke('content:rename', id, path, title),
  renameVolume: (id, dir, title) => ipcRenderer.invoke('content:renameVolume', id, dir, title),
  trashDoc: (id, path) => ipcRenderer.invoke('content:trash', id, path),
  reorder: (id, layout) => ipcRenderer.invoke('content:reorder', id, layout),
  setChapterStatus: (id, path, status) => ipcRenderer.invoke('content:status', id, path, status),
  libraryRoot: () => ipcRenderer.invoke('library:root'),
  getZoom: () => ipcRenderer.invoke('zoom:get'),
  setZoom: (factor) => ipcRenderer.invoke('zoom:set', factor),
  stepZoom: (dir) => ipcRenderer.invoke('zoom:step', dir),
  onZoom: (cb) => {
    const listener = (_e: IpcRendererEvent, z: number) => cb(z)
    ipcRenderer.on('zoom:changed', listener)
    return () => ipcRenderer.removeListener('zoom:changed', listener)
  },
  updateBook: (id, patch) => ipcRenderer.invoke('books:update', id, patch),
  readCover: (id) => ipcRenderer.invoke('books:cover', id),
  // 拖进来、选进来的文件在磁盘上的路径（沙箱里拿不到 File.path，要走 webUtils）
  pathForFile: (file) => webUtils.getPathForFile(file),
  imageToDataUrl: (path) => ipcRenderer.invoke('image:toDataUrl', path),
  setCover: (id, dataUrl) => ipcRenderer.invoke('books:setCover', id, dataUrl),
  removeCover: (id) => ipcRenderer.invoke('books:removeCover', id),
  exportCover: (id) => ipcRenderer.invoke('books:exportCover', id),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  exportTxt: (files, bom) => ipcRenderer.invoke('publish:export', files, bom),
  markPublished: (id, path, platform) => ipcRenderer.invoke('publish:mark', id, path, platform),
  listBooks: () => ipcRenderer.invoke('books:list'),
  createBook: (name) => ipcRenderer.invoke('books:create', name),
  renameBook: (id, name) => ipcRenderer.invoke('books:rename', id, name),
  revealBook: (id) => ipcRenderer.invoke('books:reveal', id),
  bookSummary: (id) => ipcRenderer.invoke('books:summary', id),
  deleteBook: (id, typed) => ipcRenderer.invoke('books:delete', id, typed),
  listThreads: (bookId) => ipcRenderer.invoke('threads:list', bookId),
  getThread: (bookId, threadId) => ipcRenderer.invoke('threads:get', bookId, threadId),
  renameThread: (bookId, threadId, title) => ipcRenderer.invoke('threads:rename', bookId, threadId, title),
  deleteThread: (bookId, threadId) => ipcRenderer.invoke('threads:delete', bookId, threadId),
  chat: (req) => ipcRenderer.invoke('chat:send', req),
  abort: (requestId) => ipcRenderer.invoke('chat:abort', requestId),
  onStream: (cb) => {
    const listener = (_e: IpcRendererEvent, ev: StreamEvent) => cb(ev)
    ipcRenderer.on('chat:stream', listener)
    return () => ipcRenderer.removeListener('chat:stream', listener)
  },
  agentOut: () => ipcRenderer.invoke('agent:isOut'),
  popAgent: () => ipcRenderer.invoke('agent:pop'),
  dockAgent: () => ipcRenderer.invoke('agent:dock'),
  focusAgent: () => ipcRenderer.invoke('agent:focus'),
  openProposalInMain: (e) => ipcRenderer.invoke('agent:openProposal', e),
  broadcast: (e) => ipcRenderer.send('ui:broadcast', e),
  onUiEvent: (cb) => {
    const listener = (_e: IpcRendererEvent, ev: UiEvent) => cb(ev)
    ipcRenderer.on('ui:event', listener)
    return () => ipcRenderer.removeListener('ui:event', listener)
  },
}

contextBridge.exposeInMainWorld('studio', bridge)
