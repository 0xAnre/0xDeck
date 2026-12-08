/**
 * Tests for scripts/preview-route.mjs — the locked helper that is the only supported way
 * to add, re-point or remove an 0xDeck Caddy preview route.
 *
 * Every test runs the helper against a temporary **copy** of the checked-in fixture
 * (`preview-route.fixture.Caddyfile`); nothing here opens `/etc/caddy/Caddyfile`, touches
 * the live lock, writes under `/srv/0xdeck-previews` or can reload Caddy. The fixture
 * carries the hand-written preview shapes itself (the static `@pr285`/`@pr296`/`@pr309`
 * routes and `pr-287`'s two-block `@pr287_api` route), so retiring a real route cannot
 * break this suite. `OXDECK_PREVIEW_ROOT` points the helper's artifact root at a throwaway
 * temp directory, so no test resolves or stats a path under the served root either.
 *
 * The only external requirement is the `caddy` binary on PATH.
 *
 *   npm run test:preview-route
 */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPT = path.join(import.meta.dirname, 'preview-route.mjs')
/**
 * The fixture is checked in next to the test, so retiring a live route can never change what
 * this suite exercises, and the suite runs on a host with no `/etc/caddy/Caddyfile`.
 */
const FIXTURE_PATH = path.join(import.meta.dirname, 'preview-route.fixture.Caddyfile')
const FIXTURE = fs.readFileSync(FIXTURE_PATH, 'utf8')

// The suite's own artifact root: the helper resolves and stats `--dir` against
// OXDECK_PREVIEW_ROOT, so pointing it at a temp directory is what keeps every test off
// /srv/0xdeck-previews. Nothing is ever written there.
const PREVIEW_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '0xdeck-previews-')))
const PREVIEW_ROOT_RE = PREVIEW_ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
process.env.OXDECK_PREVIEW_ROOT = PREVIEW_ROOT
after(() => fs.rmSync(PREVIEW_ROOT, { recursive: true, force: true }))

