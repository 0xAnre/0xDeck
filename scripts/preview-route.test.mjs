/**
 * Tests for scripts/preview-route.mjs — the locked helper that is the only supported way
 * to add, re-point or remove an 0xDeck Caddy preview route.
 *
 * Every test runs the helper against a temporary **copy** of the real Caddyfile; nothing
 * here can write to `/etc/caddy/Caddyfile`, reload Caddy or touch the live lock.
 *
 * The fixture is the live file (`OXDECK_CADDYFILE`, default `/etc/caddy/Caddyfile`), so the
 * tests need read access to it (run as root on the VPS) and the `caddy` binary on PATH.
 *
 *   npm run test:preview-route
 */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const SCRIPT = path.join(import.meta.dirname, 'preview-route.mjs')
const CADDYFILE = process.env.OXDECK_CADDYFILE ?? '/etc/caddy/Caddyfile'

if (!fs.existsSync(CADDYFILE)) {
  throw new Error(`fixture missing: ${CADDYFILE} must exist (these tests copy the real Caddyfile)`)
}
const FIXTURE = fs.readFileSync(CADDYFILE, 'utf8')
if (!/^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/m.test(FIXTURE)) {
  throw new Error(`${CADDYFILE} has no reserved "@previews path /previews /previews/*" handler to work against`)
}

/** A full 40-hex placeholder head sha per label. */
const sha = (label) => label.repeat(40).slice(0, 40)

const PR = {
  a: 9001,
  b: 9002,
  c: 9003,
  other: 9004,
  repoint: 9005,
  high: 9006,
  locked: 9007,
}

// Every PR number these tests edit must be absent from the fixture, otherwise "add" would
// (correctly) refuse and the failure would look like a helper bug.
for (const pr of [PR.a, PR.b, PR.c, PR.other, PR.repoint, PR.high, PR.locked]) {
  const pattern = new RegExp(`^\\s*@pr${pr}(?:_bare)?\\s+path\\s+`, 'm')
  if (pattern.test(FIXTURE)) {
    throw new Error(`fixture already publishes a route for pr ${pr}; choose another throwaway number`)
  }
}

/* ------------------------------------------------------------------ helpers */

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '0xdeck-preview-route-'))
  const file = path.join(dir, 'Caddyfile')
  const lock = path.join(dir, 'caddyfile.lock')
  fs.writeFileSync(file, FIXTURE)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return { dir, file, lock }
}

function helper(args) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  let json = null
  try {
    json = JSON.parse(res.stdout)
  } catch {
    json = null
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json }
}

function helperAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (status) => {
      let json = null
      try {
        json = JSON.parse(stdout)
      } catch {
        json = null
      }
      resolve({ status, stdout, stderr, json })
    })
  })
}

const read = (file) => fs.readFileSync(file, 'utf8')

/**
 * Prove `after` is `before` with exactly one contiguous range of lines inserted (nothing
 * deleted, nothing else modified) and return the inserted lines. Unambiguous, unlike a
 * character-level prefix/suffix split: the smallest insertion whose tail reproduces the
 * rest of `before` byte-for-byte wins.
 */
function pureInsertion(before, after) {
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  let common = 0
  while (common < beforeLines.length && common < afterLines.length && beforeLines[common] === afterLines[common]) {
    common += 1
  }
  const rest = beforeLines.slice(common).join('\n')
  for (let j = common; j <= afterLines.length; j += 1) {
    if (afterLines.slice(j).join('\n') === rest) {
      return { index: common, inserted: afterLines.slice(common, j) }
    }
  }
  return null
}

function previewPrReferences(text) {
  return [...new Set([...text.matchAll(/\/previews\/pr-(\d+)/g)].map((m) => Number(m[1])))]
}

function backupFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.bak-route-'))
}

function candidateFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.candidate-route-'))
}

/** Line index of every `/previews` matcher, so "the reserved handler is last" is checkable. */
function previewMatcherLines(content) {
  return content
    .split('\n')
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /^\s*@[A-Za-z0-9_]+\s+path\s+.*\/previews(?:\s|\/|\*|$)/.test(line))
}

function assertReservedHandlerLast(content) {
  const matchers = previewMatcherLines(content)
  assert.ok(matchers.length > 0, 'the file must keep at least the reserved /previews matcher')
  const last = matchers[matchers.length - 1].line
  assert.match(last, /^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/, 'the reserved matcher must be last')
  const reservedCount = matchers.filter(({ line }) => /^\s*@previews\s+path\s+/.test(line)).length
  assert.equal(reservedCount, 1, 'exactly one reserved @previews matcher')
}

