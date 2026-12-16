const { app, BrowserWindow, ipcMain, dialog, safeStorage, session, Menu, nativeTheme } = require('electron')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { pipeline } = require('node:stream/promises')
const {
  S3Client, ListBucketsCommand, ListObjectsV2Command, PutObjectCommand, DeleteObjectCommand,
  CopyObjectCommand, GetObjectCommand, HeadObjectCommand,
} = require('@aws-sdk/client-s3')
const { Upload } = require('@aws-sdk/lib-storage')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const U = require('./util')

const DEV_URL = !app.isPackaged && process.env.VITE_DEV_SERVER_URL
const INDEX = path.join(__dirname, '../dist/index.html')
const APP_URL = DEV_URL || pathToFileURL(INDEX).href

let win = null

// ---------- Credential storage (safeStorage = libsecret / GNOME Keyring on Ubuntu) ----------

const storeFile = () => path.join(app.getPath('userData'), 'profiles.bin')
let profiles = null

function secureStatus() {
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os'
  // basic_text = Chromium's hardcoded-key fallback, which is effectively plaintext. Refuse it.
  const available = safeStorage.isEncryptionAvailable() && !['basic_text', 'unknown'].includes(backend)
  return { available, backend }
}

function getProfiles() {
  if (profiles) return profiles
  profiles = []
  if (!secureStatus().available) return profiles
  try {
    profiles = JSON.parse(safeStorage.decryptString(fs.readFileSync(storeFile())))
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Failed to read saved profiles:', err.name)
  }
  return profiles
}

// Without a secure keyring, profiles live only in memory for this session. Never fall back to plaintext.
function persist() {
  if (!secureStatus().available) return
  const tmp = storeFile() + '.tmp'
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(profiles)), { mode: 0o600 })
  fs.renameSync(tmp, storeFile())
}

const publicProfile = (p) => ({
  id: p.id, name: p.name, endpoint: p.endpoint, region: p.region, bucket: p.bucket,
  accessKeyId: p.accessKeyId, accessKeyMasked: U.maskKey(p.accessKeyId),
})

// ---------- S3 ----------

function makeClient(p) {
  return new S3Client({
    endpoint: p.endpoint,
    region: p.region,
    forcePathStyle: true,
    credentials: { accessKeyId: p.accessKeyId, secretAccessKey: p.secretAccessKey },
    // Newer SDKs add CRC32 checksums by default, which many S3-compatible stores reject.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
  })
}

let active = null // { profile, client, bucket } — bucket starts as profile.bucket, can be switched

function conn() {
  if (!active) throw new U.UserError('Not connected to a bucket.')
  return { client: active.client, Bucket: active.bucket }
}

function key(k, opts) {
  if (!U.isValidKey(k, opts)) throw new U.UserError('Invalid file/folder name.')
  return k
}

function keyList(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 10000) throw new U.UserError('Invalid selection.')
  return keys.map((k) => key(k))
}

async function* listAll(client, Bucket, Prefix) {
  let token
  do {
    const out = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: token }))
    yield* out.Contents ?? []
    token = out.IsTruncated ? out.NextContinuationToken : undefined
  } while (token)
}

// Expands folder prefixes (ending in "/") into every object below them.
async function expand(client, Bucket, keys) {
  const out = []
  for (const k of keys) {
    if (k.endsWith('/')) for await (const o of listAll(client, Bucket, k)) out.push(o.Key)
    else out.push(k)
  }
  return [...new Set(out)]
}

async function exists(client, Bucket, k) {
  if (k.endsWith('/')) {
    const out = await client.send(new ListObjectsV2Command({ Bucket, Prefix: k, MaxKeys: 1 }))
    return (out.KeyCount ?? 0) > 0
  }
  try {
    await client.send(new HeadObjectCommand({ Bucket, Key: k }))
    return true
  } catch (err) {
    if (err.$metadata?.httpStatusCode === 404) return false
    throw err
  }
}