if (!/^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/m.test(FIXTURE)) {
  throw new Error(`${FIXTURE_PATH} has no reserved "@previews path /previews /previews/*" handler to work against`)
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

// Fixture-native routes: the fixture already publishes these hand-written shapes, so they
// are what a real retirement edits (the reviewer removed 285/287/296/309 from a copy of the
// live file). They are checked-in text, never live state.
const FIXTURE_STATIC_PRS = [285, 296, 309]
/** The one fixture-native PR that also has an `@pr<N>_api` preview-backend block. */
const API_PR = 287

// Every PR number these tests edit must be absent from the fixture, otherwise "add" would
// (correctly) refuse and the failure would look like a helper bug.
for (const pr of [PR.a, PR.b, PR.c, PR.other, PR.repoint, PR.high, PR.locked]) {
  const pattern = new RegExp(`^\\s*@pr${pr}(?:_bare)?\\s+path\\s+`, 'm')
  if (pattern.test(FIXTURE)) {
    throw new Error(`fixture already publishes a route for pr ${pr}; choose another throwaway number`)
  }
}

// The retirement regressions below need those shapes, so a fixture edit that drops one fails
// loudly here instead of quietly shrinking the suite (this reads the checked-in text only).
for (const pr of [...FIXTURE_STATIC_PRS, API_PR]) {
  if (!new RegExp(`^\\s*@pr${pr}\\s+path\\s+/previews/pr-${pr}/\\*\\s*$`, 'm').test(FIXTURE)) {
    throw new Error(`fixture has no static @pr${pr} route; the retirement regressions need it`)
  }
}
if (!new RegExp(`^\\s*@pr${API_PR}_api\\s+path\\s+/previews/pr-${API_PR}(?:/|\\s)`, 'm').test(FIXTURE)) {
  throw new Error(`fixture has no @pr${API_PR}_api preview-backend route; the F2 regressions need that two-block shape`)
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

function helper(args, env = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
  let json = null
  try {
    json = JSON.parse(res.stdout)
  } catch {
    json = null
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json }
}

function helperAsync(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    })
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

const sha256Hex = (text) => createHash('sha256').update(text).digest('hex')

/** The helper's second-resolution backup stamp, replicated for collision tests. */
function utcSeconds(date) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}T${p(date.getUTCHours())}${p(
    date.getUTCMinutes(),
  )}${p(date.getUTCSeconds())}Z`
}

/** Line index of a PR's `@pr<N>_api` preview-backend matcher, or -1. */
function apiMatcherLine(content, pr) {
  return content
    .split('\n')
    .findIndex((line) => new RegExp(`^\\s*@pr${pr}_api\\s+path\\s+/previews/pr-${pr}(?:/|\\s)`).test(line))
}

/**
 * The fixture plus a preview-only backend route for `pr`, shaped exactly like the live
 * `pr-287` block, so `add`/`remove` see a preview backend they did not create.
 */
function withApiRoute(content, pr) {
  const lines = content.split('\n')
  const matcherIdx = lines.findIndex((line) => /^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/.test(line))
  assert.notEqual(matcherIdx, -1, 'fixture has no reserved matcher')
  let start = matcherIdx
  while (start > 0 && /^\s*#/.test(lines[start - 1])) start -= 1
  lines.splice(
    start,
    0,
    `\t# PR #${pr} preview-only backend (isolated, loopback, gate-protected).`,
    '\t# Serves the exact-head backend artifact; production /api/* is untouched.',
    `\t@pr${pr}_api path /previews/pr-${pr}/api/*`,
    `\thandle @pr${pr}_api {`,
    '\t\troute {',
    '\t\t\tforward_auth 127.0.0.1:8791 {',
    '\t\t\t\turi /auth',
    '\t\t\t}',
    `\t\t\turi strip_prefix /previews/pr-${pr}`,
    '\t\t\treverse_proxy 127.0.0.1:57347',
    '\t\t}',
    '\t}',
    '',
  )
  const out = lines.join('\n')
  assertReservedHandlerLast(out)
  return out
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
  assert.match(inserted, new RegExp(`^\\t\\t\\troot \\* ${PREVIEW_ROOT_RE}/pr-${PR.a}/${head}/dist$`, 'm'))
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
  assert.equal(result.json.removedRoot, `${PREVIEW_ROOT}/pr-${PR.a}/${sha('a')}/dist`)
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
  assert.match(after, new RegExp(`root \\* ${PREVIEW_ROOT_RE}/pr-${PR.a}/${sha('e')}/dist`))
  assert.doesNotMatch(after, new RegExp(`${PREVIEW_ROOT_RE}/pr-${PR.a}/${sha('a')}/dist`))
  assert.match(after, new RegExp(`Immutable preview of head ${sha('e')}`))
  assert.equal(countPrMatchers(after, PR.a), 2)
  assert.equal(countPrMatchers(after, PR.b), 2, 'the other route must be untouched')
  assert.equal(result.json.bytesBefore, result.json.bytesAfter)
  assert.equal(result.json.previousRoot, `${PREVIEW_ROOT}/pr-${PR.a}/${sha('a')}/dist`)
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
  assert.equal(result.json.rollback.attempted, false, 'nothing was installed, so no restore was attempted')
  assert.equal(result.json.rollback.from, null, 'a restore that never ran has no backup source')
  assert.equal(result.json.install.performed, false, 'nothing was installed')
  assert.equal(result.json.reload.performed, false, 'nothing was reloaded')
  assert.match(result.json.reload.reason, /validation-failed/)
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

