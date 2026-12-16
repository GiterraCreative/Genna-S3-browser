const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const U = require('../electron/util')

const good = { name: 'Storage', endpoint: 'https://s3.example.com/', region: 'us-east-1', bucket: 'my-bucket', accessKeyId: 'AK', secretAccessKey: 'SK' }

test('validateProfile accepts a valid profile and normalizes endpoint', () => {
  assert.equal(U.validateProfile(good).value.endpoint, 'https://s3.example.com')
})

test('validateProfile rejects http, bad bucket, missing secret', () => {
  const { errors } = U.validateProfile({ ...good, endpoint: 'http://x.id', bucket: 'A', secretAccessKey: '' })
  assert.ok(errors.endpoint && errors.bucket && errors.secretAccessKey)
  assert.ok(U.validateProfile({ ...good, endpoint: 'https://u:p@x.id' }).errors.endpoint)
  assert.equal(U.validateProfile({ ...good, secretAccessKey: '' }, { requireSecret: false }).errors, undefined)
})

test('isValidName blocks traversal and separators', () => {
  for (const bad of ['', '.', '..', 'a/b', 'x\u0000', ' lead']) assert.equal(U.isValidName(bad), false, bad)
  assert.equal(U.isValidName('laporan 2026.pdf'), true)
})

test('safeLocalPath never escapes the base dir', () => {
  const base = path.resolve('/tmp/dl')
  assert.equal(U.safeLocalPath(base, 'a/b.txt'), path.join(base, 'a', 'b.txt'))
  assert.equal(U.safeLocalPath(base, '../../etc/passwd'), path.join(base, '_', '_', 'etc', 'passwd'))
  assert.equal(U.safeLocalPath(base, 'a\\..\\b'), path.join(base, 'a_.._b'))
  assert.throws(() => U.safeLocalPath(base, '///'))
})

test('friendlyError hides details and maps known codes', () => {
  assert.match(U.friendlyError({ name: 'InvalidAccessKeyId', message: 'secret stuff' }), /Invalid credentials/)
  assert.match(U.friendlyError({ code: 'ENOTFOUND' }), /Cannot connect/)
  assert.equal(U.friendlyError(new Error('https://x?X-Amz-Signature=abc')), 'Something went wrong. Please try again.')
  assert.equal(U.maskKey('ABCDEFGH'), '****EFGH')
})

test('isValidBucket', () => {
  for (const ok of ['abc', 'my-bucket.v2', 'a1b']) assert.equal(U.isValidBucket(ok), true, ok)
  for (const bad of ['ab', 'ABC', '-abc', 'abc-', 'a/b', '../x', 'x'.repeat(64), null]) assert.equal(U.isValidBucket(bad), false, String(bad))
})
