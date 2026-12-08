#!/usr/bin/env node
/**
 * preview-route.mjs — the only supported way to add, re-point or remove an 0xDeck
 * preview route.
 *
 * Why this exists
 * ---------------
 * `/etc/caddy/Caddyfile` is single shared mutable state: several agents add, re-point
 * and retire per-PR preview routes over the course of a day. On 2026-12-06 a scoped
 * cleanup of `pr-308` also removed `@pr309` (added seconds earlier by another task),
 * because the writer edited a stale copy of the file. "Back up, validate, reload" does
 * not protect against a concurrent writer; only a lock plus a read *inside* the lock
 * does.
 *
 * Contract
 * --------
 *   add     <pr> <full-sha> [--dir <artifact-dir>]   insert a new preview route
 *   repoint <pr> <full-sha> [--dir <artifact-dir>]   re-point this PR's own route
 *   remove  <pr> [--remove-backend-route]            delete exactly that route
 *
 * Every command takes an exclusive `flock(2)` on `/var/lock/caddyfile.lock` for the
 * whole read → edit → validate → install → verify → reload cycle, re-reads the
 * configuration inside the lock, and refuses a wrong-state edit (`add` when the route
 * exists, `repoint`/`remove` when it does not). A timestamped backup is written, the
 * candidate is validated with `caddy validate`, installed atomically and verified from
 * disk, and only a verified candidate is reloaded, so an edit that verification rejects
 * never reaches the service. Any failure restores the backup and exits non-zero; the JSON
 * states exactly what was installed and what was reloaded.
 *
 * A PR may also have an `@pr<N>_api` preview-backend route in front of its own isolated
 * backend (`pr-287` does). `remove` refuses while that route exists, because retiring the
 * static preview would otherwise leave a live gated preview-backend route behind; the
 * `--remove-backend-route` opt-in takes that matcher, its handler and its comment with
 * the static route. `add`/`repoint` keep such a route and only warn about it.
 *
 * Route ownership (see .agents/runtimes/hostinger-pargali.md): a Coder may add or
 * re-point its own PR route; only the Orchestrator removes a route during retirement.
 *
 * Exit codes
 * ----------
 *   0 ok · 2 usage · 3 environment (flock/caddy/file/root) · 4 refused (wrong state or
 *   disallowed target) · 5 lock timeout · 6 validation failed · 7 install/reload/
 *   verification failed. Codes 6 and 7 leave the file at its pre-command bytes.
 *
 * Usage: node scripts/preview-route.mjs <add|repoint|remove> ... [options]
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(import.meta.url)

/** Live configuration path; only a run against this path reloads the service. */
const LIVE_FILE = '/etc/caddy/Caddyfile'
/** Exclusive advisory lock held for the whole read-modify-validate-reload cycle. */
const LIVE_LOCK = '/var/lock/caddyfile.lock'
/**
 * Every preview route must point inside this root, never at the canonical build.
 * `OXDECK_PREVIEW_ROOT` exists only so the tests (and a staging copy) can exercise the
 * confinement against a throwaway root instead of the served one; it never widens the
 * confinement, it only relocates it for a copy.
 */
const PREVIEW_ROOT = (process.env.OXDECK_PREVIEW_ROOT || '/srv/0xdeck-previews').replace(/\/+$/, '')
/** The protected gate that fronts both the canonical app and every preview route. */
const GATE = '127.0.0.1:8791'
/** The unconditionally last `/previews` matcher: the reserved explicit-response handler. */
const RESERVED_MATCHER = '@previews path /previews /previews/*'
/** Comment line that introduces the bare-prefix redirect (matches the file's style). */
const BARE_COMMENT = '# Bare prefix (no trailing slash): gate first, then the canonical slashed URL.'
const DEFAULT_RELOAD = 'systemctl reload caddy'

/** Set by the outer process for the flock-guarded child; never set it by hand. */
const LOCK_HELD_ENV = 'OXDECK_PREVIEW_ROUTE_LOCK_HELD'
const LOCK_START_ENV = 'OXDECK_PREVIEW_ROUTE_LOCK_T0'

const EXIT = {
  ok: 0,
  usage: 2,
  environment: 3,
  refused: 4,
  lockTimeout: 5,
  validation: 6,
  apply: 7,
}

const HELP = `preview-route.mjs — exclusive-flock locked add/repoint/remove for an 0xDeck Caddy preview route

  node scripts/preview-route.mjs add     <pr> <full-40-hex-sha> [--dir <dir>] [options]
  node scripts/preview-route.mjs repoint <pr> <full-40-hex-sha> [--dir <dir>] [options]
  node scripts/preview-route.mjs remove  <pr> [--remove-backend-route] [options]

Options
  --file <path>        Caddyfile to edit (default ${LIVE_FILE}). A run against this
                       path is "live": it requires root and reloads the service
  --lock <path>        lock file (default ${LIVE_LOCK})
  --dir <path>         artifact directory for add/repoint
                       (default ${PREVIEW_ROOT}/pr-<pr>/<sha>/dist; must stay inside
                       ${PREVIEW_ROOT}/pr-<pr>/, may only use A-Z a-z 0-9 . _ / -, and is
                       confined after symlink resolution)
  --caddy <path>       caddy binary (default $OXDECK_CADDY_BIN or "caddy")
  --reload-cmd <cmd>   reload command run through /bin/sh (default "${DEFAULT_RELOAD}";
                       only a live run reloads unless this is given explicitly)
  --remove-backend-route
                       remove (only) also takes this PR's @pr<pr>_api preview-backend
                       matcher, its handler and its comment; without it a remove refuses
                       while that route still exists, because its backend is a separate
                       service that has to be retired on purpose
  --timeout <seconds>  lock wait before giving up (default 30)
  --dry-run            compute and validate the candidate, change nothing
  -h, --help           this text

Runtime
  Node >= 22.18 or >= 24.2 (import.meta.main). An older runtime is refused with exit 3
  and a JSON error instead of exiting 0 without printing a result.

The result is printed as one JSON object on stdout. Exit codes: 0 ok, 2 usage,
3 environment, 4 refused (wrong state or disallowed target), 5 lock timeout,
6 validation failed, 7 install/reload/verification failed (6 and 7 leave the file
at its pre-command bytes).
`