test('a failing reload restores the backup, reloads the restored file and exits non-zero', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const reloadLog = path.join(box.dir, 'reload.log')
  const reloadCount = path.join(box.dir, 'reload.count')
  // The reload of the candidate fails; the rollback reload of the restored file succeeds.
  const command =
    `sha256sum < ${box.file} >> ${reloadLog}; ` +
    `n=$(cat ${reloadCount} 2>/dev/null || echo 0); echo $((n+1)) > ${reloadCount}; ` +
    `if [ "$n" = "0" ]; then echo reload-went-wrong >&2; exit 1; fi; echo reloaded-restored`

  const result = helper([
    'add',
    String(PR.a),
    sha('a'),
    '--file',
    box.file,
    '--lock',
    box.lock,
    '--reload-cmd',
    command,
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

  // The running service must end on the restored configuration, and the JSON must say so.
  const reloadedShas = read(reloadLog)
    .trim()
    .split('\n')
    .map((line) => line.split(/\s+/)[0])
  assert.equal(reloadedShas.length, 2, 'one reload of the candidate and one rollback reload of the restored file')
  assert.notEqual(reloadedShas[0], sha256Hex(before), 'the first reload ran against the candidate')
  assert.equal(reloadedShas[1], sha256Hex(before), 'the rollback reload ran against the restored bytes')
  assert.equal(result.json.reload.rollbackReload.performed, true)
  assert.equal(result.json.reload.rollbackReload.passed, true)
  assert.equal(result.json.reload.rollbackReload.exitCode, 0)
  assert.equal(result.json.reload.rolledBack, true, 'the rollback reload ran and exited 0')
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
    assert.match(after, new RegExp(`root \\* ${PREVIEW_ROOT_RE}/pr-${pr}/${Object.values(heads)[index]}/dist`))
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
    `${PREVIEW_ROOT}/pr-9002/${sha('a')}/dist`,
    `${PREVIEW_ROOT}/pr-9001`,
    `${PREVIEW_ROOT}/pr-9001/../pr-9002/${sha('a')}/dist`,
  ]) {
    const result = helper(['add', String(PR.a), sha('a'), '--dir', dir, '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 4, `${dir} must be refused with exit 4 (got ${result.status})`)
    assert.equal(result.json.error.code, 'refused')
  }
  assert.equal(read(box.file), before, 'a refused --dir must not touch the file')
})

test('the --dir override must stay inside the PR artifact root', (t) => {
  const box = sandbox(t)
  const allowed = `${PREVIEW_ROOT}/pr-${PR.high}/${sha('a')}/dist-2`
  const result = helper(['add', String(PR.high), sha('a'), '--dir', allowed, '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.artifactDir, allowed)
  assert.match(read(box.file), new RegExp(`root \\* ${allowed}$`, 'm'))
})

test('--help prints the contract without touching anything', (t) => {
  const box = sandbox(t)
  // An empty override falls back to the production default, so --help still names it; --help
  // exits before anything is read, so asserting the literal root touches no filesystem.
  const res = spawnSync(process.execPath, [SCRIPT, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, OXDECK_PREVIEW_ROOT: '' },
  })
  assert.equal(res.status, 0)
  assert.match(res.stdout, /add\/repoint\/remove/)
  assert.match(res.stdout, /flock/)
  assert.match(res.stdout, /Exit codes: 0 ok/)
  assert.match(res.stdout, /default \/srv\/0xdeck-previews\/pr-<pr>\/<sha>\/dist/)
  assert.match(res.stdout, /Node >= 22\.18 or >= 24\.2/)
  assert.equal(read(box.file), FIXTURE)
})

/* ---------------------------------------- F1: verify before reload, then roll back */

test('a rollback reload that also fails is reported as not rolled back', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const reloadLog = path.join(box.dir, 'reload.log')

  const result = helper([
    'add',
    String(PR.a),
    sha('a'),
    '--file',
    box.file,
    '--lock',
    box.lock,
    '--reload-cmd',
    `echo attempt >> ${reloadLog}; exit 1`,
  ])
  assert.equal(result.status, 7)
  assert.equal(result.json.reload.performed, true)
  assert.equal(result.json.reload.passed, false)
  assert.equal(result.json.reload.rollbackReload.performed, true, 'the restored file must be reloaded again')
  assert.equal(result.json.reload.rollbackReload.passed, false)
  assert.equal(result.json.reload.rollbackReload.exitCode, 1)
  assert.equal(result.json.reload.rolledBack, false, 'a failed rollback reload must never claim rolledBack')
  assert.equal(read(reloadLog).trim().split('\n').length, 2, 'the rollback reload must really have run')
  assert.equal(result.json.rollback.restored, true)
  assert.equal(read(box.file), before)
})

test('a verification failure after install never reloads and the JSON states it', async (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const reloadLog = path.join(box.dir, 'must-not-reload.log')
  const { run } = await import(pathToFileURL(SCRIPT).href)

  // A post-install verification failure cannot be produced through the CLI (the candidate
  // is validated first and the installed bytes are compared with it), so this drives one
  // locked cycle in-process with an injected verifier — the reviewer's reproducer.
  const options = {
    action: 'add',
    pr: PR.a,
    sha: sha('a'),
    artifactDir: `${PREVIEW_ROOT}/pr-${PR.a}/${sha('a')}/dist`,
    file: box.file,
    lock: box.lock,
    caddy: process.env.OXDECK_CADDY_BIN || 'caddy',
    reloadCmd: `echo RELOAD >> ${reloadLog}`,
    timeout: 30,
    dryRun: false,
    removeBackendRoute: false,
  }

  let failure = null
  try {
    run(options, {
      verify: () => ({
        passed: false,
        checks: [{ name: 'injected-verification-failure', passed: false }],
        reserved: { present: true, last: true },
      }),
    })
  } catch (err) {
    failure = err
  }

  assert.ok(failure, 'the injected verification failure must abort the command')
  assert.equal(failure.exitCode, 7)
  assert.equal(failure.code, 'verification-failed')
  const out = failure.out
  assert.equal(out.install.performed, true, 'the candidate was installed before the failed verification')
  assert.equal(out.verification.passed, false)
  assert.equal(out.reload.performed, false, 'a candidate that fails verification must never reach the service')
  assert.match(out.reload.reason, /verification-failed/)
  assert.equal('rolledBack' in out.reload, false, 'no reload ran, so no reload had to be rolled back')
  assert.equal(fs.existsSync(reloadLog), false, 'the reload command must not have run at all')
  assert.equal(out.rollback.attempted, true)
  assert.equal(out.rollback.restored, true)
  assert.equal(read(box.file), before, 'the file must be back at its pre-command bytes')
})

/* ------------------------------------- F2: preview-backend (@pr<N>_api) routes */

test('remove refuses while the PR still has an @pr<N>_api preview-backend route', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const matcherLine = apiMatcherLine(before, API_PR)
  assert.notEqual(matcherLine, -1, 'precondition: the fixture has the @pr<N>_api matcher')

  const result = helper(['remove', String(API_PR), '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 4, 'a removal that would leave a live preview backend behind must be refused')
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'refused')
  assert.match(
    result.json.error.message,
    new RegExp(`@pr${API_PR}_api preview-backend route on line ${matcherLine + 1}`),
    'the refusal must name the preview-backend matcher line',
  )
  assert.equal(result.json.error.detail.apiMatcherLine, matcherLine + 1)
  assert.match(result.json.error.detail.hint, /--remove-backend-route/)
  assert.equal(read(box.file), before, 'a refused remove must not change the file')
  assert.deepEqual(backupFiles(box.dir), [], 'a refused remove must not write a backup')
  assert.equal(countPrMatchers(read(box.file), API_PR), 2, 'the static route must still be there')
})

test('remove --remove-backend-route retires the @pr<N>_api route with the static one', (t) => {
  const box = sandbox(t)
  const result = helper(['remove', String(API_PR), '--remove-backend-route', '--file', box.file, '--lock', box.lock])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.ok, true)
  assert.ok(result.json.removedApiLines > 0, 'the preview-backend lines must be counted in the result')
  assert.equal(result.json.verification.passed, true)
  assert.equal(
    result.json.verification.checks.find((check) => check.name === 'target-api-absent').passed,
    true,
    'verification must prove the preview backend is gone',
  )

  const after = read(box.file)
  assert.equal(countPrMatchers(after, API_PR), 0)
  assert.doesNotMatch(after, new RegExp(`@pr${API_PR}_api`))
  assert.doesNotMatch(after, new RegExp(`handle @pr${API_PR}_api`))
  assert.doesNotMatch(after, new RegExp(`PR #${API_PR}\\b`))
  assert.doesNotMatch(after, /127\.0\.0\.1:57347/, 'the preview-backend proxy must go with its route')

  // One contiguous deletion: everything else is byte-identical to the reviewed file.
  const deletion = pureInsertion(after, FIXTURE)
  assert.notEqual(deletion, null, 'removing both blocks must be a single contiguous deletion')
  assert.deepEqual(previewPrReferences(deletion.inserted.join('\n')), [API_PR])
  for (const pr of FIXTURE_STATIC_PRS) assert.equal(countPrMatchers(after, pr), 2, `pr ${pr} must survive`)
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0)
})

