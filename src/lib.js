import { reactive } from 'vue'

// Calls the preload API and unwraps { ok, data, error }.
export async function api(name, ...args) {
  const r = await window.genna[name](...args)
  if (!r.ok) throw new Error(r.error)
  return r.data
}

export const toasts = reactive([])
let toastId = 0
export function toast(message, type = 'success') {
  const id = ++toastId
  toasts.push({ id, message, type })
  if (toasts.length > 4) toasts.shift()
  setTimeout(() => dismiss(id), type === 'error' ? 8000 : 4000)
}
export function dismiss(id) {
  const i = toasts.findIndex((t) => t.id === id)
  if (i >= 0) toasts.splice(i, 1)
}

// Non-sensitive UI preferences only (theme, view mode, last folder).
export const prefs = {
  get(k, fallback) {
    try { return JSON.parse(localStorage.getItem('genna:' + k)) ?? fallback } catch { return fallback }
  },
  set(k, v) {
    try { localStorage.setItem('genna:' + k, JSON.stringify(v)) } catch { /* storage unavailable */ }
  },
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']
export function formatSize(n) {
  if (n == null) return '—'
  let i = 0
  while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++ }
  return `${n.toLocaleString(undefined, { maximumFractionDigits: i ? 1 : 0 })} ${UNITS[i]}`
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const formatDate = (iso) => (iso ? dateFmt.format(new Date(iso)) : '—')

const KINDS = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
  audio: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'],
  pdf: ['pdf'],
  text: ['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yml', 'yaml', 'log', 'html', 'css', 'js', 'ts', 'vue', 'py', 'sh', 'ini', 'conf', 'sql', 'toml'],
  archive: ['zip', 'tar', 'gz', 'tgz', 'rar', '7z', 'bz2', 'xz', 'deb', 'iso'],
  doc: ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp'],
}
export function fileKind(name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  for (const [kind, list] of Object.entries(KINDS)) if (list.includes(ext)) return kind
  return 'file'
}
export const KIND_LABEL = {
  folder: 'Folder', image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF',
  text: 'Text', archive: 'Archive', doc: 'Document', file: 'File',
}
export const PREVIEWABLE = new Set(['image', 'video', 'audio', 'pdf', 'text'])

export const baseName = (key) => key.replace(/\/$/, '').split('/').pop()