/* ------------------------------------------------------------------ errors */

class CliError extends Error {
  constructor(exitCode, code, message, detail) {
    super(message)
    this.exitCode = exitCode
    this.code = code
    this.detail = detail
    this.out = null
  }
}

const usageError = (message) => new CliError(EXIT.usage, 'usage', message)
const environmentError = (message, detail) => new CliError(EXIT.environment, 'environment', message, detail)
const refuse = (message, detail) => new CliError(EXIT.refused, 'refused', message, detail)

/* --------------------------------------------------------------- utilities */

function utcStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(
    d.getUTCMinutes(),
  )}${p(d.getUTCSeconds())}Z`
}

function tail(text, limit = 2000) {
  const s = String(text ?? '')
  return s.length > limit ? `…${s.slice(s.length - limit)}` : s
}

function realpathOrResolve(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/* ---------------------------------------------------------- line helpers */

/**
 * Net brace depth of one Caddyfile line. `#` opens a comment; the `{path}` / `{uri}`
 * placeholders this file uses are balanced within their own line, so the per-line delta
 * is exact for the blocks this helper writes and matches.
 */
function braceDelta(line) {
  let depth = 0
  for (const ch of line) {
    if (ch === '#') break
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
  }
  return depth
}

/** Index of the line closing the block that opens at `openIdx`. */
function findBlockEnd(lines, openIdx, what) {
  let depth = 0
  for (let i = openIdx; i < lines.length; i += 1) {
    depth += braceDelta(lines[i])
    if (depth === 0) {
      if (i === openIdx) throw refuse(`cannot parse ${what}: it opens and closes on line ${openIdx + 1}`)
      return i
    }
  }
  throw refuse(`cannot parse ${what}: unterminated block starting at line ${openIdx + 1}`)
}

const isComment = (line) => /^\s*#/.test(line)
const isBlank = (line) => /^\s*$/.test(line)

function indexOfMatch(lines, re, from = 0) {
  for (let i = from; i < lines.length; i += 1) if (re.test(lines[i])) return i
  return -1
}

function countMatches(lines, re) {
  let n = 0
  for (const line of lines) if (re.test(line)) n += 1
  return n
}

