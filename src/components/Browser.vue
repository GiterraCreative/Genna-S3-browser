<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { api, toast, prefs, formatSize, formatDate, fileKind, baseName, KIND_LABEL, PREVIEWABLE } from '../lib'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import About from './About.vue'
import logo from '../assets/logo.svg'

const props = defineProps({ profile: Object, theme: String })
const emit = defineEmits(['disconnect', 'switch', 'toggle-theme'])

// ---------- Buckets (same endpoint & credentials) ----------
const bucket = ref(props.profile.bucket)
const buckets = ref([])
const bucketsError = ref('')
const switchingBucket = ref('')
const extraBuckets = ref(prefs.get('extraBuckets:' + props.profile.id, [])) // opened manually by name
const bucketList = computed(() => [...new Set([...buckets.value.map((b) => b.name), props.profile.bucket, ...extraBuckets.value, bucket.value])].sort())
const prefixKey = () => `lastPrefix:${props.profile.id}:${bucket.value}`

async function loadBuckets() {
  bucketsError.value = ''
  try { buckets.value = await api('buckets') } catch (e) { bucketsError.value = e.message }
}

async function switchBucket(name) {
  if (name === bucket.value) return
  switchingBucket.value = name
  try {
    bucket.value = await api('useBucket', name)
  } finally { switchingBucket.value = '' }
  prefs.set('lastBucket:' + props.profile.id, name)
  history.back = []
  history.fwd = []
  for (const k in thumbs) delete thumbs[k]
  go(prefs.get(prefixKey(), ''), false)
}

async function restoreBucket() {
  const saved = prefs.get('lastBucket:' + props.profile.id, null)
  if (saved && saved !== bucket.value) {
    try { bucket.value = await api('useBucket', saved) } catch { prefs.set('lastBucket:' + props.profile.id, null) }
  }
  go(prefs.get(prefixKey(), ''), false)
}

// ---------- Listing & navigation ----------
const prefix = ref('')
const history = reactive({ back: [], fwd: [] })
const folders = ref([])
const files = ref([])
const next = ref(null)
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')
const search = ref('')
const view = ref(prefs.get('view', 'list'))
const sort = ref(prefs.get('sort', { by: 'name', dir: 1 }))
watch(view, (v) => prefs.set('view', v))
watch(sort, (v) => prefs.set('sort', v), { deep: true })

const crumbs = computed(() => {
  const parts = prefix.value.split('/').filter(Boolean)
  return parts.map((name, i) => ({ name, prefix: parts.slice(0, i + 1).join('/') + '/' }))
})

const allRows = computed(() => [
  ...folders.value.map((key) => ({ key, name: baseName(key), folder: true, kind: 'folder' })),
  ...files.value.map((f) => ({ ...f, name: baseName(f.key), folder: false, kind: fileKind(f.key) })),
])
const rows = computed(() => {
  const q = search.value.trim().toLowerCase()
  const { by, dir } = sort.value
  const cmp = (a, b) =>
    by === 'size' ? (a.size ?? -1) - (b.size ?? -1)
      : by === 'modified' ? (a.modified ?? '').localeCompare(b.modified ?? '')
        : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  return allRows.value.filter((r) => !q || r.name.toLowerCase().includes(q)).sort((a, b) => (b.folder - a.folder) || dir * cmp(a, b))
})