async function pool(items, n, fn) {
  const it = items[Symbol.iterator]()
  await Promise.all(Array.from({ length: n }, async () => { for (const x of it) await fn(x) }))
}

const copySource = (Bucket, k) => `${Bucket}/${encodeURIComponent(k).replace(/%2F/g, '/')}`

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  avif: 'image/avif', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8', json: 'application/json', html: 'text/html; charset=utf-8', css: 'text/css',
  js: 'text/javascript', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg',
  wav: 'audio/wav', ogg: 'audio/ogg', zip: 'application/zip', gz: 'application/gzip', xml: 'application/xml',
}
const mimeOf = (file) => MIME[path.extname(file).slice(1).toLowerCase()]

// ---------- Transfers (upload/download queue with progress, cancel, retry) ----------

const transfers = new Map()

function emit(t) {
  win?.webContents.send('transfer', { ...t })
}

function createTransfer(fields, job) {
  const t = { id: crypto.randomUUID(), loaded: 0, status: 'queued', error: null, ...fields }
  const entry = { t, ac: null, cancelled: false }
  entry.run = async () => {
    if (entry.cancelled) return
    entry.ac = new AbortController()
    Object.assign(t, { loaded: 0, status: 'running', error: null })
    emit(t)
    let last = 0
    try {
      await job(entry.ac.signal, (loaded) => {
        t.loaded = loaded
        const now = Date.now()
        if (now - last > 200) { last = now; emit(t) }
      }, t)
      Object.assign(t, { status: 'done', loaded: t.total })
      transfers.delete(t.id)
    } catch (err) {
      t.status = entry.ac.signal.aborted ? 'cancelled' : 'error'
      if (t.status === 'error') {
        t.error = U.friendlyError(err)
        console.error('[transfer]', err?.name, err?.code ?? err?.Code ?? '')
      }
    }
    emit(t)
  }
  transfers.set(t.id, entry)
  emit(t)
  return entry
}

async function walk(root, base, prefix, out) {
  const st = await fsp.lstat(root)
  if (st.isSymbolicLink()) return // avoid loops and leaking files outside the chosen folder
  const rel = path.relative(base, root).split(path.sep).join('/')
  if (st.isDirectory()) {
    for (const name of await fsp.readdir(root)) await walk(path.join(root, name), base, prefix, out)
  } else if (st.isFile()) {
    out.push({ file: root, key: prefix + rel, size: st.size })
  }
}

async function uniquePath(p) {
  const { dir, name, ext } = path.parse(p)
  for (let i = 0; ; i++) {
    const candidate = i ? path.join(dir, `${name} (${i})${ext}`) : p
    try { await fsp.access(candidate) } catch { return candidate }
  }
}

// ---------- IPC ----------

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    // Only our own app page may call the API.
    if (!e.senderFrame || !e.senderFrame.url.startsWith(APP_URL)) return { ok: false, error: 'Forbidden' }
    try {
      return { ok: true, data: await fn(...args) }
    } catch (err) {
      console.error(`[${channel}]`, err?.name, err?.code ?? err?.Code ?? '') // no messages: they can contain URLs/keys
      return { ok: false, error: U.friendlyError(err) }
    }
  })
}