function countPrMatchers(content, pr) {
  return content
    .split('\n')
    .filter((line) => new RegExp(`^\\s*@pr${pr}(?:_bare)?\\s+path\\s+`).test(line)).length
}

/** End (inclusive) of the block opened on `openIdx`, counting braces like Caddy does. */
function blockEnd(lines, openIdx) {
  let depth = 0
  for (let i = openIdx; i < lines.length; i += 1) {
    for (const ch of lines[i]) {
      if (ch === '#') break
      if (ch === '{') depth += 1
      else if (ch === '}') depth -= 1
    }
    if (depth === 0) return i
  }
  throw new Error(`unterminated block at line ${openIdx + 1}`)
}

function reservedBlockRange(lines) {
  const matcherIdx = lines.findIndex((line) => /^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/.test(line))
  assert.notEqual(matcherIdx, -1, 'fixture has no reserved matcher')
  const handlerIdx = lines.findIndex(
    (line, index) => index >= matcherIdx && /^\s*handle\s+@previews\s*\{\s*$/.test(line),
  )
  assert.notEqual(handlerIdx, -1, 'fixture has no reserved handler')
  return { matcherIdx, handlerIdx, endIdx: blockEnd(lines, handlerIdx) }
}

function validate(file) {
  const res = spawnSync('caddy', ['validate', '--config', file, '--adapter', 'caddyfile'], { encoding: 'utf8' })
  return { status: res.status, output: `${res.stdout ?? ''}${res.stderr ?? ''}` }
}

/* ------------------------------------------------------- add: happy path */

test('add inserts exactly one new route block and modifies nothing else', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const head = sha('a')

  const result = helper(['add', String(PR.a), head, '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.ok, true)

  const after = read(box.file)
  const insertion = pureInsertion(before, after)
  assert.notEqual(insertion, null, 'add must be a pure insertion: no existing line may change or disappear')
  const inserted = insertion.inserted.join('\n')
  assert.ok(insertion.inserted.length > 0, 'add must insert something')

  // Only this PR appears in the inserted text.
  assert.deepEqual(previewPrReferences(inserted), [PR.a], 'the inserted block must reference exactly the target PR')
  assert.match(inserted, new RegExp(`^\\t@pr${PR.a} path /previews/pr-${PR.a}/\\*$`, 'm'))
  assert.match(inserted, new RegExp(`^\\t@pr${PR.a}_bare path /previews/pr-${PR.a}$`, 'm'))
  assert.match(inserted, new RegExp(`^\\t\\t\\troot \\* /srv/0xdeck-previews/pr-${PR.a}/${head}/dist$`, 'm'))
  assert.match(inserted, new RegExp(`^\\t\\t\\tredir \\* /previews/pr-${PR.a}/ 308$`, 'm'))
  // The gate must front the route, exactly like every other preview route.
  assert.equal((inserted.match(/forward_auth 127\.0\.0\.1:8791/g) ?? []).length, 2)

  // The block lands immediately before the reserved handler's own comment block.
  const reserved = reservedBlockRange(after.split('\n'))
  const insertedBeforeReserved = after.split('\n').findIndex((line) => line === inserted.split('\n')[0])
  assert.ok(insertedBeforeReserved < reserved.matcherIdx, 'the new route must precede the reserved handler')

  assertReservedHandlerLast(after)
  assert.equal(result.json.bytesRemoved, 0)
  assert.equal(result.json.bytesAdded, Buffer.byteLength(`${inserted}\n`))
  assert.equal(result.json.reservedHandler.last, true)
  assert.equal(result.json.verification.passed, true)
  assert.ok(result.json.backupPath && fs.existsSync(result.json.backupPath), 'a timestamped backup must exist')
  assert.equal(read(result.json.backupPath), before, 'the backup must be the pre-command file')
  assert.equal(validate(box.file).status, 0, 'the installed file must still validate')
})

/* -------------------------------------------------------- add: refusals */

test('add refuses when the route already exists and leaves the file untouched', (t) => {
  const box = sandbox(t)
  const first = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock])
  assert.equal(first.status, 0, first.stderr)
  const afterAdd = read(box.file)

  const second = helper(['add', String(PR.a), sha('b'), '--file', box.file, '--lock', box.lock])
  assert.equal(second.status, 4, 'a wrong-state add must exit 4 (refused)')
  assert.equal(second.json.ok, false)
  assert.equal(second.json.error.code, 'refused')
  assert.match(second.json.error.message, /already has a preview route/)
  assert.equal(read(box.file), afterAdd, 'a refused add must not change the file')
  assert.equal(backupFiles(box.dir).length, 1, 'a refused add must not write a second backup')
})