let loadSeq = 0
async function load() {
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    const r = await api('list', { prefix: prefix.value })
    if (seq !== loadSeq) return
    folders.value = r.folders
    files.value = r.files
    next.value = r.next
    const keys = new Set([...r.folders, ...r.files.map((f) => f.key)])
    selected.value = new Set([...selected.value].filter((k) => keys.has(k)))
  } catch (e) {
    if (seq === loadSeq) error.value = e.message
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function loadMore() {
  if (!next.value || loadingMore.value || loading.value) return
  const seq = loadSeq
  loadingMore.value = true
  try {
    const r = await api('list', { prefix: prefix.value, token: next.value })
    if (seq !== loadSeq) return
    folders.value.push(...r.folders)
    files.value.push(...r.files)
    next.value = r.next
  } catch (e) { toast(e.message, 'error') } finally { loadingMore.value = false }
}

function go(p, record = true) {
  if (record && p !== prefix.value) { history.back.push(prefix.value); history.fwd = [] }
  prefix.value = p
  selected.value = new Set()
  cursor.value = null
  search.value = ''
  folders.value = []
  files.value = []
  next.value = null
  prefs.set(prefixKey(), p)
  load()
}
const goBack = () => { if (history.back.length) { history.fwd.push(prefix.value); go(history.back.pop(), false) } }
const goFwd = () => { if (history.fwd.length) { history.back.push(prefix.value); go(history.fwd.pop(), false) } }
const goUp = () => { if (prefix.value) go(crumbs.value.at(-2)?.prefix ?? '') }

function setSort(by) {
  sort.value = sort.value.by === by ? { by, dir: -sort.value.dir } : { by, dir: 1 }
}
const ariaSort = (by) => (sort.value.by !== by ? 'none' : sort.value.dir > 0 ? 'ascending' : 'descending')

// Infinite scroll
const sentinel = ref()
let observer
watch(sentinel, (el, old) => {
  if (old) observer?.unobserve(old)
  if (el) observer?.observe(el)
})

// ---------- Selection ----------
const selected = ref(new Set())
const cursor = ref(null) // index of last clicked/focused row
const selRows = computed(() => rows.value.filter((r) => selected.value.has(r.key)))
const single = computed(() => (selRows.value.length === 1 ? selRows.value[0] : null))

// Folder totals for the detail panel, computed on demand (lists every object below the prefix).
// Stale answers (selection changed meanwhile) are dropped.
const folderStats = ref(null) // { key, loading, files, size, error }
watch(() => (single.value?.folder ? `${bucket.value}\n${single.value.key}` : null), () => { folderStats.value = null })
async function calcFolder() {
  const k = single.value?.key
  if (!k) return
  folderStats.value = { key: k, loading: true }
  try {
    const s = await api('folderStats', k)
    if (folderStats.value?.key === k) folderStats.value = { key: k, ...s }
  } catch (e) {
    if (folderStats.value?.key === k) folderStats.value = { key: k, error: e.message }
  }
}
const allChecked = computed(() => rows.value.length > 0 && selRows.value.length === rows.value.length)

function clickRow(e, row, i) {
  const s = new Set(e.ctrlKey || e.metaKey ? selected.value : [])
  if (e.shiftKey && cursor.value != null) {
    const [a, b] = [cursor.value, i].sort((x, y) => x - y)
    rows.value.slice(a, b + 1).forEach((r) => s.add(r.key))
  } else if ((e.ctrlKey || e.metaKey) && s.has(row.key)) {
    s.delete(row.key)
    cursor.value = i
  } else {
    s.add(row.key)
    cursor.value = i
  }
  selected.value = s
}
function toggleRow(row, i) {
  const s = new Set(selected.value)
  s.has(row.key) ? s.delete(row.key) : s.add(row.key)
  selected.value = s
  cursor.value = i
}
function toggleAll() {
  selected.value = allChecked.value ? new Set() : new Set(rows.value.map((r) => r.key))
}
function moveCursor(d) {
  if (!rows.value.length) return
  const i = Math.min(rows.value.length - 1, Math.max(0, (cursor.value ?? -1) + d))
  cursor.value = i
  selected.value = new Set([rows.value[i].key])
  nextTick(() => document.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' }))
}

function open(row) {
  if (row.folder) go(row.key)
  else openPreview(row)
}

// ---------- Actions ----------
async function run(fn) {
  try { await fn() } catch (e) { toast(e.message, 'error') }
}

const confirmState = ref(null)
function confirm(opts) {
  return new Promise((resolve) => { confirmState.value = { ...opts, resolve } })
}
function answer(v) {
  confirmState.value?.resolve(v)
  confirmState.value = null
}

const download = (keys = [...selected.value]) => run(async () => {
  if (!keys.length) return
  const r = await api('download', keys)
  if (r) { toast(`Downloading ${r.count} file(s)…`, 'info'); showTransfers.value = true }
})

const remove = () => run(async () => {
  const list = selRows.value
  if (!list.length) return
  const one = list.length === 1 ? list[0] : null
  const ok = await confirm({
    title: one ? `Delete ${one.folder ? 'folder' : 'file'}?` : `Delete ${list.length} items?`,
    message: one
      ? `"${one.name}" will be permanently deleted${one.folder ? ' along with all its contents' : ''}. This cannot be undone.`
      : `${list.length} items will be permanently deleted. Folders are deleted with all their contents. This cannot be undone.`,
    confirmText: 'Delete',
    danger: true,
  })
  if (!ok) return
  deleting.value = true
  try {
    const n = await api('remove', list.map((r) => r.key))
    toast(`${n} object(s) deleted.`)
  } finally {
    deleting.value = false
    load()
  }
})
const deleting = ref(false)

// Name modal (new folder / rename)
const nameModal = ref(null)
const nameInput = ref()
function openMkdir() {
  nameModal.value = { mode: 'mkdir', title: 'New folder', label: 'Folder name', value: '', submit: 'Create folder', error: '', busy: false }
  nextTick(() => nameInput.value?.focus())
}
function openBucketModal() {
  nameModal.value = {
    mode: 'bucket', title: 'Open another bucket', label: 'Bucket name', value: '', submit: 'Open bucket', error: '', busy: false,
    help: 'The bucket must be on the same endpoint and accessible with this connection\'s credentials.',
  }
  nextTick(() => nameInput.value?.focus())
}
function openRename(row = single.value) {
  if (!row) return
  nameModal.value = { mode: 'rename', row, title: `Rename ${row.folder ? 'folder' : 'file'}`, label: 'New name', value: row.name, submit: 'Save', error: '', busy: false }
  nextTick(() => {
    const el = nameInput.value
    if (!el) return
    el.focus()
    const dot = row.folder ? -1 : row.name.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : row.name.length) // select name without extension
  })
}
async function submitName() {
  const m = nameModal.value
  const v = m.value.trim()
  if (m.mode === 'bucket') {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(v)) { m.error = 'Bucket name must be 3-63 characters: lowercase letters, digits, dots, or hyphens.'; return }
    m.busy = true
    try {
      await switchBucket(v)
      if (!buckets.value.some((b) => b.name === v)) {
        extraBuckets.value = [...new Set([...extraBuckets.value, v])]
        prefs.set('extraBuckets:' + props.profile.id, extraBuckets.value)
      }
      nameModal.value = null
      toast(`Bucket "${v}" opened.`)
    } catch (e) {
      m.error = e.message
    } finally { m.busy = false }
    return
  }
  if (!v || v.includes('/') || v === '.' || v === '..') { m.error = 'Name cannot be empty, ".", "..", or contain "/".'; return }
  if (m.mode === 'rename' && v === m.row.name) { nameModal.value = null; return }
  if (allRows.value.some((r) => r.name === v)) { m.error = 'An item with this name already exists in this folder.'; return }
  m.busy = true
  try {
    if (m.mode === 'mkdir') {
      await api('mkdir', prefix.value, v)
      toast(`Folder "${v}" created.`)
    } else {
      await api('rename', m.row.key, v)
      toast(`"${m.row.name}" renamed to "${v}".`)
    }
    nameModal.value = null
    load()
  } catch (e) {
    m.error = e.message
  } finally { m.busy = false }
}

// Share (presigned URL)
const EXPIRY = [[3600, '1 hour'], [86400, '1 day'], [259200, '3 days'], [604800, '7 days']]
const share = ref(null)
function openShare(row = single.value) {
  if (row && !row.folder) share.value = { row, expires: 86400, url: '', busy: false }
}
async function genShare() {
  const s = share.value
  s.busy = true
  try { s.url = await api('presign', s.row.key, s.expires) } catch (e) { toast(e.message, 'error') } finally { s.busy = false }
}
async function copy(text, msg = 'Copied to clipboard.') {
  try { await navigator.clipboard.writeText(text); toast(msg) } catch { toast('Failed to copy to clipboard.', 'error') }
}

// Preview
const preview = ref(null)
async function openPreview(row) {
  const p = reactive({ row, kind: PREVIEWABLE.has(row.kind) ? row.kind : null, loading: true, url: '', text: '', truncated: false, error: '' })
  preview.value = p
  try {
    if (['image', 'video', 'audio'].includes(p.kind)) p.url = await api('presign', row.key, 900)
    else if (p.kind === 'pdf') p.url = URL.createObjectURL(new Blob([await api('previewBytes', row.key)], { type: 'application/pdf' }))
    else if (p.kind === 'text') Object.assign(p, await api('previewText', row.key))
  } catch (e) {
    p.error = e.message
  } finally { p.loading = false }
}
function closePreview() {
  if (preview.value?.url.startsWith('blob:')) URL.revokeObjectURL(preview.value.url)
  preview.value = null
}

