// Pure helpers (validation, sanitizing, error mapping). No Electron imports so they are testable with `node --test`.
const path = require('node:path')

const CONTROL = /[\u0000-\u001f\u007f]/

function str(v, max) {
  return typeof v === 'string' && v.length <= max ? v : null
}

// S3 bucket naming rules (simplified): 3-63 chars, lowercase, digits, dot, hyphen.
const isValidBucket = (b) => typeof b === 'string' && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b)

// Validates a connection profile coming from the renderer. `requireSecret` is false when editing an
// existing profile and the user left the secret empty (keep the stored one).
function validateProfile(p, { requireSecret = true } = {}) {
  const errors = {}
  if (!p || typeof p !== 'object') return { errors: { form: 'Invalid data.' } }
  const name = str(p.name, 64)?.trim()
  const endpoint = str(p.endpoint, 512)?.trim()
  const region = str(p.region, 64)?.trim()
  const bucket = str(p.bucket, 63)?.trim()
  const accessKeyId = str(p.accessKeyId, 256)?.trim()
  const secretAccessKey = str(p.secretAccessKey ?? '', 256)

  if (!name || CONTROL.test(name)) errors.name = 'Connection name is required (max. 64 characters).'
  let url
  try { url = new URL(endpoint) } catch { /* handled below */ }
  if (!url) errors.endpoint = 'Endpoint must be a valid URL.'
  else if (url.protocol !== 'https:') errors.endpoint = 'Endpoint must use https://.'
  else if (url.username || url.password || url.search || url.hash) errors.endpoint = 'Endpoint must not contain credentials, a query, or a hash.'
  if (!region || !/^[a-z0-9-]{1,64}$/i.test(region)) errors.region = 'Region may only contain letters, digits, and hyphens.'
  if (!isValidBucket(bucket)) errors.bucket = 'Bucket name must be 3-63 characters: lowercase letters, digits, dots, or hyphens.'
  if (!accessKeyId || CONTROL.test(accessKeyId)) errors.accessKeyId = 'Access Key is required.'
  if (secretAccessKey === null || CONTROL.test(secretAccessKey) || (requireSecret && !secretAccessKey)) errors.secretAccessKey = 'Secret Key is required.'

  if (Object.keys(errors).length) return { errors }
  return {
    value: {
      name,
      endpoint: url.origin + url.pathname.replace(/\/+$/, ''),
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
    },
  }
}

// Object key or prefix from the renderer. Empty string = bucket root (only valid as a prefix).
function isValidKey(key, { allowEmpty = false } = {}) {
  if (typeof key !== 'string') return false
  if (!key) return allowEmpty
  return Buffer.byteLength(key, 'utf8') <= 1024 && !CONTROL.test(key)
}

// A single path segment typed by the user (new folder name, rename target).
function isValidName(name) {
  return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 255 &&
    !name.includes('/') && name !== '.' && name !== '..' && !CONTROL.test(name)
}

// Turns one S3 key segment into a safe local file name.
function sanitizeSegment(seg) {
  const s = seg.replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim()
  return !s || s === '.' || s === '..' ? '_' : s.slice(0, 255)
}

// Joins `relKey` (S3 key relative to the selected folder) under `baseDir`; throws if it would escape.
function safeLocalPath(baseDir, relKey) {
  const segments = relKey.split('/').filter(Boolean).map(sanitizeSegment)
  if (!segments.length) throw new Error('Empty file name')
  const base = path.resolve(baseDir)
  const target = path.resolve(base, ...segments)
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('Path traversal')
  return target
}

function maskKey(k) {
  return k.length <= 4 ? '****' : '****' + k.slice(-4)
}

const ERRORS = [
  [['InvalidAccessKeyId', 'SignatureDoesNotMatch', 'InvalidSecurity'], 'Invalid credentials. Check your Access Key and Secret Key.'],
  [['NoSuchBucket'], 'Bucket not found. Check the bucket name.'],
  [['PermanentRedirect', 'AuthorizationHeaderMalformed', '301'], 'The bucket is in another region. Check the connection endpoint and region.'],
  [['AccessDenied', 'Forbidden', '403'], 'Access denied. Make sure the credentials have permission for this bucket.'],
  [['NoSuchKey', 'NotFound', '404'], 'File not found. It may have been deleted.'],
  [['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'TimeoutError', 'NetworkingError'], 'Cannot connect to the server. Check your internet connection or the endpoint.'],
  [['AbortError'], 'Cancelled.'],
  [['EACCES', 'EPERM'], 'No permission to read/write the local file.'],
  [['ENOSPC'], 'Not enough disk space.'],
]

// Maps any SDK / Node error to a user-facing message. Never includes raw details.
function friendlyError(err) {
  if (err?.userMessage) return err.userMessage
  const ids = [err?.name, err?.Code, err?.code, String(err?.$metadata?.httpStatusCode ?? '')]
  for (const [codes, msg] of ERRORS) if (ids.some((id) => codes.includes(id))) return msg
  return 'Something went wrong. Please try again.'
}

class UserError extends Error {
  constructor(message) { super(message); this.userMessage = message }
}

module.exports = { validateProfile, isValidBucket, isValidKey, isValidName, sanitizeSegment, safeLocalPath, maskKey, friendlyError, UserError }