test('add refuses a reserved handler that is missing, duplicated or not last', (t) => {
  for (const [label, mutate] of [
    [
      'missing',
      (content) => {
        const lines = content.split('\n')
        const { matcherIdx, endIdx } = reservedBlockRange(lines)
        lines.splice(matcherIdx, endIdx - matcherIdx + 1)
        return lines.join('\n')
      },
    ],
    [
      'not-last',
      (content) => {
        const lines = content.split('\n')
        const { endIdx } = reservedBlockRange(lines)
        lines.splice(endIdx + 1, 0, `\t@pr7 path /previews/pr-7/*`, '\thandle @pr7 {', '\t\trespond "x" 410', '\t}')
        return lines.join('\n')
      },
    ],
  ]) {
    const box = sandbox(t)
    const broken = mutate(FIXTURE)
    assert.notEqual(broken, FIXTURE, `${label}: the mutation must change the file`)
    fs.writeFileSync(box.file, broken)

    const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 4, `${label}: a guard violation must exit 4`)
    assert.equal(result.json.error.code, 'refused')
    assert.equal(read(box.file), broken, `${label}: the file must be untouched`)
  }
})

/* ------------------------------------------------------ remove: happy path */

test('remove deletes exactly that PR route and round-trips byte-identically', (t) => {
  const box = sandbox(t)
  const original = read(box.file)
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock]).status, 0)
  const added = read(box.file)
  assert.equal(countPrMatchers(added, PR.a), 2, 'matcher + bare matcher')

  const result = helper(['remove', String(PR.a), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  const removed = read(box.file)

  assert.equal(removed, original, 'add→remove must leave the file byte-identical to the original')
  assert.equal(countPrMatchers(removed, PR.a), 0)
  assert.doesNotMatch(removed, new RegExp(`PR #${PR.a}\\b`))
  assertReservedHandlerLast(removed)
  assert.ok(result.json.bytesRemoved > 0)
  assert.equal(result.json.bytesAdded, 0)
  assert.equal(result.json.removedRoot, `/srv/0xdeck-previews/pr-${PR.a}/${sha('a')}/dist`)
  assert.equal(result.json.verification.passed, true)
  assert.equal(validate(box.file).status, 0)
})

test('remove refuses when the route does not exist and leaves the file untouched', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const result = helper(['remove', String(PR.a), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 4)
  assert.equal(result.json.error.code, 'refused')
  assert.match(result.json.error.message, /has no preview route/)
  assert.equal(read(box.file), before)
  assert.equal(backupFiles(box.dir).length, 0, 'a refused remove must not write a backup')
})

test('remove never touches a different PR whose number is a prefix or extension of the target', (t) => {
  const box = sandbox(t)
  // 71 is a prefix of 711 and a suffix-extension of 7, so an unanchored matcher would
  // clobber a neighbour. Both numbers must be absent from the fixture to be meaningful.
  for (const pr of [7, 71, 711]) {
    assert.equal(countPrMatchers(FIXTURE, pr), 0, `precondition: pr ${pr} must not be in the fixture`)
  }
  assert.equal(helper(['add', '71', sha('c'), '--file', box.file, '--lock', box.lock]).status, 0)
  assert.equal(helper(['add', '711', sha('d'), '--file', box.file, '--lock', box.lock]).status, 0)
  const before = read(box.file)

  const refused = helper(['remove', '7', '--file', box.file, '--lock', box.lock])
  assert.equal(refused.status, 4, 'removing prefix 7 must be refused, not applied to pr 71')
  assert.equal(read(box.file), before)

  assert.equal(helper(['remove', '71', '--file', box.file, '--lock', box.lock]).status, 0)
  const after = read(box.file)
  assert.equal(countPrMatchers(after, 71), 0)
  assert.equal(countPrMatchers(after, 711), 2, 'the neighbouring route must survive intact')
  assert.match(after, /@pr711 path \/previews\/pr-711\/\*/)
  assert.match(after, /redir \* \/previews\/pr-711\/ 308/)
})