const prMatcherRe = (pr) => new RegExp(`^\\s*@pr${pr}\\s+path\\s+/previews/pr-${pr}/\\*\\s*$`)
const prBareMatcherRe = (pr) => new RegExp(`^\\s*@pr${pr}_bare\\s+path\\s+/previews/pr-${pr}\\s*$`)
const prHandlerRe = (pr) => new RegExp(`^\\s*handle\\s+@pr${pr}\\s*\\{\\s*$`)
const prBareHandlerRe = (pr) => new RegExp(`^\\s*handle\\s+@pr${pr}_bare\\s*\\{\\s*$`)
const prApiMatcherRe = (pr) => new RegExp(`^\\s*@pr${pr}_api\\s+path\\s+/previews/pr-${pr}(?:/|\\s)`)
const prApiHandlerRe = (pr) => new RegExp(`^\\s*handle\\s+@pr${pr}_api\\s*\\{\\s*$`)
const anyPreviewMatcherRe = /^\s*@[A-Za-z0-9_]+\s+path\s+.*\/previews(?:\s|\/|\*|$)/
const reservedMatcherRe = /^\s*@previews\s+path\s+\/previews\s+\/previews\/\*\s*$/
const reservedHandlerRe = /^\s*handle\s+@previews\s*\{\s*$/
const previewPrReferenceRe = /\/previews\/pr-(\d+)/g

/* -------------------------------------------------------- route inspection */

/** Walk up over the contiguous comment lines introducing the line at `idx`. */
function commentBlockStart(lines, idx) {
  let i = idx
  while (i > 0 && isComment(lines[i - 1])) i -= 1
  return i
}

/**
 * Locate the reserved `/previews` handler and prove it is the last `/previews` matcher
 * and answers explicitly, so a retired or unknown prefix can never reach the canonical app.
 */
function inspectReserved(lines) {
  const checks = []
  const push = (name, passed, detail) => checks.push(detail === undefined ? { name, passed } : { name, passed, detail })

  const matcherIdx = indexOfMatch(lines, reservedMatcherRe)
  const copies = countMatches(lines, reservedMatcherRe)
  const previewMatchers = []
  for (let i = 0; i < lines.length; i += 1) if (anyPreviewMatcherRe.test(lines[i])) previewMatchers.push(i)
  const lastPreviewMatcher = previewMatchers.length > 0 ? previewMatchers[previewMatchers.length - 1] : -1

  push('reserved-matcher-present', matcherIdx !== -1)
  push('reserved-matcher-unique', copies === 1, `${copies} occurrence(s) of "${RESERVED_MATCHER}"`)
  push(
    'reserved-matcher-last',
    matcherIdx !== -1 && lastPreviewMatcher === matcherIdx,
    matcherIdx === -1 ? 'reserved matcher missing' : `last /previews matcher is on line ${lastPreviewMatcher + 1}`,
  )

  let handlerIdx = -1
  let handlerEnd = -1
  let explicit = false
  if (matcherIdx !== -1) {
    handlerIdx = indexOfMatch(lines, reservedHandlerRe, matcherIdx)
    if (handlerIdx !== -1 && handlerIdx - matcherIdx <= 2) {
      handlerEnd = findBlockEnd(lines, handlerIdx, 'the reserved /previews handler')
      for (let i = handlerIdx; i <= handlerEnd; i += 1) if (/^\s*respond\b/.test(lines[i])) explicit = true
    }
  }
  push('reserved-handler-present', handlerEnd !== -1)
  push(
    'reserved-explicit-response',
    explicit,
    'the reserved handler must answer explicitly (respond 410/404) instead of falling through',
  )

  return {
    matcherIdx,
    startIdx: matcherIdx === -1 ? -1 : commentBlockStart(lines, matcherIdx),
    handlerIdx,
    handlerEnd,
    checks,
    ok: checks.every((c) => c.passed),
  }
}

/**
 * Find the route block for one PR. Returns null when the PR has no route; throws when the
 * route is present but shaped differently from what this helper may safely edit.
 */
function findPrBlock(lines, pr) {
  const matcherIdx = indexOfMatch(lines, prMatcherRe(pr))
  const bareIdx = indexOfMatch(lines, prBareMatcherRe(pr))
  if (matcherIdx === -1 && bareIdx === -1) return null
  if (matcherIdx === -1) {
    throw refuse(`pr ${pr} has a bare-prefix redirect but no @pr${pr} matcher; refusing to touch it`, {
      bareMatcherLine: bareIdx + 1,
    })
  }
  if (countMatches(lines, prMatcherRe(pr)) !== 1 || countMatches(lines, prHandlerRe(pr)) !== 1) {
    throw refuse(`pr ${pr} has an ambiguous @pr${pr} block; refusing to touch it`)
  }
  if (countMatches(lines, prBareMatcherRe(pr)) > 1) {
    throw refuse(`pr ${pr} has ${countMatches(lines, prBareMatcherRe(pr))} bare redirects; refusing to touch it`)
  }

  const handlerIdx = indexOfMatch(lines, prHandlerRe(pr), matcherIdx)
  if (handlerIdx === -1 || handlerIdx - matcherIdx > 2) {
    throw refuse(`pr ${pr}: the @pr${pr} matcher is not followed by "handle @pr${pr} {"; refusing`)
  }
  const handlerEnd = findBlockEnd(lines, handlerIdx, `the @pr${pr} handler`)

  let end = handlerEnd
  if (bareIdx !== -1) {
    if (bareIdx < handlerEnd) {
      throw refuse(`pr ${pr}: the bare-prefix redirect sits inside the @pr${pr} handler; refusing`)
    }
    const bareHandlerIdx = indexOfMatch(lines, prBareHandlerRe(pr), bareIdx)
    if (bareHandlerIdx === -1 || bareHandlerIdx - bareIdx > 2) {
      throw refuse(`pr ${pr}: the bare-prefix matcher is not followed by its handler; refusing`)
    }
    end = findBlockEnd(lines, bareHandlerIdx, `the @pr${pr}_bare handler`)
  }

  const start = commentBlockStart(lines, matcherIdx)
  // A single trailing blank line belongs to the block, so add/remove round-trip byte-exactly.
  const removeEnd = end + 1 < lines.length && isBlank(lines[end + 1]) ? end + 2 : end + 1

  const slice = lines.slice(start, removeEnd).join('\n')
  const foreign = new Set()
  for (const m of slice.matchAll(previewPrReferenceRe)) if (Number(m[1]) !== pr) foreign.add(Number(m[1]))
  if (foreign.size > 0) {
    throw refuse(`pr ${pr}: the surrounding block also mentions pr ${[...foreign].join(', ')}; refusing to edit it`)
  }

  return { matcherIdx, handlerIdx, handlerEnd, bareIdx, end, start, removeEnd, hasBare: bareIdx !== -1 }
}

/**
 * Find the optional `@pr<N>_api` preview-backend block: its matcher, the `handle` that
 * follows it, and the comment block that introduces them. Returns null when the PR has no
 * preview backend; throws when it is present but shaped ambiguously. The trailing blank
 * line belongs to the block, exactly like `findPrBlock`, so the two blocks splice out
 * byte-exactly.
 */
function findPrApiBlock(lines, pr) {
  const matcherIdx = indexOfMatch(lines, prApiMatcherRe(pr))
  if (matcherIdx === -1) return null
  const matchers = countMatches(lines, prApiMatcherRe(pr))
  const handlers = countMatches(lines, prApiHandlerRe(pr))
  if (matchers !== 1 || handlers !== 1) {
    throw refuse(
      `pr ${pr} has ${matchers} @pr${pr}_api matcher(s) and ${handlers} handler(s); refusing to touch it`,
      { apiMatcherLine: matcherIdx + 1 },
    )
  }
  const handlerIdx = indexOfMatch(lines, prApiHandlerRe(pr), matcherIdx)
  if (handlerIdx === -1 || handlerIdx - matcherIdx > 2) {
    throw refuse(
      `pr ${pr}: the @pr${pr}_api matcher on line ${matcherIdx + 1} is not followed by "handle @pr${pr}_api {"; refusing`,
      { apiMatcherLine: matcherIdx + 1 },
    )
  }
  const handlerEnd = findBlockEnd(lines, handlerIdx, `the @pr${pr}_api handler`)
  const start = commentBlockStart(lines, matcherIdx)
  const removeEnd = handlerEnd + 1 < lines.length && isBlank(lines[handlerEnd + 1]) ? handlerEnd + 2 : handlerEnd + 1

  const slice = lines.slice(start, removeEnd).join('\n')
  const foreign = new Set()
  for (const m of slice.matchAll(previewPrReferenceRe)) if (Number(m[1]) !== pr) foreign.add(Number(m[1]))
  if (foreign.size > 0) {
    throw refuse(`pr ${pr}: the @pr${pr}_api region also mentions pr ${[...foreign].join(', ')}; refusing to edit it`)
  }

  return { matcherIdx, handlerIdx, handlerEnd, start, removeEnd }
}

/** The `root *` target of a block. */
function blockRootDir(lines, block) {
  for (let i = block.matcherIdx; i <= block.handlerEnd; i += 1) {
    const m = /^\s*root\s+\*\s+(\S+)\s*$/.exec(lines[i])
    if (m) return m[1]
  }
  return null
}

/* ---------------------------------------------------------- block builder */

function buildBlockLines(pr, sha, artifactDir) {
  // Matcher names carry no dash (@pr285); the URL prefix and artifact dir do (/previews/pr-285/).
  const p = `pr${pr}`
  const route = `pr-${pr}`
  return [
    `\t# PR #${pr} — preview route.`,
    `\t# Immutable preview of head ${sha}.`,
    `\t# Maintained by scripts/preview-route.mjs (locked helper): do not hand edit, and never`,
    `\t# point this route outside ${PREVIEW_ROOT}/pr-${pr}/.`,
    `\t# The gate authenticates the ORIGINAL URL first, then the prefix is stripped and`,
    `\t# the file lookup is confined to this immutable head directory. Hashed assets`,
    `\t# are served by a real file handler before the SPA fallback, so a missing`,
    `\t# asset is a 404 rather than index.html. API/WebSocket calls stay on the existing`,
    `\t# protected upstream, exactly like every other static preview route.`,
    `\t@${p} path /previews/${route}/*`,
    `\thandle @${p} {`,
    `\t\troute {`,
    `\t\t\tforward_auth ${GATE} {`,
    `\t\t\t\turi /auth`,
    `\t\t\t}`,
    `\t\t\troot * ${artifactDir}`,
    `\t\t\turi strip_prefix /previews/${route}`,
    `\t\t\t@${p}_assets path /assets/*`,
    `\t\t\thandle @${p}_assets {`,
    `\t\t\t\tfile_server`,
    `\t\t\t}`,
    `\t\t\thandle {`,
    `\t\t\t\ttry_files {path} /index.html`,
    `\t\t\t\tfile_server`,
    `\t\t\t}`,
    `\t\t}`,
    `\t}`,
    '',
    `\t${BARE_COMMENT}`,
    `\t@${p}_bare path /previews/${route}`,
    `\thandle @${p}_bare {`,
    `\t\troute {`,
    `\t\t\tforward_auth ${GATE} {`,
    `\t\t\t\turi /auth`,
    `\t\t\t}`,
    `\t\t\tredir * /previews/${route}/ 308`,
    `\t\t}`,
    `\t}`,
  ]
}

/* ---------------------------------------------------------------- diffing */

/** Common prefix/suffix split: `before === prefix + removed + suffix`. */
function singleEdit(before, after) {
  let p = 0
  const max = Math.min(before.length, after.length)
  while (p < max && before[p] === after[p]) p += 1
  let s = 0
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) {
    s += 1
  }
  return {
    prefix: before.slice(0, p),
    removed: before.slice(p, before.length - s),
    inserted: after.slice(p, after.length - s),
    suffix: before.slice(before.length - s),
  }
}