test('add and repoint keep a surviving @pr<N>_api route as a warning, not a refusal', (t) => {
  const box = sandbox(t)
  fs.writeFileSync(box.file, withApiRoute(FIXTURE, PR.other))

  const added = helper(['add', String(PR.other), sha('f'), '--file', box.file, '--lock', box.lock])
  assert.equal(added.status, 0, added.stderr)
  assert.ok(
    added.json.warnings.some((warning) => new RegExp(`@pr${PR.other}_api preview-backend route`).test(warning)),
    'the surviving preview backend must be reported as a warning',
  )
  assert.match(
    read(box.file),
    new RegExp(`@pr${PR.other}_api path /previews/pr-${PR.other}/api/\\*`),
    'add must not touch the preview-backend route',
  )

  const repointed = helper(['repoint', String(PR.other), sha('e'), '--file', box.file, '--lock', box.lock])
  assert.equal(repointed.status, 0, repointed.stderr)
  assert.match(read(box.file), new RegExp(`@pr${PR.other}_api path`), 'a re-point must keep the preview backend too')

  const refused = helper(['remove', String(PR.other), '--file', box.file, '--lock', box.lock])
  assert.equal(refused.status, 4, 'retirement must refuse while the preview-backend route exists')
  assert.equal(countPrMatchers(read(box.file), PR.other), 2, 'the refused retirement must leave both blocks alone')

  const retired = helper(['remove', String(PR.other), '--remove-backend-route', '--file', box.file, '--lock', box.lock])
  assert.equal(retired.status, 0, retired.stderr)
  const after = read(box.file)
  assert.doesNotMatch(after, new RegExp(`@pr${PR.other}_api`))
  assert.equal(countPrMatchers(after, PR.other), 0)
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0)
})

