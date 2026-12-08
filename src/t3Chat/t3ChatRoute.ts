import { API_BASE } from '../api/apiBase.ts'

/**
 * Browser → 0xDeck backend route of the T3 chat bridge.
 *
 * An ordinary `/api` route like every other backend call: the app is built and
 * served from the site root, so this module deliberately does not look at the
 * Vite base. Issue #333 retired the hosted per-PR preview builds that once
 * served the app under `/previews/pr-<n>/` (the prefix is reserved and answers
 * `410`), so a base-scoped path would only ever resolve to this same route.
 *
 * Pure and alias-free, so the plain-node (`node --experimental-strip-types`)
 * test run can import it directly.
 */
export const T3_CHAT_ROUTE = `${API_BASE}/t3/chat`