/* ---------------------------------------------------------- command steps */

function readTarget(file) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    throw environmentError(`cannot stat ${file}`, { file })
  }
  if (!stat.isFile()) throw environmentError(`${file} is not a regular file`)
  try {
    return { content: fs.readFileSync(file, 'utf8'), stat }
  } catch (err) {
    throw environmentError(`cannot read ${file}`, { reason: String(err?.message ?? err) })
  }
}

function validateCandidate({ target, candidate, pr, caddy, stamp }) {
  // The candidate is written next to the target, not in /tmp, so a relative import in a
  // real Caddyfile would still resolve; it is removed on success and kept on failure.
  const candidatePath = `${target}.candidate-route-pr${pr}-${stamp}`
  try {
    fs.writeFileSync(candidatePath, candidate)
  } catch (err) {
    throw environmentError(`cannot write the candidate ${candidatePath}`, { reason: String(err?.message ?? err) })
  }
  const res = spawnSync(caddy, ['validate', '--config', candidatePath, '--adapter', 'caddyfile'], { encoding: 'utf8' })
  if (res.error && res.error.code === 'ENOENT') {
    throw environmentError(`caddy binary not found: ${caddy}`, { hint: 'pass --caddy <path> or set OXDECK_CADDY_BIN' })
  }
  const passed = res.status === 0
  const result = {
    command: `${caddy} validate --config ${candidatePath} --adapter caddyfile`,
    passed,
    exitCode: res.status,
    output: tail(`${res.stdout ?? ''}${res.stderr ?? ''}`),
    candidatePath: passed ? null : candidatePath,
  }
  if (passed) {
    try {
      fs.unlinkSync(candidatePath)
    } catch {
      /* scratch file only */
    }
  }
  return result
}

function writeBackup({ target, content, action, pr, stamp }) {
  // `stamp` is second-resolution, so two same-action edits of the same PR inside one
  // second would collide. O_EXCL keeps today's name for the first backup of a second and
  // suffixes `-2`, `-3`, … for the rest: an existing pre-image is never overwritten.
  const base = `${target}.bak-route-${action}-pr${pr}-${stamp}`
  let backupPath = null
  for (let attempt = 1; attempt <= 1000 && backupPath === null; attempt += 1) {
    const candidatePath = attempt === 1 ? base : `${base}-${attempt}`
    let fd
    try {
      fd = fs.openSync(candidatePath, 'wx', 0o644)
    } catch (err) {
      if (err?.code === 'EEXIST') continue
      throw environmentError(`cannot write the backup ${candidatePath}`, { reason: String(err?.message ?? err) })
    }
    try {
      fs.writeSync(fd, content)
    } finally {
      fs.closeSync(fd)
    }
    backupPath = candidatePath
  }
  if (backupPath === null) throw environmentError(`cannot find an unused backup name next to ${target}`)
  if (fs.readFileSync(backupPath, 'utf8') !== content) throw environmentError(`backup verification failed: ${backupPath}`)
  return backupPath
}

/** Replace `target` atomically, so a reader never sees a half-written Caddyfile. */
function installAtomically({ target, content, stat }) {
  const dir = path.dirname(target)
  const tmp = path.join(dir, `.${path.basename(target)}.tmp-${process.pid}-${Date.now()}`)
  try {
    fs.writeFileSync(tmp, content)
    fs.chmodSync(tmp, stat.mode & 0o7777)
    if (typeof process.geteuid === 'function' && process.geteuid() === 0) {
      try {
        fs.chownSync(tmp, stat.uid, stat.gid)
      } catch {
        /* best effort: ownership already matches when running as the file owner */
      }
    }
    const fd = fs.openSync(tmp, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, target)
    try {
      const dirFd = fs.openSync(dir, 'r')
      try {
        fs.fsyncSync(dirFd)
      } finally {
        fs.closeSync(dirFd)
      }
    } catch {
      /* directory fsync is best effort */
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* already gone */
    }
    throw err
  }
  return { method: 'atomic-rename', performed: true }
}

/**
 * Restore, but never lose the JSON when the restore itself fails: the review is about a
 * record that disagrees with the running state, so a failed restore must be reported too.
 */