function registerIpc() {
  handle('secure:status', () => secureStatus())
  handle('profiles:list', () => getProfiles().map(publicProfile))

  // Resolves form input into a full profile; an empty secret on an existing profile keeps the stored one.
  const resolve = (input) => {
    const existing = typeof input?.id === 'string' ? getProfiles().find((p) => p.id === input.id) : null
    if (input?.id && !existing) throw new U.UserError('Profile not found.')
    const { value, errors } = U.validateProfile(input, { requireSecret: !existing })
    if (errors) return { errors }
    if (!value.secretAccessKey) value.secretAccessKey = existing.secretAccessKey
    return { profile: { id: existing?.id ?? crypto.randomUUID(), ...value }, existing }
  }

  handle('profiles:test', async (input) => {
    const { profile, errors } = resolve(input)
    if (errors) return { errors }
    const client = makeClient(profile)
    try {
      await client.send(new ListObjectsV2Command({ Bucket: profile.bucket, MaxKeys: 1 }))
    } finally {
      client.destroy()
    }
    return {}
  })

  handle('profiles:save', (input) => {
    const { profile, existing, errors } = resolve(input)
    if (errors) return { errors }
    profiles = existing ? getProfiles().map((p) => (p.id === profile.id ? profile : p)) : [...getProfiles(), profile]
    persist()
    if (active?.profile.id === profile.id) active = null
    return { profile: publicProfile(profile) }
  })

  handle('profiles:delete', (id) => {
    profiles = getProfiles().filter((p) => p.id !== id)
    persist()
    if (active?.profile.id === id) active = null
  })

  handle('s3:open', async (id) => {
    const profile = getProfiles().find((p) => p.id === id)
    if (!profile) throw new U.UserError('Profile not found.')
    const client = makeClient(profile)
    await client.send(new ListObjectsV2Command({ Bucket: profile.bucket, MaxKeys: 1 }))
    active?.client.destroy()
    active = { profile, client, bucket: profile.bucket }
    return publicProfile(profile)
  })

  handle('s3:close', () => {
    for (const e of transfers.values()) e.ac?.abort()
    transfers.clear()
    active?.client.destroy()
    active = null
  })

  handle('s3:buckets', async () => {
    const { client } = conn()
    const out = await client.send(new ListBucketsCommand({}))
    return (out.Buckets ?? []).map((b) => ({ name: b.Name, created: b.CreationDate?.toISOString() }))
  })

  // Switches the active bucket on the same endpoint/credentials. Running transfers keep their own bucket.
  handle('s3:useBucket', async (name) => {
    const { client } = conn()
    if (!U.isValidBucket(name)) throw new U.UserError('Invalid bucket name.')
    await client.send(new ListObjectsV2Command({ Bucket: name, MaxKeys: 1 }))
    active.bucket = name
    return name
  })

  handle('s3:list', async ({ prefix, token } = {}) => {
    const { client, Bucket } = conn()
    key(prefix, { allowEmpty: true })
    if (token != null && (typeof token !== 'string' || token.length > 4096)) throw new U.UserError('Invalid token.')
    const out = await client.send(new ListObjectsV2Command({
      Bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token || undefined, MaxKeys: 500,
    }))
    return {
      folders: (out.CommonPrefixes ?? []).map((c) => c.Prefix),
      files: (out.Contents ?? []).filter((o) => o.Key !== prefix)
        .map((o) => ({ key: o.Key, size: o.Size, modified: o.LastModified?.toISOString() })),
      next: out.IsTruncated ? out.NextContinuationToken : null,
    }
  })

  // Recursive totals for one folder. ponytail: full listing (1000 keys/request); slow on folders with millions of objects.
  handle('s3:folderStats', async (prefix) => {
    const { client, Bucket } = conn()
    if (!key(prefix).endsWith('/')) throw new U.UserError('Invalid folder.')
    let files = 0
    let size = 0
    for await (const o of listAll(client, Bucket, prefix)) {
      if (o.Key.endsWith('/')) continue // folder marker objects
      files++
      size += o.Size ?? 0
    }
    return { files, size }
  })

  handle('s3:mkdir', async (prefix, name) => {
    const { client, Bucket } = conn()
    if (!U.isValidName(name)) throw new U.UserError('Invalid folder name.')
    const Key = key(key(prefix, { allowEmpty: true }) + name + '/')
    if (await exists(client, Bucket, Key)) throw new U.UserError('A folder with that name already exists.')
    await client.send(new PutObjectCommand({ Bucket, Key, Body: '' }))
  })

  handle('s3:delete', async (keys) => {
    const { client, Bucket } = conn()
    const all = await expand(client, Bucket, keyList(keys))
    // Single deletes instead of DeleteObjects: that call needs Content-MD5/checksums that S3-compatibles handle inconsistently.
    await pool(all, 8, (Key) => client.send(new DeleteObjectCommand({ Bucket, Key })))
    return all.length
  })

  handle('s3:rename', async (oldKey, newName) => {
    const { client, Bucket } = conn()
    key(oldKey)
    if (!U.isValidName(newName)) throw new U.UserError('Invalid new name.')
    const isFolder = oldKey.endsWith('/')
    const parent = oldKey.slice(0, oldKey.replace(/\/$/, '').lastIndexOf('/') + 1)
    const newKey = key(parent + newName + (isFolder ? '/' : ''))
    if (newKey === oldKey) return
    if (await exists(client, Bucket, newKey)) throw new U.UserError('A file/folder with that name already exists.')
    const sources = isFolder ? await expand(client, Bucket, [oldKey]) : [oldKey]
    // ponytail: CopyObject is capped at 5 GB per object; switch to UploadPartCopy if bigger files must be renamed.
    await pool(sources, 8, (src) => client.send(new CopyObjectCommand({
      Bucket, Key: key(newKey + src.slice(oldKey.length)), CopySource: copySource(Bucket, src),
    })))
    await pool(sources, 8, (Key) => client.send(new DeleteObjectCommand({ Bucket, Key })))
  })

  handle('s3:presign', async (k, seconds) => {
    const { client, Bucket } = conn()
    if (!Number.isInteger(seconds) || seconds < 60 || seconds > 604800) throw new U.UserError('Invalid expiry.')
    return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key(k) }), { expiresIn: seconds })
  })

  handle('s3:previewText', async (k) => {
    const { client, Bucket } = conn()
    const LIMIT = 256 * 1024
    const out = await client.send(new GetObjectCommand({ Bucket, Key: key(k), Range: `bytes=0-${LIMIT - 1}` }))
    const total = Number(out.ContentRange?.split('/')[1] ?? out.ContentLength)
    return { text: await out.Body.transformToString('utf-8'), truncated: total > LIMIT }
  })

  handle('s3:previewBytes', async (k) => {
    const { client, Bucket } = conn()
    const head = await client.send(new HeadObjectCommand({ Bucket, Key: key(k) }))
    if (head.ContentLength > 50 * 1024 * 1024) throw new U.UserError('File is too large to preview (max. 50 MB). Please download it.')
    const out = await client.send(new GetObjectCommand({ Bucket, Key: k }))
    return out.Body.transformToByteArray()
  })

  handle('dialog:pickUpload', async (dirs) => {
    const r = await dialog.showOpenDialog(win, {
      title: dirs ? 'Select folders to upload' : 'Select files to upload',
      properties: [dirs ? 'openDirectory' : 'openFile', 'multiSelections'],
    })
    return r.canceled ? [] : r.filePaths
  })

  handle('s3:upload', async (prefix, paths) => {
    const { client, Bucket } = conn()
    key(prefix, { allowEmpty: true })
    if (!Array.isArray(paths) || !paths.length || paths.length > 1000) throw new U.UserError('Invalid file selection.')
    const items = []
    for (const p of paths) {
      if (typeof p !== 'string' || !path.isAbsolute(p)) throw new U.UserError('Invalid file path.')
      await walk(p, path.dirname(p), prefix, items)
    }
    if (!items.length) throw new U.UserError('No files to upload.')
    const entries = items.map(({ file, key: Key, size }) => {
      key(Key)
      return createTransfer({ kind: 'upload', name: Key.slice(prefix.length), total: size, prefix, bucket: Bucket }, async (signal, progress) => {
        const up = new Upload({
          client,
          params: { Bucket, Key, Body: fs.createReadStream(file), ContentType: mimeOf(file) },
          queueSize: 4,
          partSize: 8 * 1024 * 1024,
          leavePartsOnError: false,
        })
        signal.addEventListener('abort', () => up.abort())
        up.on('httpUploadProgress', (p) => progress(p.loaded ?? 0))
        await up.done()
      })
    })
    pool(entries, 3, (e) => e.run())
    return entries.length
  })

  handle('s3:download', async (keys) => {
    const { client, Bucket } = conn()
    keyList(keys)
    let jobs // [{ Key, dest }]
    if (keys.length === 1 && !keys[0].endsWith('/')) {
      const r = await dialog.showSaveDialog(win, {
        title: 'Save file',
        defaultPath: path.join(app.getPath('downloads'), U.sanitizeSegment(keys[0].split('/').pop())),
      })
      if (r.canceled || !r.filePath) return null
      jobs = [{ Key: keys[0], dest: r.filePath }]
    } else {
      const r = await dialog.showOpenDialog(win, {
        title: 'Select download destination folder',
        defaultPath: app.getPath('downloads'),
        properties: ['openDirectory', 'createDirectory'],
      })
      if (r.canceled || !r.filePaths[0]) return null
      const dir = r.filePaths[0]
      jobs = []
      for (const k of keys) {
        const parent = k.slice(0, k.replace(/\/$/, '').lastIndexOf('/') + 1)
        for (const Key of await expand(client, Bucket, [k])) {
          if (Key.endsWith('/')) continue // folder marker objects
          jobs.push({ Key, dest: await uniquePath(U.safeLocalPath(dir, Key.slice(parent.length))) })
        }
      }
    }
    const entries = jobs.map(({ Key, dest }) =>
      createTransfer({ kind: 'download', name: path.basename(dest), total: null }, async (signal, progress, t) => {
        const out = await client.send(new GetObjectCommand({ Bucket, Key }), { abortSignal: signal })
        t.total = out.ContentLength ?? null
        await fsp.mkdir(path.dirname(dest), { recursive: true })
        const part = dest + '.part'
        let loaded = 0
        out.Body.on('data', (c) => progress((loaded += c.length)))
        try {
          await pipeline(out.Body, fs.createWriteStream(part, { mode: 0o644 }), { signal })
          await fsp.rename(part, dest)
        } catch (err) {
          await fsp.rm(part, { force: true })
          throw err
        }
      }))
    pool(entries, 3, (e) => e.run())
    return { count: entries.length }
  })

  handle('transfer:cancel', (id) => {
    const e = transfers.get(id)
    if (!e) return
    e.cancelled = true
    if (e.ac && e.t.status === 'running') e.ac.abort()
    else { e.t.status = 'cancelled'; emit(e.t) }
  })

  handle('transfer:retry', (id) => {
    const e = transfers.get(id)
    if (!e || !['error', 'cancelled'].includes(e.t.status)) return
    e.cancelled = false
    e.run()
  })
}

// ---------- App / window hardening ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Genna S3 Browser',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1D2125' : '#FFFFFF',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      plugins: true, // built-in PDF viewer for previews
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => { win = null })
  if (DEV_URL) win.loadURL(DEV_URL)
  else win.loadFile(INDEX)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus() }
  })

  app.on('web-contents-created', (_, contents) => {
    contents.on('will-navigate', (e) => e.preventDefault())
    contents.on('will-attach-webview', (e) => e.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  })

  app.whenReady().then(() => {
    if (app.isPackaged) Menu.setApplicationMenu(null)
    const allowed = new Set(['clipboard-sanitized-write'])
    session.defaultSession.setPermissionRequestHandler((_, perm, cb) => cb(allowed.has(perm)))
    session.defaultSession.setPermissionCheckHandler((_, perm) => allowed.has(perm))
    registerIpc()
    createWindow()
  })

  app.on('window-all-closed', () => app.quit())
}