test('--remove-backend-route is refused where it does not apply', (t) => {
  const box = sandbox(t)
  const before = read(box.file)

  const noApi = helper(['remove', '285', '--remove-backend-route', '--file', box.file, '--lock', box.lock])
  assert.equal(noApi.status, 4, 'the opt-in without a preview-backend route must be refused, not ignored')
  assert.match(noApi.json.error.message, /no @pr285_api preview-backend route/)
  assert.equal(read(box.file), before, 'a refused remove must not change the file')

  const wrongAction = helper([
    'add',
    String(PR.a),
    sha('a'),
    '--remove-backend-route',
    '--file',
    box.file,
    '--lock',
    box.lock,
  ])
  assert.equal(wrongAction.status, 2, 'the flag is a usage error outside remove')
  assert.match(wrongAction.json.error.message, /only applies to remove/)
  assert.equal(read(box.file), before)
})

/* ------------------------------- F5: retirement of a fixture-native route */

test('remove retires a fixture-native route the helper never added', (t) => {
  const box = sandbox(t)
  let previous = FIXTURE
  for (const pr of [285, 309]) {
    const result = helper(['remove', String(pr), '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 0, `remove ${pr}: ${result.stderr}`)
    assert.equal(result.json.verification.passed, true)
    const after = read(box.file)
    const deletion = pureInsertion(after, previous)
    assert.notEqual(deletion, null, `remove ${pr} must delete one contiguous range and change nothing else`)
    assert.deepEqual(previewPrReferences(deletion.inserted.join('\n')), [pr])
    assert.equal(countPrMatchers(after, pr), 0)
    previous = after
  }
  const after = read(box.file)
  for (const pr of [API_PR, 296]) assert.equal(countPrMatchers(after, pr), 2, `pr ${pr} must survive`)
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0)
})

test('a concurrent add, add and fixture-native remove all survive the lock', async (t) => {
  const box = sandbox(t)
  const results = await Promise.all([
    helperAsync(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock]),
    helperAsync(['add', String(PR.b), sha('b'), '--file', box.file, '--lock', box.lock]),
    helperAsync(['remove', '309', '--file', box.file, '--lock', box.lock]),
  ])
  for (const [index, result] of results.entries()) assert.equal(result.status, 0, `invocation ${index}: ${result.stderr}`)

  const after = read(box.file)
  assert.equal(countPrMatchers(after, 309), 0, 'the retired fixture route must be gone')
  assert.equal(countPrMatchers(after, PR.a), 2, 'the concurrent add must survive')
  assert.equal(countPrMatchers(after, PR.b), 2, 'the concurrent add must survive')
  for (const pr of [285, API_PR, 296]) assert.equal(countPrMatchers(after, pr), 2, `pr ${pr} must be untouched`)
  assertReservedHandlerLast(after)
  assert.equal(validate(box.file).status, 0)
})