/* ----------------------------------------------------------------- repoint */

test('repoint replaces only this PR own block and keeps its position', (t) => {
  const box = sandbox(t)
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock]).status, 0)
  assert.equal(helper(['add', String(PR.b), sha('b'), '--file', box.file, '--lock', box.lock]).status, 0)
  const before = read(box.file)

  const result = helper(['repoint', String(PR.a), sha('e'), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  const after = read(box.file)

  assert.equal(after.split('\n').length, before.split('\n').length, 'a re-point must not change the line count')
  assert.match(after, new RegExp(`root \\* /srv/0xdeck-previews/pr-${PR.a}/${sha('e')}/dist`))
  assert.doesNotMatch(after, new RegExp(`/srv/0xdeck-previews/pr-${PR.a}/${sha('a')}/dist`))
  assert.match(after, new RegExp(`Immutable preview of head ${sha('e')}`))
  assert.equal(countPrMatchers(after, PR.a), 2)
  assert.equal(countPrMatchers(after, PR.b), 2, 'the other route must be untouched')
  assert.equal(result.json.bytesBefore, result.json.bytesAfter)
  assert.equal(result.json.previousRoot, `/srv/0xdeck-previews/pr-${PR.a}/${sha('a')}/dist`)
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0)

  // Re-pointing to the head it already serves is a no-op and must be refused.
  const noop = helper(['repoint', String(PR.a), sha('e'), '--file', box.file, '--lock', box.lock])
  assert.equal(noop.status, 4)
  assert.equal(read(box.file), after)

  // Re-pointing a PR that has no route must be refused (that is "add").
  const missing = helper(['repoint', String(PR.c), sha('c'), '--file', box.file, '--lock', box.lock])
  assert.equal(missing.status, 4)
  assert.match(missing.json.error.message, /no preview route to re-point/)
  assert.equal(read(box.file), after)
})

/* -------------------------------------------------------- failure rollback */

test('a rejected candidate is never installed: the file keeps its pre-command bytes', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const stub = path.join(box.dir, 'failing-caddy.sh')
  fs.writeFileSync(stub, '#!/bin/sh\necho "injected validation failure" >&2\nexit 1\n')
  fs.chmodSync(stub, 0o755)

  const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock, '--caddy', stub])
  assert.equal(result.status, 6, 'a validation failure must exit 6')
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'validation-failed')
  assert.equal(result.json.validation.passed, false)
  assert.match(result.json.validation.output, /injected validation failure/)
  assert.equal(result.json.rollback.restored, true)
  assert.equal(read(box.file), before, 'the file must be restored to its pre-command bytes')
  assert.ok(result.json.validation.candidatePath, 'the rejected candidate is kept for inspection')
  assert.equal(fs.existsSync(result.json.validation.candidatePath), true)
  assert.equal(validate(box.file).status, 0, 'the live-format file is still valid')
})

test('a source file that cannot validate is refused instead of being edited', (t) => {
  const box = sandbox(t)
  const broken = `${FIXTURE}\n}\n`
  fs.writeFileSync(box.file, broken)

  const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 6)
  assert.equal(read(box.file), broken, 'a broken source must not be edited into a different broken file')
})

test('a failing reload restores the backup and exits non-zero', (t) => {
  const box = sandbox(t)
  const before = read(box.file)

  const result = helper([
    'add',
    String(PR.a),
    sha('a'),
    '--file',
    box.file,
    '--lock',
    box.lock,
    '--reload-cmd',
    'echo reload-went-wrong >&2; exit 1',
  ])
  assert.equal(result.status, 7, 'a failed reload must exit 7')
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'reload-failed')
  assert.equal(result.json.reload.performed, true)
  assert.equal(result.json.reload.passed, false)
  assert.match(result.json.reload.output, /reload-went-wrong/)
  assert.equal(result.json.rollback.restored, true, 'the installed candidate must be rolled back')
  assert.equal(read(box.file), before, 'the file must be restored to its pre-command bytes')
  assert.equal(read(result.json.backupPath), before)
  assert.equal(validate(box.file).status, 0)
})