function restoreOrRecord(args) {
  try {
    return restoreBackup(args)
  } catch (err) {
    return { attempted: true, restored: false, from: args.backupPath, reason: String(err?.message ?? err) }
  }
}

/**
 * Reload the restored configuration after a reload of the candidate already ran. Reports
 * `performed: false` — never a silent success — when nothing can be re-run.
 */
function reloadAfterRestore(command, rollback) {
  if (!rollback || rollback.restored !== true) {
    return { command, performed: false, passed: false, reason: 'not-reloaded: the backup was not restored' }
  }
  try {
    return runReload(command)
  } catch (err) {
    return { command, performed: false, passed: false, reason: String(err?.message ?? err) }
  }
}

function restoreBackup({ target, backupPath, beforeContent, stat }) {
  const restored = fs.readFileSync(backupPath, 'utf8')
  installAtomically({ target, content: restored, stat })
  const now = fs.readFileSync(target, 'utf8')
  return { attempted: true, restored: now === beforeContent, from: backupPath, bytes: Buffer.byteLength(now) }
}

function runReload(command) {
  const res = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
  if (res.error && res.error.code === 'ENOENT') throw environmentError('/bin/sh is not available for --reload-cmd')
  return {
    command,
    performed: true,
    passed: res.status === 0,
    exitCode: res.status,
    output: tail(`${res.stdout ?? ''}${res.stderr ?? ''}`),
  }
}

/** Post-install semantic verification, read back from disk. */
function verifyInstalled({ content, pr, action, artifactDir }) {
  const lines = content.split('\n')
  const checks = []
  const push = (name, passed, detail) => checks.push(detail === undefined ? { name, passed } : { name, passed, detail })

  const reserved = inspectReserved(lines)
  for (const check of reserved.checks) checks.push({ ...check })

  const matcherCount = countMatches(lines, prMatcherRe(pr))
  const bareCount = countMatches(lines, prBareMatcherRe(pr))
  const handlerCount = countMatches(lines, prHandlerRe(pr))
  const bareHandlerCount = countMatches(lines, prBareHandlerRe(pr))
  let block = null
  try {
    block = findPrBlock(lines, pr)
  } catch {
    block = null
  }

  if (action === 'remove') {
    const apiMatchers = countMatches(lines, prApiMatcherRe(pr))
    const apiHandlers = countMatches(lines, prApiHandlerRe(pr))
    push('target-matcher-absent', matcherCount === 0, `${matcherCount} @pr${pr} matcher(s) left`)
    push('target-handler-absent', handlerCount === 0, `${handlerCount} handle @pr${pr} block(s) left`)
    push('target-bare-redirect-absent', bareCount === 0 && bareHandlerCount === 0)
    push(
      'target-api-absent',
      apiMatchers === 0 && apiHandlers === 0,
      `${apiMatchers} @pr${pr}_api matcher(s) and ${apiHandlers} handler(s) left`,
    )
  } else {
    push('target-matcher-present', matcherCount === 1, `${matcherCount} @pr${pr} matcher(s)`)
    push('target-handler-present', handlerCount === 1, `${handlerCount} handle @pr${pr} block(s)`)
    push('target-bare-redirect-present', bareCount === 1 && bareHandlerCount === 1)
    const rootDir = block ? blockRootDir(lines, block) : null
    push('target-root-matches-artifact', rootDir !== null && rootDir === artifactDir, `root is ${rootDir ?? '<missing>'}`)
    push('target-before-reserved', block !== null && reserved.matcherIdx !== -1 && block.matcherIdx < reserved.matcherIdx)
  }

  return {
    passed: checks.every((c) => c.passed),
    checks,
    reserved: { present: reserved.matcherIdx !== -1, last: reserved.checks.every((c) => c.passed) },
  }
}

/* ------------------------------------------------------------ arg parsing */

function parsePr(value) {
  if (!/^[1-9][0-9]{0,8}$/.test(String(value))) throw usageError(`<pr> must be a positive integer, got "${value}"`)
  return Number(value)
}

function parseSha(value) {
  const sha = String(value).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw usageError(`<full-sha> must be a full 40-character hex commit sha (not a short sha), got "${value}"`)
  }
  return sha
}

/**
 * `realpath` of the deepest existing ancestor of `p`, with the not-yet-existing tail
 * re-appended, so a directory that has not been published yet still resolves.
 */
function realpathOfDeepestAncestor(p) {
  let current = p
  const tail = []
  for (;;) {
    try {
      const real = fs.realpathSync(current)
      return tail.length === 0 ? real : path.join(real, ...tail)
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(p)
      tail.unshift(path.basename(current))
      current = parent
    }
  }
}

const SAFE_DIR_CHARS_RE = /^\/[A-Za-z0-9._/-]*$/

function resolveArtifactDir(opts) {
  const allowedRoot = `${PREVIEW_ROOT}/pr-${opts.pr}`
  let requested = `${allowedRoot}/${opts.sha}/dist`
  if (opts.dir !== null) {
    requested = opts.dir
    if (!path.isAbsolute(requested)) throw usageError('--dir must be an absolute path')
    // Character whitelist FIRST: the value is interpolated into the `root *` line, so a
    // newline plus indentation would otherwise produce a candidate that validates and
    // injects Caddyfile lines. Whitespace, '#', tabs and newlines are rejected here, before
    // anything is read or written.
    if (!SAFE_DIR_CHARS_RE.test(requested)) {
      throw usageError('--dir may only contain A-Z a-z 0-9 . _ / - (no whitespace, "#", tabs or newlines)', {
        dir: requested,
      })
    }
    if (requested.includes('..')) throw refuse('--dir must not contain ".." segments')
  }
  const resolved = path.resolve(requested).replace(/\/+$/, '')
  if (!resolved.startsWith(`${allowedRoot}/`)) {
    throw refuse(`--dir must stay inside ${allowedRoot}/ (it resolves to ${resolved})`, { allowedRoot })
  }
  // Follow symlinks on the deepest existing ancestor and confine the *resolved* path: the
  // retirement side of the adapter already requires `realpath -e`, so a symlinked
  // subdirectory must not pass the string check while `root *` lands somewhere else. The
  // default path goes through the same checks, so the shortcut cannot be a back door.
  const realRoot = realpathOfDeepestAncestor(allowedRoot)
  const expectedRoot = `${realpathOfDeepestAncestor(PREVIEW_ROOT)}/pr-${opts.pr}`
  if (realRoot !== expectedRoot) {
    throw refuse(`${allowedRoot} resolves to ${realRoot} through a symlink; refusing to route a preview there`, {
      allowedRoot,
      expectedRoot,
    })
  }
  const real = realpathOfDeepestAncestor(resolved)
  if (!SAFE_DIR_CHARS_RE.test(real) || !real.startsWith(`${realRoot}/`)) {
    throw refuse(`the artifact directory resolves outside ${allowedRoot}/ through a symlink (${resolved} → ${real})`, {
      allowedRoot,
      resolved: real,
    })
  }
  return real
}

