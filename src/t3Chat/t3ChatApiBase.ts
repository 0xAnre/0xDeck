/**
 * Route resolution for the T3 chat bridge.
 *
 * Every other 0xDeck API caller uses `API_BASE` (`/api`), which is correct for
 * the canonical site because the backend is mounted at the site root. The T3
 * bridge is the only route that can have its own isolated backend for a per-PR
 * preview, so its path has to follow the Vite build base:
 *
 * - production build (`base: '/'`) → `/api/t3/chat`
 * - preview build (`base: '/previews/pr-287/'`) → `/previews/pr-287/api/t3/chat`
 *
 * This module is pure and never reads `import.meta.env`, so the plain-node
 * (`node --experimental-strip-types`) test run can import it directly.
 */

/** Backend route of the T3 bridge on the canonical site. */
export const T3_CHAT_ROUTE = '/api/t3/chat'

/**
 * Resolve the T3 chat route for a Vite `base` value.
 *
 * Missing, empty and `/` bases all mean "served from the site root" and return
 * the literal production route. Any other base is normalized to one leading and
 * no trailing slash before the route is appended.
 */
export function t3ChatApiPath(buildBase: string | undefined): string {
  const stripped = (buildBase ?? '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  return stripped ? `/${stripped}${T3_CHAT_ROUTE}` : T3_CHAT_ROUTE
}