// Thumbnails in grid view (short-lived presigned URLs, images only)
const thumbs = reactive({})
watch([view, rows], () => {
  if (view.value !== 'grid') return
  for (const r of rows.value.slice(0, 300)) {
    if (r.kind !== 'image' || r.key in thumbs || r.size > 20 * 1024 * 1024) continue
    thumbs[r.key] = ''
    api('presign', r.key, 3600).then((u) => { thumbs[r.key] = u }).catch(() => {})
  }
})

// ---------- Upload & transfers ----------
const transfers = ref([])
const showTransfers = ref(true)
const transfersOpen = ref(true)
const activeTransfers = computed(() => transfers.value.filter((t) => t.status === 'running' || t.status === 'queued'))
let offTransfer
let reloadTimer

function onTransfer(t) {
  const i = transfers.value.findIndex((x) => x.id === t.id)
  if (i >= 0) transfers.value[i] = t
  else transfers.value.unshift(t)
  if (t.kind === 'upload' && t.status === 'done' && t.bucket === bucket.value && t.prefix === prefix.value) {
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(load, 600)
  }
}
const clearDone = () => { transfers.value = transfers.value.filter((t) => t.status !== 'done') }
const pct = (t) => (t.total ? Math.min(100, Math.round((t.loaded / t.total) * 100)) : 0)

const pickUpload = (dirs) => run(async () => {
  const paths = await api('pickUpload', dirs)
  if (paths.length) await upload(paths)
})
async function upload(paths) {
  const existing = new Set(allRows.value.map((r) => r.name))
  const conflicts = paths.map((p) => p.split('/').pop()).filter((n) => existing.has(n))
  if (conflicts.length) {
    const ok = await confirm({
      title: 'Overwrite existing items?',
      message: `${conflicts.length} item(s) with the same name already exist in this folder (${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? ', …' : ''}). The existing files will be overwritten.`,
      confirmText: 'Overwrite',
      danger: true,
    })
    if (!ok) return
  }
  const n = await api('upload', prefix.value, paths)
  toast(`${n} file(s) queued for upload.`, 'info')
  showTransfers.value = true
  transfersOpen.value = true
}

const dragDepth = ref(0)
const isFileDrag = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
function onDragEnter(e) { if (isFileDrag(e)) dragDepth.value++ }
function onDragLeave(e) { if (isFileDrag(e)) dragDepth.value = Math.max(0, dragDepth.value - 1) }
function onDrop(e) {
  dragDepth.value = 0
  const paths = [...e.dataTransfer.files].map((f) => window.genna.pathForFile(f)).filter(Boolean)
  if (paths.length) run(() => upload(paths))
}

// ---------- Context menu ----------
const menu = ref(null)
const menuEl = ref()
function openMenu(e, row, i) {
  if (row && !selected.value.has(row.key)) { selected.value = new Set([row.key]); cursor.value = i }
  if (!row) selected.value = new Set()
  menu.value = { x: Math.min(e.clientX, innerWidth - 240), y: Math.min(e.clientY, innerHeight - (row ? 330 : 170)), row }
  nextTick(() => menuEl.value?.querySelector('button')?.focus())
}
function menuAction(fn) { menu.value = null; fn() }
function menuKey(e) {
  const items = [...menuEl.value.querySelectorAll('button')]
  const i = items.indexOf(document.activeElement)
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus() }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus() }
}

// ---------- Keyboard shortcuts ----------
const searchEl = ref()
function onKey(e) {
  if (document.querySelector('dialog[open]')) return
  const k = e.key
  if (k === 'Escape') {
    if (menu.value) { menu.value = null; return }
    if (e.target === searchEl.value) { search.value = ''; searchEl.value.blur(); return }
    selected.value = new Set()
    return
  }
  if (menu.value) return
  if (e.ctrlKey && k.toLowerCase() === 'f') { e.preventDefault(); searchEl.value?.focus(); searchEl.value?.select(); return }
  if (k === 'F5' || (e.ctrlKey && k.toLowerCase() === 'r')) { e.preventDefault(); load(); return }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
  if ((k === 'Enter' || k === ' ') && e.target.closest('button')) return
  if (e.altKey && k === 'ArrowLeft') return goBack()
  if (e.altKey && k === 'ArrowRight') return goFwd()
  if (e.ctrlKey && k.toLowerCase() === 'a') { e.preventDefault(); selected.value = new Set(rows.value.map((r) => r.key)); return }
  if (e.ctrlKey && k.toLowerCase() === 'u') { e.preventDefault(); return pickUpload(false) }
  if (e.ctrlKey && e.shiftKey && k.toLowerCase() === 'n') { e.preventDefault(); return openMkdir() }
  switch (k) {
    case 'Delete': return remove()
    case 'F2': return openRename()
    case 'Backspace': e.preventDefault(); return goUp()
    case 'Enter': return single.value && open(single.value)
    case 'ArrowDown': case 'ArrowRight': e.preventDefault(); return moveCursor(1)
    case 'ArrowUp': case 'ArrowLeft': e.preventDefault(); return moveCursor(-1)
  }
}
const closeMenu = () => { menu.value = null }

// ---------- Sidebar: switch connection ----------
const profiles = ref([])
const switching = ref('')
async function switchTo(p) {
  if (p.id === props.profile.id) return
  if (activeTransfers.value.length && !(await confirm({ title: 'Switch connection?', message: 'Running transfers will be cancelled.', confirmText: 'Switch', danger: true }))) return
  switching.value = p.id
  try { emit('switch', await api('open', p.id)) } catch (e) { toast(e.message, 'error') } finally { switching.value = '' }
}
async function disconnect() {
  if (activeTransfers.value.length && !(await confirm({ title: 'Disconnect?', message: 'Running transfers will be cancelled.', confirmText: 'Disconnect', danger: true }))) return
  emit('disconnect')
}

onMounted(() => {
  observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadMore(), { rootMargin: '200px' })
  if (sentinel.value) observer.observe(sentinel.value)
  offTransfer = window.genna.onTransfer(onTransfer)
  addEventListener('keydown', onKey)
  addEventListener('click', closeMenu)
  addEventListener('blur', closeMenu)
  addEventListener('resize', closeMenu)
  api('profiles').then((p) => { profiles.value = p }).catch(() => {})
  loadBuckets()
  restoreBucket()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  offTransfer?.()
  clearTimeout(reloadTimer)
  removeEventListener('keydown', onKey)
  removeEventListener('click', closeMenu)
  removeEventListener('blur', closeMenu)
  removeEventListener('resize', closeMenu)
})