function parseArgs(argv) {
  const opts = {
    action: null,
    pr: null,
    sha: null,
    artifactDir: null,
    file: LIVE_FILE,
    lock: LIVE_LOCK,
    dir: null,
    caddy: process.env.OXDECK_CADDY_BIN || 'caddy',
    reloadCmd: null,
    timeout: 30,
    dryRun: false,
    removeBackendRoute: false,
    help: false,
  }
  const positional = []

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]
    if (!raw.startsWith('-') || raw === '-') {
      positional.push(raw)
      continue
    }
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1
    const key = eq > 0 ? raw.slice(0, eq) : raw
    const inline = eq > 0 ? raw.slice(eq + 1) : null
    const value = () => {
      if (inline !== null) return inline
      i += 1
      if (i >= argv.length) throw usageError(`${key} requires a value`)
      return argv[i]
    }
    switch (key) {
      case '--file':
        opts.file = value()
        break
      case '--lock':
        opts.lock = value()
        break
      case '--dir':
        opts.dir = value()
        break
      case '--caddy':
        opts.caddy = value()
        break
      case '--reload-cmd':
        opts.reloadCmd = value()
        break
      case '--timeout': {
        const n = Number(value())
        if (!Number.isFinite(n) || n < 0) throw usageError('--timeout must be a non-negative number of seconds')
        opts.timeout = n
        break
      }
      case '--dry-run':
        opts.dryRun = true
        break
      case '--remove-backend-route':
        opts.removeBackendRoute = true
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        throw usageError(`unknown option: ${key}`)
    }
  }

  if (opts.help) return opts

  const [action, ...rest] = positional
  if (action !== 'add' && action !== 'repoint' && action !== 'remove') {
    throw usageError(`expected "add", "repoint" or "remove", got ${action === undefined ? 'nothing' : `"${action}"`}`)
  }
  opts.action = action

  if (action === 'remove') {
    if (rest.length !== 1) throw usageError('remove requires <pr>')
    opts.pr = parsePr(rest[0])
    if (opts.dir !== null) throw usageError('--dir only applies to add and repoint')
  } else {
    if (rest.length !== 2) throw usageError(`${action} requires <pr> and <full-40-hex-sha>`)
    opts.pr = parsePr(rest[0])
    opts.sha = parseSha(rest[1])
    if (opts.removeBackendRoute) throw usageError('--remove-backend-route only applies to remove')
  }

  opts.file = path.resolve(opts.file)
  opts.lock = path.resolve(opts.lock)
  if (action !== 'remove') opts.artifactDir = resolveArtifactDir(opts)
  return opts
}

/* -------------------------------------------------------- candidate build */

function computeCandidate({ opts, content }) {
  const lines = content.split('\n')
  const reserved = inspectReserved(lines)
  if (!reserved.ok) {
    throw refuse('the reserved /previews handler is missing, duplicated, not last, or falls through', {
      checks: reserved.checks,
    })
  }
  const existing = findPrBlock(lines, opts.pr)

  if (opts.action === 'remove') {
    const api = findPrApiBlock(lines, opts.pr)
    if (api && !opts.removeBackendRoute) {
      throw refuse(
        `pr ${opts.pr} also has an @pr${opts.pr}_api preview-backend route on line ${api.matcherIdx + 1}; refusing to remove only the static route`,
        {
          apiMatcherLine: api.matcherIdx + 1,
          hint: `that backend is a separate service: stop it, then re-run with --remove-backend-route to retire the @pr${opts.pr}_api matcher, its handler and its comment together with the static route`,
        },
      )
    }
    if (!api && opts.removeBackendRoute) {
      throw refuse(
        `--remove-backend-route was given but pr ${opts.pr} has no @pr${opts.pr}_api preview-backend route; re-run remove without it`,
      )
    }
    if (!existing && !api) throw refuse(`pr ${opts.pr} has no preview route; refusing to remove`)
    if (existing && api && existing.start < api.removeEnd && api.start < existing.removeEnd) {
      throw refuse(`pr ${opts.pr}: the @pr${opts.pr}_api block overlaps the @pr${opts.pr} block; refusing to edit them together`)
    }

    // Splice from the last range backwards, so each range keeps the index it was found at.
    const ranges = [existing, api].filter(Boolean).map((b) => [b.start, b.removeEnd])
    ranges.sort((x, y) => y[0] - x[0])
    const next = lines.slice()
    for (const [start, end] of ranges) next.splice(start, end - start)
    return {
      candidate: next.join('\n'),
      reserved,
      existing,
      api,
      removedLines: ranges.reduce((sum, [start, end]) => sum + (end - start), 0),
      removedApiLines: api ? api.removeEnd - api.start : 0,
      removedRoot: existing ? blockRootDir(lines, existing) : null,
      insertedAtLine: null,
    }
  }

  const blockLines = buildBlockLines(opts.pr, opts.sha, opts.artifactDir)

  if (opts.action === 'add') {
    if (existing) {
      throw refuse(`pr ${opts.pr} already has a preview route on line ${existing.matcherIdx + 1}; refusing to add`, {
        existingRoot: blockRootDir(lines, existing),
        hint: 'use "repoint" to move an existing route to a new head',
      })
    }
    const next = lines.slice()
    // Insert immediately before the reserved handler's own comment block, with exactly one
    // blank line on each side, so the reserved handler stays last.
    next.splice(reserved.startIdx, 0, ...blockLines, '')
    return { candidate: next.join('\n'), reserved, existing: null, insertedAtLine: reserved.startIdx + 1 }
  }

  // repoint: replace this PR's own block in place, at the same position.
  if (!existing) {
    throw refuse(`pr ${opts.pr} has no preview route to re-point; use "add" for a new route`)
  }
  const previousRoot = blockRootDir(lines, existing)
  if (previousRoot === opts.artifactDir) {
    throw refuse(`pr ${opts.pr} is already routed to ${opts.artifactDir}; refusing a no-op re-point`)
  }
  const next = lines.slice()
  next.splice(existing.start, existing.removeEnd - existing.start, ...blockLines, '')
  return {
    candidate: next.join('\n'),
    reserved,
    existing,
    previousRoot,
    insertedAtLine: existing.start + 1,
  }
}