/* --------------------------------------------------- F3: strict --dir value */

test('--dir is character-validated before anything is read or written', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  const baseDir = `${PREVIEW_ROOT}/pr-${PR.a}/${sha('a')}`
  const rejected = [
    `${baseDir}/a b/dist`,
    `${baseDir}/x\n\t\t\trespond "injected" 200\n\t\t\t#`,
    `${baseDir}/x\t/dist`,
    `${baseDir}/x#y/dist`,
    `${baseDir}/dist\r`,
  ]
  for (const dir of rejected) {
    const result = helper(['add', String(PR.a), sha('a'), '--dir', dir, '--file', box.file, '--lock', box.lock])
    assert.equal(result.status, 2, `${JSON.stringify(dir)} must be a usage error, got ${result.status}`)
    assert.equal(result.json.error.code, 'usage')
    assert.match(result.json.error.message, /--dir may only contain/)
  }
  assert.equal(read(box.file), before, 'a rejected --dir must not touch the file')
  assert.deepEqual(backupFiles(box.dir), [], 'a rejected --dir must not write a backup')
  assert.deepEqual(candidateFiles(box.dir), [], 'a rejected --dir must not write a candidate')

  // Legal but unusual characters are still accepted and land in the block verbatim.
  const allowed = `${baseDir}/head.v2_a-b/dist-1`
  const accepted = helper(['add', String(PR.a), sha('a'), '--dir', allowed, '--file', box.file, '--lock', box.lock])
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.equal(accepted.json.artifactDir, allowed)
  assert.match(read(box.file), new RegExp(`root \\* ${allowed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'))
})

/* --------------------------------------------- F4: unique backup file names */

test('two same-second edits of one PR keep distinct backups', (t) => {
  const box = sandbox(t)
  const before = read(box.file)
  assert.equal(helper(['add', String(PR.a), sha('a'), '--file', box.file, '--lock', box.lock]).status, 0)
  const afterAdd = read(box.file)

  // Pre-create the second-resolution backup names the next runs may pick (one second
  // either side of now), so the collision is exercised regardless of clock resolution.
  const sentinels = []
  for (let offset = -1; offset <= 2; offset += 1) {
    const name = `Caddyfile.bak-route-repoint-pr${PR.a}-${utcSeconds(new Date(Date.now() + offset * 1000))}`
    fs.writeFileSync(path.join(box.dir, name), `sentinel ${name}`)
    sentinels.push(name)
  }

  assert.equal(helper(['repoint', String(PR.a), sha('b'), '--file', box.file, '--lock', box.lock]).status, 0)
  const afterRepoint = read(box.file)
  assert.equal(helper(['repoint', String(PR.a), sha('c'), '--file', box.file, '--lock', box.lock]).status, 0)

  for (const name of sentinels) {
    assert.match(read(path.join(box.dir, name)), /^sentinel /, `${name} must never be overwritten`)
  }

  const names = backupFiles(box.dir).filter((name) => !sentinels.includes(name))
  assert.equal(names.length, 3, 'add and both re-points must each keep their own pre-image')
  assert.equal(
    names.filter((name) => /-\d{8}T\d{6}Z-\d+$/.test(name)).length,
    2,
    'both re-point pre-images had to avoid a name that was already taken',
  )
  const contents = names.map((name) => read(path.join(box.dir, name)))
  assert.equal(new Set(contents).size, 3, 'the three pre-images must be three different states')
  assert.equal(contents.includes(before), true, 'the add pre-image is the file before any edit')
  assert.equal(contents.includes(afterAdd), true, 'the first re-point pre-image is the added file')
  assert.equal(contents.includes(afterRepoint), true, 'the second re-point pre-image is the first re-point')
})

/* -------------------------------------------- F7: --dir symlink confinement */

test('a --dir that resolves through a symlink outside the PR root is refused', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '0xdeck-prevroot-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const box = sandbox(t)
  const before = read(box.file)
  const prRoot = path.join(root, `pr-${PR.a}`)
  const outside = path.join(root, 'outside')
  fs.mkdirSync(path.join(prRoot, 'real', 'dist'), { recursive: true })
  fs.mkdirSync(path.join(outside, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(root, `real-pr-${PR.b}`, sha('b'), 'dist'), { recursive: true })

  try {
    fs.symlinkSync(path.join(outside, 'dist'), path.join(prRoot, 'escape'), 'dir')
    fs.symlinkSync(path.join(prRoot, 'real'), path.join(prRoot, 'inside'), 'dir')
    fs.symlinkSync(path.join(root, `real-pr-${PR.b}`), path.join(root, `pr-${PR.b}`), 'dir')
  } catch (err) {
    if (!['EPERM', 'ENOSYS', 'EACCES', 'EINVAL'].includes(err?.code)) throw err
    t.skip(`this platform cannot create symlinks (${err?.code})`)
    return
  }

  const env = { OXDECK_PREVIEW_ROOT: root }
  const escaped = helper(
    ['add', String(PR.a), sha('a'), '--dir', path.join(prRoot, 'escape', 'dist'), '--file', box.file, '--lock', box.lock],
    env,
  )
  assert.equal(escaped.status, 4, 'a symlink that escapes the PR root must be refused')
  assert.match(escaped.json.error.message, /symlink/)
  assert.equal(read(box.file), before, 'a refused --dir must not touch the file')
  assert.deepEqual(backupFiles(box.dir), [], 'a refused --dir must not write a backup')

  const inside = helper(
    ['add', String(PR.a), sha('a'), '--dir', path.join(prRoot, 'inside', 'dist'), '--file', box.file, '--lock', box.lock],
    env,
  )
  assert.equal(inside.status, 0, inside.stderr)
  assert.equal(
    inside.json.artifactDir,
    path.join(prRoot, 'real', 'dist'),
    'the confined path must be the resolved one, so root * lands where it was checked',
  )
  assert.match(read(box.file), new RegExp(`root \\* ${path.join(prRoot, 'real', 'dist')}$`, 'm'))

  const symlinkedRoot = helper(
    [
      'add',
      String(PR.b),
      sha('b'),
      '--dir',
      path.join(root, `pr-${PR.b}`, sha('b'), 'dist'),
      '--file',
      box.file,
      '--lock',
      box.lock,
    ],
    env,
  )
  assert.equal(symlinkedRoot.status, 4, 'a symlinked PR root must be refused')
  assert.match(symlinkedRoot.json.error.message, /through a symlink/)
})
