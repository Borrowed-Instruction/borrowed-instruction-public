import { buildApp } from '../../src/server/app.js'
import type { Route } from '../../src/server/routes/define-route.js'
import type { Settings } from '../../src/server/settings.js'

export const ownOrigin = 'https://bi.test'

export const testSettings: Settings = { allowedOrigins: new Set([ownOrigin]) }

export function appWith(routes: readonly Route[]) {
  return buildApp(routes, testSettings)
}

/** Headers a browser sends with a write from BI's own page. */
export function ownWrite(extra: Record<string, string> = {}): Record<string, string> {
  return { Origin: ownOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...extra }
}