/* --------------------------------------------------------------- the run */

/**
 * One locked cycle. `hooks.verify` exists for the tests only: a post-install verification
 * failure cannot be produced through the CLI (the candidate is validated first and the
 * installed bytes are compared with it), and the rollback evidence needs that exact state.
 */
function run(options, hooks = {}) {
  const verify = hooks.verify ?? verifyInstalled
  const out = {
    ok: false,
    action: options.action,
    pr: options.pr,
    sha: options.sha,
    file: options.file,
    lock: options.lock,
    artifactDir: options.artifactDir,
    dryRun: options.dryRun,
    live: null,
    changed: false,
    bytesBefore: null,
    bytesAfter: null,
    bytesAdded: 0,
    bytesRemoved: 0,
    backupPath: null,
    validation: null,
    install: null,
    reload: null,
    verification: null,
    rollback: null,
    reservedHandler: null,
    warnings: [],
  }

  const live = realpathOrResolve(options.file) === realpathOrResolve(LIVE_FILE)
  out.live = live
  if (live && typeof process.geteuid === 'function' && process.geteuid() !== 0) {
    throw environmentError(`editing the live ${LIVE_FILE} requires root`, { hint: 'run the helper through sudo' })
  }

  // Everything below works from this snapshot, read INSIDE the lock only.
  const { content: before, stat } = readTarget(options.file)
  const stamp = utcStamp()
  const plan = computeCandidate({ opts: options, content: before })

  const edit = singleEdit(before, plan.candidate)
  out.bytesBefore = Buffer.byteLength(before)
  out.bytesAfter = Buffer.byteLength(plan.candidate)
  out.bytesAdded = Buffer.byteLength(edit.inserted)
  out.bytesRemoved = Buffer.byteLength(edit.removed)
  out.changed = plan.candidate !== before
  out.reservedHandler = {
    present: plan.reserved.matcherIdx !== -1,
    last: plan.reserved.checks.every((c) => c.passed),
  }
  if (plan.removedLines !== undefined) out.removedLines = plan.removedLines
  if (plan.removedRoot) out.removedRoot = plan.removedRoot
  if (plan.previousRoot) out.previousRoot = plan.previousRoot
  if (plan.insertedAtLine !== null) {
    out.insertedAtLine = plan.insertedAtLine
    out.artifactDirExists = fs.existsSync(options.artifactDir)
    if (!out.artifactDirExists) {
      out.warnings.push(`artifact directory ${options.artifactDir} does not exist yet; publish the build before handing the URL off`)
    }
  }

  if (plan.removedApiLines !== undefined && plan.removedApiLines > 0) out.removedApiLines = plan.removedApiLines

  const apiRoutes = countMatches(before.split('\n'), prApiMatcherRe(options.pr))
  if (apiRoutes > 0 && options.action !== 'remove') {
    out.warnings.push(
      `pr ${options.pr} also has an @pr${options.pr}_api preview-backend route; this helper only manages the static preview route`,
    )
  }

  if (!out.changed) throw refuse('the candidate is identical to the current file; refusing a no-op edit')

  const validation = validateCandidate({
    target: options.file,
    candidate: plan.candidate,
    pr: options.pr,
    caddy: options.caddy,
    stamp,
  })
  out.validation = validation
  if (!validation.passed) {
    // Nothing was installed, reloaded or restored: report all three phases truthfully
    // while still asserting that the file kept its pre-command bytes.
    out.install = { method: 'none', performed: false, reason: 'validation-failed' }
    out.reload = {
      command: options.reloadCmd ?? null,
      performed: false,
      reason: 'not-reloaded: validation-failed',
    }
    out.rollback = { attempted: false, restored: fs.readFileSync(options.file, 'utf8') === before, from: null }
    const err = new CliError(EXIT.validation, 'validation-failed', `caddy validate rejected the candidate for pr ${options.pr}`, {
      candidatePath: validation.candidatePath,
    })
    err.out = out
    throw err
  }

  if (options.dryRun) {
    out.install = { method: 'none', performed: false, reason: 'dry-run' }
    out.reload = { command: null, performed: false, reason: 'dry-run' }
    out.verification = verify({
      content: plan.candidate,
      pr: options.pr,
      action: options.action,
      artifactDir: options.artifactDir,
    })
    out.ok = out.verification.passed
    return out
  }

  const backupPath = writeBackup({
    target: options.file,
    content: before,
    action: options.action,
    pr: options.pr,
    stamp,
  })
  out.backupPath = backupPath

  const command = options.reloadCmd ?? DEFAULT_RELOAD
  const shouldReload = options.reloadCmd !== null || live

  try {
    out.install = installAtomically({ target: options.file, content: plan.candidate, stat })

    // Read back and verify BEFORE the service is reloaded: a candidate that verification
    // rejects then never reaches Caddy, so restoring the backup below is the whole
    // rollback and no second reload is needed. `install-mismatch` stays its own, earlier
    // failure: the installed bytes must equal the validated candidate before anything is
    // reloaded or semantically verified.
    const installed = fs.readFileSync(options.file, 'utf8')
    if (installed !== plan.candidate) {
      throw new CliError(EXIT.apply, 'install-mismatch', 'the installed file does not match the validated candidate')
    }
    out.verification = verify({
      content: installed,
      pr: options.pr,
      action: options.action,
      artifactDir: options.artifactDir,
    })
    if (!out.verification.passed) {
      const failed = out.verification.checks.filter((c) => !c.passed).map((c) => c.name)
      throw new CliError(EXIT.apply, 'verification-failed', `verification failed: ${failed.join(', ')}`)
    }

    out.reload = shouldReload ? runReload(command) : { command, performed: false, reason: 'not-live-config' }
    if (out.reload.performed && !out.reload.passed) {
      throw new CliError(EXIT.apply, 'reload-failed', `the reload command failed: ${command}`)
    }
  } catch (err) {
    const failedCode = err instanceof CliError ? err.code : 'apply-failed'
    out.rollback = restoreOrRecord({ target: options.file, backupPath, beforeContent: before, stat })
    if (out.reload?.performed) {
      // The service may be running the candidate. Reload it again onto the restored file
      // and claim `rolledBack` only when that reload really ran and exited 0.
      out.reload.rollbackReload = reloadAfterRestore(out.reload.command, out.rollback)
      out.reload.rolledBack =
        out.reload.rollbackReload.performed === true && out.reload.rollbackReload.passed === true
    } else {
      // No reload ran, so nothing had to be reloaded back: say that instead of a flag.
      out.reload = {
        command: shouldReload ? command : null,
        performed: false,
        reason: shouldReload ? `not-reloaded: ${failedCode}` : 'not-live-config',
      }
    }
    out.ok = false
    if (err instanceof CliError) {
      err.out = out
      throw err
    }
    const wrapped = new CliError(EXIT.apply, 'apply-failed', String(err?.message ?? err))
    wrapped.out = out
    throw wrapped
  }

  out.ok = true
  return out
}