const host = computed(() => { try { return new URL(props.profile.endpoint).host } catch { return props.profile.endpoint } })
const THEME_ICON = { system: 'monitor', light: 'sun', dark: 'moon' }
const THEME_LABEL = { system: 'Theme: follow system', light: 'Theme: light', dark: 'Theme: dark' }
const STATUS = { queued: 'Queued', running: '', done: 'Done', error: 'Failed', cancelled: 'Cancelled' }
const SHORTCUTS = [
  ['Enter', 'Open folder / preview'], ['Backspace', 'Go up one folder'], ['Alt + ← / →', 'Back / forward'],
  ['↑ / ↓', 'Move selection'], ['Ctrl + A', 'Select all'], ['Ctrl + F', 'Search this folder'],
  ['Ctrl + U', 'Upload files'], ['Ctrl + Shift + N', 'New folder'], ['F2', 'Rename'],
  ['Delete', 'Delete'], ['F5', 'Reload'], ['Esc', 'Clear selection'],
]
const showShortcuts = ref(false)
const showAbout = ref(false)
</script>

<template>
  <div class="layout">
    <!-- Sidebar -->
    <aside class="sidebar" aria-label="Connection navigation">
      <div class="side-brand">
        <img :src="logo" alt="" width="28" height="28" />
        <strong>Genna S3 Browser</strong>
      </div>

      <div class="side-label">Connections</div>
      <nav class="side-list">
        <button v-for="p in profiles" :key="p.id" class="side-item" :class="{ active: p.id === profile.id }"
          :aria-current="p.id === profile.id ? 'true' : undefined" @click="switchTo(p)">
          <span v-if="switching === p.id" class="spinner" />
          <Icon v-else name="database" />
          <span class="ellipsis">
            <span class="ellipsis block">{{ p.name }}</span>
            <span class="small muted ellipsis block">{{ p.bucket }}</span>
          </span>
        </button>
      </nav>

      <div class="side-label row">
        <span class="spacer">Bucket</span>
        <button class="btn subtle sm icon" title="Reload bucket list" aria-label="Reload bucket list" @click="loadBuckets"><Icon name="refresh" :size="12" /></button>
      </div>
      <nav class="side-list" aria-label="Bucket">
        <button v-for="b in bucketList" :key="b" class="side-item" :class="{ active: b === bucket }"
          :aria-current="b === bucket ? 'true' : undefined" :disabled="!!switchingBucket" @click="run(() => switchBucket(b))">
          <span v-if="switchingBucket === b" class="spinner" />
          <Icon v-else name="bucket" />
          <span class="ellipsis grow" :title="b">{{ b }}</span>
          <span v-if="b === profile.bucket" class="lozenge" title="Default bucket of this connection">default</span>
        </button>
        <p v-if="bucketsError" class="small muted side-note" :title="bucketsError">Could not load the bucket list. Open a bucket by name.</p>
        <button class="side-item" @click="openBucketModal"><Icon name="plus" /> Open another bucket…</button>
      </nav>

      <div class="spacer" />
      <div class="side-conn small">
        <div class="muted">Endpoint</div>
        <div class="ellipsis selectable" :title="profile.endpoint">{{ host }}</div>
        <div class="muted" style="margin-top: 4px">Region · Access Key</div>
        <div class="ellipsis">{{ profile.region }} · {{ profile.accessKeyMasked }}</div>
      </div>
      <div class="side-foot">
        <button class="btn subtle icon" :title="THEME_LABEL[theme]" :aria-label="THEME_LABEL[theme]" @click="emit('toggle-theme')"><Icon :name="THEME_ICON[theme]" /></button>
        <button class="btn subtle icon" title="Keyboard shortcuts" aria-label="Keyboard shortcuts" @click="showShortcuts = true"><Icon name="keyboard" /></button>
        <button class="btn subtle icon" title="About" aria-label="About" @click="showAbout = true"><Icon name="info" /></button>
        <span class="spacer" />
        <button class="btn subtle" @click="disconnect"><Icon name="logout" /> Manage connections</button>
      </div>
    </aside>

    <!-- Main -->
    <main class="main" @dragenter.prevent="onDragEnter" @dragover.prevent @dragleave="onDragLeave" @drop.prevent="onDrop">
      <header class="topbar">
        <div class="row nav">
          <button class="btn subtle icon" :disabled="!history.back.length" title="Back (Alt+←)" aria-label="Back" @click="goBack"><Icon name="chevron-left" /></button>
          <button class="btn subtle icon" :disabled="!history.fwd.length" title="Forward (Alt+→)" aria-label="Forward" @click="goFwd"><Icon name="chevron-right" /></button>
          <button class="btn subtle icon" :disabled="!prefix" title="Up one folder (Backspace)" aria-label="Up one folder" @click="goUp"><Icon name="arrow-up" /></button>
        </div>
        <nav class="crumbs ellipsis" aria-label="Breadcrumb">
          <ol>
            <li><button class="crumb" :aria-current="!prefix ? 'page' : undefined" @click="go('')"><Icon name="bucket" :size="14" /> {{ bucket }}</button></li>
            <li v-for="(c, i) in crumbs" :key="c.prefix">
              <span class="sep" aria-hidden="true">/</span>
              <button class="crumb" :aria-current="i === crumbs.length - 1 ? 'page' : undefined" @click="go(c.prefix)">{{ c.name }}</button>
            </li>
          </ol>
        </nav>
        <div class="input search">
          <Icon name="search" />
          <input ref="searchEl" v-model="search" type="search" placeholder="Search this folder" aria-label="Search this folder" spellcheck="false" />
        </div>
      </header>

      <div class="toolbar" role="toolbar" aria-label="File actions">
        <template v-if="selRows.length">
          <span class="sel-count">{{ selRows.length }} selected</span>
          <button class="btn" @click="download()"><Icon name="download" /> Download</button>
          <button v-if="single && !single.folder" class="btn" @click="openShare()"><Icon name="link" /> Share</button>
          <button v-if="single" class="btn" @click="openRename()"><Icon name="edit" /> Rename</button>
          <button class="btn" :disabled="deleting" @click="remove"><span v-if="deleting" class="spinner" /><Icon v-else name="trash" /> Delete</button>
          <button class="btn subtle icon" title="Clear selection (Esc)" aria-label="Clear selection" @click="selected = new Set()"><Icon name="close" /></button>
        </template>
        <template v-else>
          <button class="btn primary" @click="pickUpload(false)"><Icon name="upload" /> Upload files</button>
          <button class="btn" @click="pickUpload(true)"><Icon name="folder" /> Upload folder</button>
          <button class="btn" @click="openMkdir"><Icon name="folder-plus" /> New folder</button>
        </template>
        <span class="spacer" />
        <span class="muted small nowrap" aria-live="polite">{{ rows.length }} items{{ next ? '+' : '' }}</span>
        <div class="seg" role="group" aria-label="View mode">
          <button class="btn sm icon" :class="view === 'list' ? 'selected' : 'subtle'" :aria-pressed="view === 'list'" title="List view" aria-label="List view" @click="view = 'list'"><Icon name="list" /></button>
          <button class="btn sm icon" :class="view === 'grid' ? 'selected' : 'subtle'" :aria-pressed="view === 'grid'" title="Grid view" aria-label="Grid view" @click="view = 'grid'"><Icon name="grid" /></button>
        </div>
        <button class="btn subtle icon" title="Reload (F5)" aria-label="Reload" :disabled="loading" @click="load"><Icon name="refresh" /></button>
      </div>

      <div class="content" @contextmenu.prevent="openMenu($event, null)" @click.self="selected = new Set()">
        <!-- Error -->
        <div v-if="error" class="empty" role="alert">
          <div class="art"><Icon name="alert" :size="32" /></div>
          <h3>Failed to load folder contents</h3>
          <p>{{ error }}</p>
          <button class="btn primary" @click="load"><Icon name="refresh" /> Try again</button>
        </div>

        <!-- Loading skeleton -->
        <div v-else-if="loading && !allRows.length" class="skeletons" aria-busy="true" aria-label="Loading">
          <div v-for="i in 8" :key="i" class="sk-row">
            <div class="skeleton" style="width: 20px; height: 20px" />
            <div class="skeleton" :style="{ width: 120 + ((i * 53) % 200) + 'px', height: '12px' }" />
            <span class="spacer" />
            <div class="skeleton" style="width: 60px; height: 12px" />
            <div class="skeleton" style="width: 120px; height: 12px" />
          </div>
        </div>

        <!-- Empty -->
        <div v-else-if="!rows.length" class="empty" @click.self="selected = new Set()">
          <div class="art"><Icon :name="search ? 'search' : 'folder'" :size="32" /></div>
          <template v-if="search">
            <h3>No results</h3>
            <p>No items in this folder match "{{ search }}".</p>
            <button class="btn" @click="search = ''">Clear search</button>
          </template>
          <template v-else>
            <h3>This folder is empty</h3>
            <p>Drag files or folders here, or use the upload button.</p>
            <div class="row">
              <button class="btn primary" @click="pickUpload(false)"><Icon name="upload" /> Upload files</button>
              <button class="btn" @click="openMkdir"><Icon name="folder-plus" /> New folder</button>
            </div>
          </template>
        </div>

        <!-- List view -->
        <table v-else-if="view === 'list'" class="table" role="grid" aria-multiselectable="true" :aria-busy="loading">
          <thead>
            <tr>
              <th class="c-check"><input type="checkbox" :checked="allChecked" :indeterminate="selRows.length > 0 && !allChecked" aria-label="Select all" @change="toggleAll" /></th>
              <th v-for="c in [['name', 'Name'], ['size', 'Size'], ['kind', 'Type'], ['modified', 'Modified']]" :key="c[0]" :class="'c-' + c[0]" :aria-sort="c[0] === 'kind' ? undefined : ariaSort(c[0])">
                <button v-if="c[0] !== 'kind'" class="th-btn" @click="setSort(c[0])">
                  {{ c[1] }} <Icon v-if="sort.by === c[0]" :name="sort.dir > 0 ? 'sort-asc' : 'sort-desc'" :size="12" />
                </button>
                <span v-else>{{ c[1] }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in rows" :key="r.key" :data-index="i" :class="{ sel: selected.has(r.key), cursor: cursor === i }"
              :aria-selected="selected.has(r.key)" @click="clickRow($event, r, i)" @dblclick="open(r)" @contextmenu.prevent.stop="openMenu($event, r, i)">
              <td class="c-check" @click.stop><input type="checkbox" :checked="selected.has(r.key)" :aria-label="`Select ${r.name}`" @change="toggleRow(r, i)" /></td>
              <td class="c-name">
                <span class="name-cell">
                  <span class="ficon" :class="'k-' + r.kind"><Icon :name="r.kind" :size="18" /></span>
                  <span class="ellipsis" :title="r.name">{{ r.name }}</span>
                </span>
              </td>
              <td class="c-size muted">{{ r.folder ? '—' : formatSize(r.size) }}</td>
              <td class="c-kind muted">{{ KIND_LABEL[r.kind] }}</td>
              <td class="c-modified muted">{{ formatDate(r.modified) }}</td>
            </tr>
          </tbody>
        </table>

        <!-- Grid view -->
        <ul v-else class="grid" role="listbox" aria-multiselectable="true" aria-label="Folder contents">
          <li v-for="(r, i) in rows" :key="r.key" :data-index="i" class="tile" :class="{ sel: selected.has(r.key), cursor: cursor === i }"
            role="option" :aria-selected="selected.has(r.key)" @click="clickRow($event, r, i)" @dblclick="open(r)" @contextmenu.prevent.stop="openMenu($event, r, i)">
            <div class="thumb" :class="'k-' + r.kind">
              <img v-if="thumbs[r.key]" :src="thumbs[r.key]" alt="" loading="lazy" @error="thumbs[r.key] = ''" />
              <Icon v-else :name="r.kind" :size="40" />
            </div>
            <div class="tile-name ellipsis" :title="r.name">{{ r.name }}</div>
            <div class="small muted">{{ r.folder ? 'Folder' : formatSize(r.size) }}</div>
          </li>
        </ul>

        <div v-if="next" ref="sentinel" class="more">
          <button class="btn subtle" :disabled="loadingMore" @click="loadMore"><span v-if="loadingMore" class="spinner" /> Load more</button>
        </div>

        <div v-if="dragDepth" class="dropzone" aria-hidden="true">
          <div class="drop-card">
            <Icon name="upload" :size="32" />
            <h3>Drop to upload</h3>
            <p class="muted">to /{{ prefix }}</p>
          </div>
        </div>
      </div>
    </main>

    <!-- Detail panel -->
    <aside v-if="single" class="detail" aria-label="Item details">
      <div class="detail-thumb" :class="'k-' + single.kind">
        <img v-if="thumbs[single.key]" :src="thumbs[single.key]" alt="" />
        <Icon v-else :name="single.kind" :size="48" />
      </div>
      <h3 class="selectable detail-name">{{ single.name }}</h3>
      <dl>
        <dt>Type</dt><dd>{{ KIND_LABEL[single.kind] }}</dd>
        <template v-if="!single.folder">
          <dt>Size</dt><dd>{{ formatSize(single.size) }}</dd>
          <dt>Modified</dt><dd>{{ formatDate(single.modified) }}</dd>
        </template>
        <template v-else>
          <dt>Size</dt>
          <dd v-if="!folderStats"><button class="btn sm" @click="calcFolder">Calculate size</button></dd>
          <dd v-else-if="folderStats.loading"><span class="spinner" /> Calculating…</dd>
          <dd v-else-if="folderStats.error" class="err small">{{ folderStats.error }}</dd>
          <dd v-else>{{ formatSize(folderStats.size) }}</dd>
          <template v-if="folderStats && !folderStats.loading && !folderStats.error">
            <dt>Files</dt><dd>{{ folderStats.files.toLocaleString() }}</dd>
          </template>
        </template>
        <dt>Path</dt><dd class="selectable mono small break">{{ bucket }}/{{ single.key }}</dd>
        <dt>Key</dt><dd class="selectable mono small break">{{ single.key }}</dd>
      </dl>
      <div class="detail-actions">
        <button class="btn" @click="open(single)"><Icon :name="single.folder ? 'folder' : 'eye'" /> {{ single.folder ? 'Open' : 'Preview' }}</button>
        <button class="btn" @click="download([single.key])"><Icon name="download" /> Download</button>
        <button v-if="!single.folder" class="btn" @click="openShare()"><Icon name="link" /> Share</button>
        <button class="btn" @click="copy(single.key, 'Path copied.')"><Icon name="copy" /> Copy path</button>
      </div>
    </aside>

    <!-- Context menu -->
    <ul v-if="menu" ref="menuEl" class="menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop @keydown="menuKey">
      <template v-if="menu.row">
        <li v-if="single"><button role="menuitem" @click="menuAction(() => open(single))"><Icon :name="single.folder ? 'folder' : 'eye'" /> {{ single.folder ? 'Open' : 'Preview' }} <kbd>Enter</kbd></button></li>
        <li><button role="menuitem" @click="menuAction(() => download())"><Icon name="download" /> Download</button></li>
        <li v-if="single && !single.folder"><button role="menuitem" @click="menuAction(() => openShare())"><Icon name="link" /> Share link</button></li>
        <li v-if="single"><button role="menuitem" @click="menuAction(() => copy(single.key, 'Path copied.'))"><Icon name="copy" /> Copy path</button></li>
        <li v-if="single"><button role="menuitem" @click="menuAction(() => openRename())"><Icon name="edit" /> Rename <kbd>F2</kbd></button></li>
        <li><hr /></li>
        <li><button role="menuitem" class="danger" @click="menuAction(remove)"><Icon name="trash" /> Delete <kbd>Del</kbd></button></li>
      </template>
      <template v-else>
        <li><button role="menuitem" @click="menuAction(() => pickUpload(false))"><Icon name="upload" /> Upload files <kbd>Ctrl+U</kbd></button></li>
        <li><button role="menuitem" @click="menuAction(() => pickUpload(true))"><Icon name="folder" /> Upload folder</button></li>
        <li><button role="menuitem" @click="menuAction(openMkdir)"><Icon name="folder-plus" /> New folder</button></li>
        <li><hr /></li>
        <li><button role="menuitem" @click="menuAction(load)"><Icon name="refresh" /> Reload <kbd>F5</kbd></button></li>
      </template>
    </ul>

    <!-- Transfers panel -->
    <section v-if="showTransfers && transfers.length" class="transfers" aria-label="Transfer">
      <header class="tr-head">
        <button class="th-btn grow" :aria-expanded="transfersOpen" @click="transfersOpen = !transfersOpen">
          <span v-if="activeTransfers.length" class="spinner" />
          <Icon v-else name="check-circle" />
          <strong>{{ activeTransfers.length ? `${activeTransfers.length} transfer(s) running` : 'Transfers complete' }}</strong>
          <Icon :name="transfersOpen ? 'chevron-down' : 'arrow-up'" :size="14" />
        </button>
        <button class="btn subtle sm" @click="clearDone">Clear</button>
        <button class="btn subtle sm icon" aria-label="Close transfers panel" :disabled="!!activeTransfers.length" @click="showTransfers = false; clearDone()"><Icon name="close" :size="14" /></button>
      </header>
      <ul v-if="transfersOpen" class="tr-list">
        <li v-for="t in transfers" :key="t.id" class="tr-item">
          <Icon :name="t.kind" :size="16" class="muted" />
          <div class="tr-body">
            <div class="row">
              <span class="ellipsis grow" :title="t.name">{{ t.name }}</span>
              <span class="small" :class="{ muted: t.status !== 'error', err: t.status === 'error' }">
                {{ t.status === 'running' ? (t.total ? pct(t) + '%' : formatSize(t.loaded)) : STATUS[t.status] }}
              </span>
            </div>
            <div class="progress" :class="{ done: t.status === 'done', error: t.status === 'error', indeterminate: t.status === 'running' && !t.total }">
              <div :style="{ width: (t.status === 'done' ? 100 : pct(t)) + '%' }" />
            </div>
            <div v-if="t.error" class="small err">{{ t.error }}</div>
          </div>
          <button v-if="t.status === 'running' || t.status === 'queued'" class="btn subtle sm icon" :aria-label="`Cancel ${t.name}`" title="Cancel" @click="api('cancelTransfer', t.id)"><Icon name="close" :size="14" /></button>
          <button v-else-if="t.status === 'error' || t.status === 'cancelled'" class="btn subtle sm icon" :aria-label="`Retry ${t.name}`" title="Retry" @click="api('retryTransfer', t.id)"><Icon name="refresh" :size="14" /></button>
        </li>
      </ul>
    </section>

    <!-- Modals -->
    <Modal :open="!!confirmState" :title="confirmState?.title" width="440px" @close="answer(false)">
      <p>{{ confirmState?.message }}</p>
      <template #footer>
        <button class="btn subtle" @click="answer(false)">Cancel</button>
        <button class="btn" :class="confirmState?.danger ? 'danger' : 'primary'" @click="answer(true)">{{ confirmState?.confirmText ?? 'OK' }}</button>
      </template>
    </Modal>

    <Modal :open="!!nameModal" :title="nameModal?.title" width="440px" @close="nameModal = null">
      <form v-if="nameModal" id="name-form" class="field" novalidate @submit.prevent="submitName">
        <label for="name-input">{{ nameModal.label }}</label>
        <div class="input" :class="{ invalid: nameModal.error }">
          <input id="name-input" ref="nameInput" v-model="nameModal.value" maxlength="255" spellcheck="false" autocomplete="off"
            :aria-invalid="!!nameModal.error" aria-describedby="name-error" @input="nameModal.error = ''" />
        </div>
        <span v-if="nameModal.error" id="name-error" class="error"><Icon name="error" :size="12" /> {{ nameModal.error }}</span>
        <span v-else-if="nameModal.help" class="help">{{ nameModal.help }}</span>
      </form>
      <template #footer>
        <button class="btn subtle" @click="nameModal = null">Cancel</button>
        <button class="btn primary" type="submit" form="name-form" :disabled="nameModal?.busy"><span v-if="nameModal?.busy" class="spinner" /> {{ nameModal?.submit }}</button>
      </template>
    </Modal>

    <Modal :open="!!share" title="Share link" width="520px" @close="share = null">
      <template v-if="share">
        <p>Create a temporary link for <strong>{{ share.row.name }}</strong>. Anyone with the link can download the file until it expires.</p>
        <div class="field">
          <label for="expiry">Expires in</label>
          <div class="input">
            <select id="expiry" v-model.number="share.expires" @change="share.url = ''">
              <option v-for="[s, l] in EXPIRY" :key="s" :value="s">{{ l }}</option>
            </select>
          </div>
        </div>
        <div v-if="share.url" class="field">
          <label for="share-url">Link</label>
          <div class="input">
            <input id="share-url" :value="share.url" readonly @focus="$event.target.select()" />
            <button class="btn sm" @click="copy(share.url, 'Link copied.')"><Icon name="copy" :size="14" /> Copy</button>
          </div>
        </div>
      </template>
      <template #footer>
        <button class="btn subtle" @click="share = null">Close</button>
        <button class="btn primary" :disabled="share?.busy" @click="genShare"><span v-if="share?.busy" class="spinner" /><Icon v-else name="link" /> {{ share?.url ? 'Regenerate' : 'Create link' }}</button>
      </template>
    </Modal>

    <Modal :open="!!preview" :title="preview?.row.name" width="min(1000px, 90vw)" @close="closePreview">
      <template v-if="preview">
        <div class="preview">
          <div v-if="preview.loading" class="spinner big" aria-label="Loading preview" />
          <div v-else-if="preview.error" class="empty"><div class="art"><Icon name="alert" :size="32" /></div><p>{{ preview.error }}</p></div>
          <div v-else-if="!preview.kind" class="empty">
            <div class="art"><Icon :name="preview.row.kind" :size="32" /></div>
            <h3>Preview unavailable</h3>
            <p>This file type cannot be previewed yet. Download the file to open it.</p>
          </div>
          <img v-else-if="preview.kind === 'image'" :src="preview.url" :alt="preview.row.name" />
          <video v-else-if="preview.kind === 'video'" :src="preview.url" controls />
          <audio v-else-if="preview.kind === 'audio'" :src="preview.url" controls />
          <iframe v-else-if="preview.kind === 'pdf'" :src="preview.url" title="PDF preview" />
          <pre v-else-if="preview.kind === 'text'" class="text">{{ preview.text }}</pre>
        </div>
        <p v-if="preview.truncated" class="small muted">Only the first 256 KB is shown.</p>
      </template>
      <template #footer>
        <span class="muted small spacer">{{ formatSize(preview?.row.size) }} · {{ formatDate(preview?.row.modified) }}</span>
        <button class="btn subtle" @click="closePreview">Close</button>
        <button class="btn primary" @click="download([preview.row.key])"><Icon name="download" /> Download</button>
      </template>
    </Modal>

    <Modal :open="showShortcuts" title="Keyboard shortcuts" width="440px" @close="showShortcuts = false">
      <dl class="shortcuts">
        <template v-for="[k, d] in SHORTCUTS" :key="k"><dt><kbd>{{ k }}</kbd></dt><dd>{{ d }}</dd></template>
      </dl>
    </Modal>

    <About :open="showAbout" @close="showAbout = false" />
  </div>
</template>

<style scoped>
.layout { display: flex; height: 100%; }
.block { display: block; }
.grow { flex: 1; min-width: 0; }
.err { color: var(--ds-text-danger); }
.break { word-break: break-all; }

/* Sidebar */
.sidebar { width: 248px; flex: none; display: flex; flex-direction: column; gap: 4px; padding: 16px 8px; background: var(--ds-surface-sunken); border-right: 1px solid var(--ds-border); }
.side-brand { display: flex; align-items: center; gap: 10px; padding: 0 8px 16px; font-size: 15px; }
.side-label { padding: 8px 8px 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .02em; color: var(--ds-text-subtlest); }
.side-list { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; flex: 0 1 auto; }
.side-note { padding: 4px 8px; }
.side-item:disabled { cursor: progress; }
.side-item { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border: 0; border-radius: var(--ds-radius); background: none; color: var(--ds-text-subtle); font: inherit; text-align: left; cursor: pointer; min-width: 0; }
.side-item:hover { background: var(--ds-background-neutral-subtle-hovered); }
.side-item.active { background: var(--ds-background-selected); color: var(--ds-text-brand); box-shadow: inset 3px 0 var(--ds-text-brand); }
.side-conn { margin: 8px; padding: 12px; border-radius: var(--ds-radius-lg); background: var(--ds-background-neutral); }
.side-foot { display: flex; align-items: center; gap: 4px; padding: 0 4px; }

/* Main */
.main { flex: 1; min-width: 0; display: flex; flex-direction: column; position: relative; }
.topbar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--ds-border); }
.nav { gap: 2px; }
.crumbs { flex: 1; }
.crumbs ol { display: flex; align-items: center; list-style: none; margin: 0; padding: 0; min-width: 0; }
.crumbs li { display: flex; align-items: center; min-width: 0; }
.crumbs li:last-child .crumb { color: var(--ds-text); font-weight: 600; }
.crumb { display: inline-flex; align-items: center; gap: 6px; padding: 4px 6px; border: 0; border-radius: var(--ds-radius); background: none; font: inherit; color: var(--ds-text-subtle); cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
.crumb:hover { background: var(--ds-background-neutral-subtle-hovered); text-decoration: underline; }
.sep { color: var(--ds-text-subtlest); padding: 0 2px; }
.search { width: 260px; height: 32px; }
.toolbar { display: flex; align-items: center; gap: 8px; padding: 8px 16px; min-height: 48px; border-bottom: 1px solid var(--ds-border); }
.nowrap { white-space: nowrap; }
.sel-count { white-space: nowrap; font-weight: 600; color: var(--ds-text-brand); padding-right: 4px; }
.seg { display: flex; gap: 2px; padding: 2px; border-radius: var(--ds-radius); background: var(--ds-background-neutral); }
.content { flex: 1; overflow: auto; position: relative; }

/* Table */
.table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.table th { position: sticky; top: 0; z-index: 1; height: 36px; padding: 0 8px; text-align: left; font-size: 12px; font-weight: 653; color: var(--ds-text-subtlest); background: var(--ds-surface); border-bottom: 2px solid var(--ds-border); }
.table td { height: 40px; padding: 0 8px; border-bottom: 1px solid var(--ds-border); }
.table tbody tr { cursor: default; }
.table tbody tr:hover { background: var(--ds-background-neutral-subtle-hovered); }
.table tbody tr.sel { background: var(--ds-background-selected); }
.table tbody tr.sel:hover { background: var(--ds-background-selected-hovered); }
.table tbody tr.cursor { box-shadow: inset 2px 0 var(--ds-border-focused); }
.c-check { width: 40px; text-align: center !important; padding-left: 16px !important; }
.c-size { width: 110px; }
.c-kind { width: 110px; }
.c-modified { width: 190px; }
.th-btn { display: inline-flex; align-items: center; gap: 6px; padding: 4px; margin: 0 -4px; border: 0; border-radius: var(--ds-radius); background: none; font: inherit; color: inherit; cursor: pointer; }
.th-btn:hover { background: var(--ds-background-neutral-subtle-hovered); color: var(--ds-text); }
.name-cell { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ficon { display: grid; place-items: center; flex: none; }

/* File-kind colors */
.k-folder { color: #E2B203; }
.k-image { color: #22A06B; }
.k-video { color: #E774BB; }
.k-audio { color: #8F7EE7; }
.k-pdf { color: #E2483D; }
.k-text { color: var(--ds-text-subtle); }
.k-doc { color: #1D7AFC; }
.k-archive { color: #A54800; }
.k-file { color: var(--ds-text-subtlest); }

/* Grid */
.grid { list-style: none; margin: 0; padding: 16px; display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 12px; }
.tile { display: flex; flex-direction: column; gap: 4px; padding: 8px; border-radius: var(--ds-radius-lg); border: 1px solid transparent; cursor: default; min-width: 0; }
.tile:hover { background: var(--ds-background-neutral-subtle-hovered); }
.tile.sel { background: var(--ds-background-selected); border-color: var(--ds-border-focused); }
.thumb { display: grid; place-items: center; aspect-ratio: 4 / 3; border-radius: var(--ds-radius); background: var(--ds-background-neutral); overflow: hidden; margin-bottom: 4px; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.tile-name { font-weight: 500; }

.skeletons { padding: 8px 16px; }
.sk-row { display: flex; align-items: center; gap: 12px; height: 40px; border-bottom: 1px solid var(--ds-border); }
.more { display: flex; justify-content: center; padding: 16px; }

.dropzone { position: absolute; inset: 8px; z-index: 5; display: grid; place-items: center; border: 2px dashed var(--ds-border-focused); border-radius: var(--ds-radius-lg); background: color-mix(in srgb, var(--ds-background-selected) 85%, transparent); pointer-events: none; }
.drop-card { display: flex; flex-direction: column; align-items: center; gap: 8px; color: var(--ds-text-brand); }

/* Detail panel */
.detail { width: 280px; flex: none; padding: 16px; display: flex; flex-direction: column; gap: 16px; border-left: 1px solid var(--ds-border); overflow: auto; }
.detail-thumb { display: grid; place-items: center; aspect-ratio: 4 / 3; border-radius: var(--ds-radius-lg); background: var(--ds-background-neutral); overflow: hidden; }
.detail-thumb img { width: 100%; height: 100%; object-fit: contain; }
.detail-name { word-break: break-word; }
.detail dl { display: grid; grid-template-columns: 64px 1fr; gap: 8px 12px; margin: 0; }
.detail dt { color: var(--ds-text-subtlest); font-size: 12px; }
.detail dd { margin: 0; }
.detail-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
@media (max-width: 1180px) { .detail { display: none; } }

/* Transfers */
.transfers { position: fixed; right: 24px; bottom: 24px; z-index: 50; width: 400px; max-height: 420px; display: flex; flex-direction: column; border-radius: var(--ds-radius-lg); background: var(--ds-surface-overlay); box-shadow: var(--ds-shadow-overlay); }
.tr-head { display: flex; align-items: center; gap: 4px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--ds-border); }
.tr-head .th-btn { gap: 8px; margin: 0; padding: 4px 6px; }
.tr-list { list-style: none; margin: 0; padding: 4px 0; overflow: auto; }
.tr-item { display: flex; align-items: center; gap: 10px; padding: 8px 12px; }
.tr-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }

/* Preview */
.preview { display: grid; place-items: center; min-height: 240px; max-height: 70vh; background: var(--ds-surface-sunken); border-radius: var(--ds-radius); overflow: auto; }
.preview img, .preview video { max-width: 100%; max-height: 70vh; object-fit: contain; }
.preview iframe { width: 100%; height: 70vh; border: 0; }
.preview .text { align-self: stretch; justify-self: stretch; margin: 0; padding: 16px; font: 13px/20px var(--ds-font-mono); white-space: pre-wrap; word-break: break-word; }
.spinner.big { width: 32px; height: 32px; border-width: 3px; color: var(--ds-text-brand); }

.shortcuts { display: grid; grid-template-columns: auto 1fr; gap: 10px 16px; margin: 0 0 8px; align-items: center; }
.shortcuts dd { margin: 0; }
kbd { display: inline-block; padding: 1px 6px; border-radius: var(--ds-radius); border: 1px solid var(--ds-border); background: var(--ds-background-neutral); font: 12px/18px var(--ds-font); white-space: nowrap; }
</style>