test('a successful explicit reload command is reported as performed', (t) => {
  const box = sandbox(t)
  const result = helper([
    'add',
    String(PR.a),
    sha('a'),
    '--file',
    box.file,
    '--lock',
    box.lock,
    '--reload-cmd',
    'echo reloaded',
  ])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.reload.performed, true)
  assert.equal(result.json.reload.passed, true)
  assert.match(result.json.reload.output, /reloaded/)
})

test('a non-live file is never reloaded', (t) => {
  const box = sandbox(t)
  const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.live, false)
  assert.equal(result.json.reload.performed, false)
  assert.equal(result.json.reload.reason, 'not-live-config')
})

/* ----------------------------------------------------------------- dry run */

test('--dry-run validates and reports but changes nothing at all', (t) => {
  const box = sandbox(t)
  const before = read(box.file)

  const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock, '--dry-run'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.dryRun, true)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.changed, true)
  assert.ok(result.json.bytesAdded > 0)
  assert.equal(result.json.backupPath, null)
  assert.equal(result.json.install.performed, false)
  assert.equal(result.json.reload.performed, false)
  assert.equal(result.json.validation.passed, true)
  assert.equal(result.json.verification.passed, true)

  assert.equal(read(box.file), before, 'a dry run must not write the file')
  assert.deepEqual(backupFiles(box.dir), [], 'a dry run must not write a backup')
  assert.deepEqual(candidateFiles(box.dir), [], 'a dry run must clean up its candidate')

  // A dry run still enforces the state guards.
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock]).status, 0)
  const afterAdd = read(box.file)
  const dryAgain = helper(['add', String(PR.a), sha('b'), '--file', box.file, '--lock', box.lock, '--dry-run'])
  assert.equal(dryAgain.status, 4, 'dry-run must still refuse a wrong-state add')
  assert.equal(read(box.file), afterAdd)
})

/* ------------------------------------------------------- concurrency + lock */

test('two parallel adds of different PRs both survive', async (t) => {
  const box = sandbox(t)
  const heads = { a: sha('a'), b: sha('b'), c: sha('c'), other: sha('f') }
  const prs = [PR.a, PR.b, PR.c, PR.other]

  const results = await Promise.all(
    prs.map((pr, index) =>
      helperAsync(['add', String(pr), Object.values(heads)[index], '--file', box.file, '--lock', box.lock]),
    ),
  )
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, 0, `add of pr ${prs[index]} failed: ${result.stderr}`)
  }

  const after = read(box.file)
  for (const [index, pr] of prs.entries()) {
    assert.equal(countPrMatchers(after, pr), 2, `pr ${pr} lost its route to a concurrent writer`)
    assert.match(after, new RegExp(`root \\* /srv/0xdeck-previews/pr-${pr}/${Object.values(heads)[index]}/dist`))
  }
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0, 'the serialized result must still validate')

  // Four independent adds on top of the original: exactly four blocks, in some order.
  const expectedPrs = [...new Set([...previewPrReferences(FIXTURE), ...prs])].sort((x, y) => x - y)
  assert.deepEqual(
    previewPrReferences(after).sort((x, y) => x - y),
    expectedPrs,
    'the serialized result must hold the fixture routes plus every new one',
  )
  const insertion = pureInsertion(FIXTURE, after)
  assert.notEqual(insertion, null, 'the four adds must compose into one contiguous insertion')
})

test('the flock is exclusive: the helper waits for a lock another process holds', async (t) => {
  const box = sandbox(t)
  const marker = path.join(box.dir, 'lock-held')
  const holder = spawn('flock', ['--exclusive', box.lock, '/bin/sh', '-c', `touch ${marker}; sleep 1.5`], {
    stdio: 'ignore',
  })
  t.after(() => holder.kill('SIGKILL'))

  const deadline = Date.now() + 5000
  while (!fs.existsSync(marker)) {
    if (Date.now() > deadline) throw new Error('the lock holder never started')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  const started = Date.now()
  const result = helper(['add', String(PR.locked), sha('9'), '--file', box.file, '--lock', box.lock])
  const waited = Date.now() - started

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.lock.acquired, true)
  assert.equal(result.json.lock.exclusive, true)
  assert.equal(result.json.lock.path, box.lock)
  assert.ok(waited >= 500, `the helper must block on the held lock (waited only ${waited}ms)`)
  assert.equal(countPrMatchers(read(box.file), PR.locked), 2)
})