/* ---------------------------------------------------------- lock handling */

function baseReport(options, acquired) {
  const started = Number(process.env[LOCK_START_ENV] ?? 0)
  return {
    ok: false,
    action: options.action,
    pr: options.pr,
    sha: options.sha,
    file: options.file,
    dryRun: options.dryRun,
    lock: {
      path: options.lock,
      exclusive: true,
      via: 'flock',
      acquired,
      waitMs: started > 0 ? Date.now() - started : 0,
    },
  }
}

/**
 * The outer process does not touch the file at all: it re-runs the helper under
 * `flock(2)` so the *whole* read-modify-validate-install-reload-verify cycle runs while
 * the exclusive lock is held, and passes the child's JSON straight through.
 */
function runUnderLock(rawArgs, options) {
  const res = spawnSync(
    'flock',
    [
      '--exclusive',
      '--timeout',
      String(options.timeout),
      '--conflict-exit-code',
      '75',
      options.lock,
      process.execPath,
      SCRIPT_PATH,
      ...rawArgs,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, [LOCK_HELD_ENV]: '1', [LOCK_START_ENV]: String(Date.now()) },
      stdio: ['inherit', 'pipe', 'pipe'],
    },
  )
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      throw environmentError('flock is not available; this helper requires util-linux flock', { lock: options.lock })
    }
    throw environmentError(`failed to run flock: ${res.error.message}`)
  }

  const stdout = res.stdout ?? ''
  const stderr = res.stderr ?? ''

  if (res.status === 75) {
    const report = {
      ...baseReport(options, false),
      error: { code: 'lock-timeout', message: `could not acquire ${options.lock} within ${options.timeout}s` },
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    process.stderr.write(`preview-route: lock timeout on ${options.lock} after ${options.timeout}s\n`)
    return EXIT.lockTimeout
  }

  if (stdout.trim() !== '') process.stdout.write(stdout)
  if (stderr.trim() !== '') process.stderr.write(stderr)

  if (!stdout.trim().startsWith('{')) {
    const report = {
      ...baseReport(options, false),
      error: {
        code: 'flock-failed',
        message: `flock exited ${res.status} without running the helper`,
        detail: { lock: options.lock, stderr: tail(stderr) },
      },
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return EXIT.environment
  }
  return res.status ?? EXIT.environment
}

/* -------------------------------------------------------------------- main */

function main(argv) {
  let options
  try {
    options = parseArgs(argv)
  } catch (err) {
    const cliErr = err instanceof CliError ? err : new CliError(EXIT.usage, 'usage', String(err?.message ?? err))
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: { code: cliErr.code, message: cliErr.message, detail: cliErr.detail } }, null, 2)}\n`,
    )
    process.stderr.write(`preview-route: ${cliErr.message}\n`)
    return cliErr.exitCode
  }

  if (options.help) {
    process.stdout.write(HELP)
    return EXIT.ok
  }

  const reportError = (err, acquired) => {
    const cliErr = err instanceof CliError ? err : new CliError(EXIT.environment, 'environment', String(err?.message ?? err))
    const report = {
      ...baseReport(options, acquired),
      ...(cliErr.out ?? {}),
      ok: false,
      error: { code: cliErr.code, message: cliErr.message, detail: cliErr.detail },
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    process.stderr.write(`preview-route: ${cliErr.message}\n`)
    return cliErr.exitCode
  }

  if (process.env[LOCK_HELD_ENV] !== '1') {
    try {
      return runUnderLock(argv, options)
    } catch (err) {
      return reportError(err, false)
    }
  }

  try {
    const out = run(options)
    out.lock = baseReport(options, true).lock
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
    return out.ok ? EXIT.ok : EXIT.apply
  } catch (err) {
    return reportError(err, true)
  }
}

// `import.meta.main` exists from Node 22.18 / 24.2 on. An older runtime would otherwise run
// to the end of this module without executing the CLI: exit 0, no JSON, nothing changed —
// the worst possible answer from a retirement tool. Fail loudly instead.
if (!('main' in import.meta)) {
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: false,
        error: {
          code: 'environment',
          message: `this helper needs Node >= 22.18 or >= 24.2 (import.meta.main); this is ${process.version}, so nothing was changed`,
        },
      },
      null,
      2,
    )}\n`,
  )
  process.exitCode = EXIT.environment
} else if (import.meta.main) {
  // Only a direct `node scripts/preview-route.mjs …` invocation runs the CLI. The tests
  // import `run` instead, which is how they can force the post-install verification failure
  // this helper can otherwise not reach from the command line.
  process.exitCode = main(process.argv.slice(2))
}

export { run }