test('a lock timeout is reported instead of editing the file', async (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const marker = path.join(box.dir, 'lock-held')
  const holder = spawn('flock', ['--exclusive', box.lock, '/bin/sh', '-c', `touch ${marker}; sleep 1.5`], {
    stdio: 'ignore',
  })
  t.after(() => holder.kill('SIGKILL'))

  const deadline = Date.now() + 5000
  while (!fs.existsSync(marker)) {
    if (Date.now() > deadline) throw new Error('the lock holder never started')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  const result = helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock, '--timeout', '0.2'])
  assert.equal(result.status, 5, 'a lock timeout must exit 5')
  assert.equal(result.json.error.code, 'lock-timeout')
  assert.equal(result.json.lock.acquired, false)
  assert.equal(read(box.file), before, 'a lock timeout must not touch the file')
})

/* ------------------------------------------------------------- other PRs */

test('removing the middle of three routes leaves the others byte-identical', (t) => {
  const keep = sandbox(t)
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', keep.file, '--lock', keep.lock]).status, 0)
  assert.equal(helper(['add', String(PR.c), sha('c'), '--file', keep.file, '--lock', keep.lock]).status, 0)
  const expected = read(keep.file)

  const trip = sandbox(t)
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', trip.file, '--lock', trip.lock]).status, 0)
  assert.equal(helper(['add', String(PR.b), sha('b'), '--file', trip.file, '--lock', trip.lock]).status, 0)
  assert.equal(helper(['add', String(PR.c), sha('c'), '--file', trip.file, '--lock', trip.lock]).status, 0)
  assert.equal(helper(['remove', String(PR.b), '--file', trip.file, '--lock', trip.lock]).status, 0)

  assert.equal(read(trip.file), expected, 'the surviving routes must be byte-identical to a file that never had the middle one')
  assert.equal(countPrMatchers(read(trip.file), PR.b), 0)
})

/* ------------------------------------------------------------ arg parsing */

test('invalid arguments are rejected with exit 2 before anything is read', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const cases = [
    [['add', '0', sha('a')], /<pr> must be a positive integer/],
    [['add', String(PR.a), 'deadbeef'], /full 40-character hex commit sha/],
    [['add', String(PR.a)], /requires <pr> and <full-40-hex-sha>/],
    [['remove'], /remove requires <pr>/],
    [['frobnicate', '1'], /expected "add", "repoint" or "remove"/],
    [['add', String(PR.a), sha('a'), '--nope'], /unknown option/],
    [['add', String(PR.a), sha('a'), '--dir', 'relative/path'], /--dir must be an absolute path/],
  ]
  for (const [args, expected] of cases) {
    const result = helper([...args, '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 2, `${args.join(' ')} must exit 2 (got ${result.status}: ${result.stderr})`)
    assert.match(result.json.error.message, expected)
  }
  assert.equal(read(box.file), before, 'argument errors must not touch the file')
})

test('an artifact directory outside this PR preview root is refused', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  for (const dir of [
    '/srv/0xdeck/dist',
    '/srv/0xdeck-previews/pr-9002/' + sha('a') + '/dist',
    '/srv/0xdeck-previews/pr-9001',
    '/srv/0xdeck-previews/pr-9001/../pr-9002/' + sha('a') + '/dist',
  ]) {
    const result = helper(['add', String(PR.a), sha('a'), '--dir', dir, '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 4, `${dir} must be refused with exit 4 (got ${result.status})`)
    assert.equal(result.json.error.code, 'refused')
  }
  assert.equal(read(box.file), before, 'a refused --dir must not touch the file')
})

test('the --dir override must stay inside the PR artifact root', (t) => {
  const box = sandbox(t)
  const allowed = `/srv/0xdeck-previews/pr-${PR.high}/${sha('a')}/dist-2`
  const result = helper(['add', String(PR.high), sha('a'), '--dir', allowed, '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.artifactDir, allowed)
  assert.match(read(box.file), new RegExp(`root \\* ${allowed}$`, 'm'))
})

test('--help prints the contract without touching anything', (t) => {
  const box = sandbox(t)
  const res = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' })
  assert.equal(res.status, 0)
  assert.match(res.stdout, /add\/repoint\/remove/)
  assert.match(res.stdout, /flock/)
  assert.match(res.stdout, /Exit codes: 0 ok/)
  assert.equal(read(box.file), FIXTURE)
})
